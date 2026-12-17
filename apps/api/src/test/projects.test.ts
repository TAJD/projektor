import { SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
	authHeaders,
	type JsonRpcError,
	type JsonRpcResult,
	seedGroupGrant,
	seedWorkspace,
	seedWorkspaceRoles,
	toolError,
} from "./helpers";
import { resetRateLimits } from "./rate-limit-reset";

async function mcpCall<T>(
	workspaceId: string,
	name: string,
	args: unknown,
	headers: Record<string, string>
): Promise<JsonRpcResult<T> | JsonRpcError> {
	const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name, arguments: args },
		}),
	});
	return res.json();
}

function isMcpError(r: JsonRpcResult | JsonRpcError): r is JsonRpcError {
	return "error" in r;
}

describe("Projects REST", () => {
	let ownerToken: string;
	let memberToken: string;
	let viewerToken: string;
	let slug: string;
	let _workspaceId: string;
	let memberId: string;
	let ownerHeaders: Record<string, string>;
	let memberHeaders: Record<string, string>;
	let viewerHeaders: Record<string, string>;

	beforeEach(async () => {
		const roles = await seedWorkspaceRoles();
		slug = roles.workspace.slug;
		_workspaceId = roles.workspace.id;
		ownerToken = roles.owner.token;
		memberToken = roles.member.token;
		memberId = roles.member.user.id;
		viewerToken = roles.viewer.token;
		ownerHeaders = authHeaders(ownerToken, slug);
		memberHeaders = authHeaders(memberToken, slug);
		viewerHeaders = authHeaders(viewerToken, slug);
	});

	it("GET /api/projects returns empty list initially", async () => {
		const res = await SELF.fetch("http://localhost/api/projects", { headers: ownerHeaders });
		expect(res.status).toBe(200);
		const body = (await res.json()) as unknown[];
		expect(Array.isArray(body)).toBe(true);
		expect(body).toHaveLength(0);
	});

	it("POST /api/projects creates a project (owner)", async () => {
		const res = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "Alpha", key: "ALPHA" }),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as { id: string; name: string; key: string };
		expect(body.id).toBeTruthy();
		expect(body.name).toBe("Alpha");
		expect(body.key).toBe("ALPHA");
	});

	it("POST /api/projects accepts lowercase key and uppercases it", async () => {
		const res = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "Beta", key: "beta" }),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as { key: string };
		expect(body.key).toBe("BETA");
	});

	it("POST /api/projects rejects member role (403)", async () => {
		const res = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: memberHeaders,
			body: JSON.stringify({ name: "Gamma", key: "GAMMA" }),
		});
		expect(res.status).toBe(403);
	});

	it("POST /api/projects rejects a member before validating the body (PROJ-895)", async () => {
		const res = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: memberHeaders,
			body: JSON.stringify({ key: "1BAD" }),
		});
		expect(res.status).toBe(403);
	});

	it("GET /api/workspaces/:slug/projects lists this workspace's projects (PROJ-895)", async () => {
		for (const [name, key] of [
			["Live", "LIVE"],
			["Old", "OLD"],
		]) {
			await SELF.fetch("http://localhost/api/projects", {
				method: "POST",
				headers: ownerHeaders,
				body: JSON.stringify({ name, key }),
			});
		}
		const list = await SELF.fetch("http://localhost/api/projects", { headers: ownerHeaders });
		const old = ((await list.json()) as { id: string; key: string }[]).find((p) => p.key === "OLD");
		await SELF.fetch(`http://localhost/api/projects/${old?.id}`, {
			method: "PATCH",
			headers: ownerHeaders,
			body: JSON.stringify({ archived: true }),
		});
		await resetRateLimits();
		const keys = async (qs: string) => {
			const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/projects${qs}`, {
				headers: ownerHeaders,
			});
			expect(res.status).toBe(200);
			return ((await res.json()) as { key: string }[]).map((p) => p.key).sort();
		};
		expect(await keys("")).toEqual(["LIVE"]);
		expect(await keys("?includeArchived=true")).toEqual(["LIVE", "OLD"]);
	});

	it("GET /api/workspaces/:slug/projects shows a member only granted projects", async () => {
		const ids: Record<string, string> = {};
		for (const key of ["LIVE", "HIDDEN"]) {
			const res = await SELF.fetch("http://localhost/api/projects", {
				method: "POST",
				headers: ownerHeaders,
				body: JSON.stringify({ name: key, key }),
			});
			ids[key] = ((await res.json()) as { id: string }).id;
		}
		await seedGroupGrant(_workspaceId, memberId, ids.LIVE);
		const res = await SELF.fetch(
			`http://localhost/api/workspaces/${slug}/projects?includeArchived=true`,
			{ headers: memberHeaders }
		);
		expect(res.status).toBe(200);
		expect(((await res.json()) as { key: string }[]).map((p) => p.key)).toEqual(["LIVE"]);
	});

	it("a path slug that is not the request's workspace is a 404", async () => {
		const other = await seedWorkspace();
		const res = await SELF.fetch(`http://localhost/api/workspaces/${other.slug}/projects`, {
			headers: ownerHeaders,
		});
		expect(res.status).toBe(404);
	});

	it("POST /api/projects rejects viewer role (403)", async () => {
		const res = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: viewerHeaders,
			body: JSON.stringify({ name: "Delta", key: "DELTA" }),
		});
		expect(res.status).toBe(403);
	});

	it("POST /api/projects returns 409 for duplicate key", async () => {
		await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "First", key: "DUPL" }),
		});
		const res = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "Second", key: "DUPL" }),
		});
		expect(res.status).toBe(409);
	});

	it("POST /api/projects returns 400 for invalid key format", async () => {
		const res = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "Bad", key: "BAD KEY!" }),
		});
		expect(res.status).toBe(400);
	});

	it("POST /api/projects returns 400 for a key starting with a digit (PROJ-440)", async () => {
		const res = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "Leading digit", key: "2FA" }),
		});
		expect(res.status).toBe(400);
	});

	it("POST /api/projects accepts a key containing digits after the first character (PROJ-440)", async () => {
		const res = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "Digit key", key: "WEB2" }),
		});
		expect(res.status).toBe(201);
	});

	it("POST /api/projects returns 400 for name too long", async () => {
		const res = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "x".repeat(101), key: "TOOLONG" }),
		});
		expect(res.status).toBe(400);
	});

	it("POST /api/projects stores NULL description by default", async () => {
		await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "NullDesc", key: "NULLD" }),
		});
		const listRes = await SELF.fetch("http://localhost/api/projects", { headers: ownerHeaders });
		const projects = (await listRes.json()) as Array<{ key: string; description: string | null }>;
		const proj = projects.find((p) => p.key === "NULLD");
		expect(proj).toBeTruthy();
		expect(proj!.description).toBeNull();
	});

	it("GET /api/projects/:id returns the project", async () => {
		const createRes = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "GetMe", key: "GETME" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		const res = await SELF.fetch(`http://localhost/api/projects/${id}`, { headers: ownerHeaders });
		expect(res.status).toBe(200);
		const proj = (await res.json()) as { name: string; key: string };
		expect(proj.name).toBe("GetMe");
		expect(proj.key).toBe("GETME");
	});

	it("GET /api/projects/:id returns 404 for missing project", async () => {
		const res = await SELF.fetch(`http://localhost/api/projects/${crypto.randomUUID()}`, {
			headers: ownerHeaders,
		});
		expect(res.status).toBe(404);
	});

	it("PATCH /api/projects/:id updates name (owner)", async () => {
		const createRes = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "OldName", key: "PATCH1" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		const patchRes = await SELF.fetch(`http://localhost/api/projects/${id}`, {
			method: "PATCH",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "NewName" }),
		});
		expect(patchRes.status).toBe(200);
	});

	it("POST /api/projects stores a color and GET returns it", async () => {
		const createRes = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "Coloured", key: "COLOUR", color: "#e5484d" }),
		});
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as { id: string; color: string | null };
		expect(created.color).toBe("#e5484d");

		const getRes = await SELF.fetch(`http://localhost/api/projects/${created.id}`, {
			headers: ownerHeaders,
		});
		expect(((await getRes.json()) as { color: string | null }).color).toBe("#e5484d");
	});

	it("PATCH /api/projects/:id sets and clears a color", async () => {
		const createRes = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "Tint", key: "TINT" }),
		});
		const { id } = (await createRes.json()) as { id: string };
		const get = async () =>
			(await (
				await SELF.fetch(`http://localhost/api/projects/${id}`, { headers: ownerHeaders })
			).json()) as { color: string | null };

		expect((await get()).color).toBeNull();
		const setRes = await SELF.fetch(`http://localhost/api/projects/${id}`, {
			method: "PATCH",
			headers: ownerHeaders,
			body: JSON.stringify({ color: "#0090ff" }),
		});
		expect(setRes.status).toBe(200);
		await resetRateLimits();
		expect((await get()).color).toBe("#0090ff");

		const clearRes = await SELF.fetch(`http://localhost/api/projects/${id}`, {
			method: "PATCH",
			headers: ownerHeaders,
			body: JSON.stringify({ color: null }),
		});
		expect(clearRes.status).toBe(200);
		await resetRateLimits();
		expect((await get()).color).toBeNull();
	});

	it("POST /api/projects returns 400 for a color over 50 characters", async () => {
		const res = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "Long", key: "LONGC", color: `#${"a".repeat(51)}` }),
		});
		expect(res.status).toBe(400);
	});

	it("PATCH /api/projects/:id returns 409 when renaming the key onto another project's key (PROJ-983)", async () => {
		const mk = async (name: string, key: string) =>
			(await (
				await SELF.fetch("http://localhost/api/projects", {
					method: "POST",
					headers: ownerHeaders,
					body: JSON.stringify({ name, key }),
				})
			).json()) as { id: string };
		await mk("Keep", "KEEPK");
		const { id } = await mk("Move", "MOVEK");
		const patch = (key: string) =>
			SELF.fetch(`http://localhost/api/projects/${id}`, {
				method: "PATCH",
				headers: ownerHeaders,
				body: JSON.stringify({ key }),
			});

		expect((await patch("KEEPK")).status).toBe(409);
		expect((await patch("MOVEK")).status).toBe(200);
	});

	it("PATCH /api/projects/:id rejects member (403)", async () => {
		const createRes = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "PatchTarget", key: "PTGT" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		const patchRes = await SELF.fetch(`http://localhost/api/projects/${id}`, {
			method: "PATCH",
			headers: memberHeaders,
			body: JSON.stringify({ name: "Hacked" }),
		});
		expect(patchRes.status).toBe(403);
	});

	it("PATCH /api/projects/:id archives and unarchives a project", async () => {
		const createRes = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "Archivable", key: "ARCH1" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		const archiveRes = await SELF.fetch(`http://localhost/api/projects/${id}`, {
			method: "PATCH",
			headers: ownerHeaders,
			body: JSON.stringify({ archived: true }),
		});
		expect(archiveRes.status).toBe(200);

		const listRes = await SELF.fetch("http://localhost/api/projects", { headers: ownerHeaders });
		const keys = ((await listRes.json()) as Array<{ key: string }>).map((p) => p.key);
		expect(keys).not.toContain("ARCH1");

		const includeArchivedRes = await SELF.fetch(
			"http://localhost/api/projects?includeArchived=true",
			{ headers: ownerHeaders }
		);
		const withArchived = (await includeArchivedRes.json()) as Array<{
			key: string;
			archived_at: number | null;
		}>;
		const archived = withArchived.find((p) => p.key === "ARCH1");
		expect(archived).toBeTruthy();
		expect(archived!.archived_at).not.toBeNull();

		await resetRateLimits();

		const unarchiveRes = await SELF.fetch(`http://localhost/api/projects/${id}`, {
			method: "PATCH",
			headers: ownerHeaders,
			body: JSON.stringify({ archived: false }),
		});
		expect(unarchiveRes.status).toBe(200);

		const afterUnarchive = await SELF.fetch("http://localhost/api/projects", {
			headers: ownerHeaders,
		});
		const afterKeys = ((await afterUnarchive.json()) as Array<{ key: string }>).map((p) => p.key);
		expect(afterKeys).toContain("ARCH1");
	});

	it("DELETE /api/projects/:id works for owner", async () => {
		const createRes = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "ToDelete", key: "DEL1" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		const delRes = await SELF.fetch(`http://localhost/api/projects/${id}`, {
			method: "DELETE",
			headers: ownerHeaders,
		});
		expect(delRes.status).toBe(200);
	});

	it("DELETE /api/projects/:id rejects member (403)", async () => {
		const createRes = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "NoDelete", key: "NODEL" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		const delRes = await SELF.fetch(`http://localhost/api/projects/${id}`, {
			method: "DELETE",
			headers: memberHeaders,
		});
		expect(delRes.status).toBe(403);
	});
});

describe("Projects MCP", () => {
	let ownerToken: string;
	let slug: string;
	let workspaceId: string;
	let ownerHeaders: Record<string, string>;
	let memberHeaders: Record<string, string>;
	let viewerHeaders: Record<string, string>;

	beforeEach(async () => {
		const roles = await seedWorkspaceRoles();
		slug = roles.workspace.slug;
		workspaceId = roles.workspace.id;
		ownerToken = roles.owner.token;
		ownerHeaders = authHeaders(ownerToken, slug);
		memberHeaders = authHeaders(roles.member.token, slug);
		viewerHeaders = authHeaders(roles.viewer.token, slug);
	});

	it("list_projects returns empty list initially", async () => {
		const res = (await mcpCall<{ content: Array<{ text: string }> }>(
			workspaceId,
			"list_projects",
			{},
			ownerHeaders
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;
		expect(isMcpError(res)).toBe(false);
		expect(toolError(res)).toBeUndefined();
		const data = JSON.parse(res.result.content[0].text) as unknown[];
		expect(Array.isArray(data)).toBe(true);
		expect(data).toHaveLength(0);
	});

	it("create_project succeeds for owner", async () => {
		const res = await mcpCall(
			workspaceId,
			"create_project",
			{ name: "MCP Project", key: "MCP" },
			ownerHeaders
		);
		expect(isMcpError(res)).toBe(false);
		expect(toolError(res)).toBeUndefined();
		const result = res as JsonRpcResult<{ content: Array<{ text: string }> }>;
		const data = JSON.parse(result.result.content[0].text) as { id: string; key: string };
		expect(data.id).toBeTruthy();
		expect(data.key).toBe("MCP");
	});

	it("create_project uppercases key", async () => {
		const res = (await mcpCall(
			workspaceId,
			"create_project",
			{ name: "Lower", key: "lower" },
			ownerHeaders
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;
		const data = JSON.parse(res.result.content[0].text) as { key: string };
		expect(data.key).toBe("LOWER");
	});

	it("create_project rejects member role", async () => {
		const res = await mcpCall(
			workspaceId,
			"create_project",
			{ name: "Blocked", key: "BLKD" },
			memberHeaders
		);
		expect(toolError(res)?.code).toBe("forbidden");
	});

	it("create_project rejects viewer role", async () => {
		const res = await mcpCall(
			workspaceId,
			"create_project",
			{ name: "Blocked", key: "BLKD" },
			viewerHeaders
		);
		expect(toolError(res)?.code).toBe("forbidden");
	});

	it("create_project rejects duplicate key", async () => {
		await mcpCall(workspaceId, "create_project", { name: "First", key: "DUPL" }, ownerHeaders);
		const res = await mcpCall(
			workspaceId,
			"create_project",
			{ name: "Second", key: "DUPL" },
			ownerHeaders
		);
		expect(toolError(res)?.code).toBe("conflict");
	});

	it("create_project rejects invalid key format", async () => {
		const res = await mcpCall(
			workspaceId,
			"create_project",
			{ name: "Bad", key: "BAD KEY!" },
			ownerHeaders
		);
		expect(toolError(res)?.code).toBe("validation");
	});

	it("create_project rejects name too long", async () => {
		const res = await mcpCall(
			workspaceId,
			"create_project",
			{ name: "x".repeat(101), key: "TOOLNG" },
			ownerHeaders
		);
		expect(toolError(res)?.code).toBe("validation");
	});

	it("create_project stores NULL description by default", async () => {
		await mcpCall(workspaceId, "create_project", { name: "NullDesc", key: "MCPND" }, ownerHeaders);

		const listRes = (await mcpCall<{ content: Array<{ text: string }> }>(
			workspaceId,
			"list_projects",
			{},
			ownerHeaders
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;
		const projects = JSON.parse(listRes.result.content[0].text) as Array<{
			key: string;
			description: string | null;
		}>;
		const proj = projects.find((p) => p.key === "MCPND");
		expect(proj).toBeTruthy();
		expect(proj!.description).toBeNull();
	});

	it("REST GET /api/projects returns workspace_slug and open_issue_count fields", async () => {
		await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "Shape Check", key: "SHAPE" }),
		});

		const res = await SELF.fetch("http://localhost/api/projects", { headers: ownerHeaders });
		const projects = (await res.json()) as Array<{
			key: string;
			workspace_id: string;
			workspace_slug: string;
			workspace_name: string;
			open_issue_count: number;
		}>;
		const proj = projects.find((p) => p.key === "SHAPE");
		expect(proj).toBeTruthy();
		expect(proj!.workspace_id).toBeTruthy();
		expect(typeof proj!.workspace_slug).toBe("string");
		expect(typeof proj!.workspace_name).toBe("string");
		expect(typeof proj!.open_issue_count).toBe("number");
		expect(proj!.open_issue_count).toBe(0);
	});

	it("REST and MCP list_projects return the same keys", async () => {
		// Create via REST
		await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: ownerHeaders,
			body: JSON.stringify({ name: "Parity Test", key: "PARITY" }),
		});

		const restRes = await SELF.fetch("http://localhost/api/projects", { headers: ownerHeaders });
		const restProjects = (await restRes.json()) as Array<{ key: string }>;

		const mcpRes = (await mcpCall<{ content: Array<{ text: string }> }>(
			workspaceId,
			"list_projects",
			{},
			ownerHeaders
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;
		const mcpProjects = JSON.parse(mcpRes.result.content[0].text) as Array<{ key: string }>;

		expect(restProjects.map((p) => p.key)).toEqual(mcpProjects.map((p) => p.key));
	});

	it("update_project archives a project and list_projects excludes it by default", async () => {
		const createRes = await mcpCall(
			workspaceId,
			"create_project",
			{ name: "MCP Archivable", key: "MARCH" },
			ownerHeaders
		);
		const { id } = JSON.parse(
			(createRes as JsonRpcResult<{ content: Array<{ text: string }> }>).result.content[0].text
		) as { id: string };

		const updateRes = await mcpCall(
			workspaceId,
			"update_project",
			{ id, archived: true },
			ownerHeaders
		);
		expect(isMcpError(updateRes)).toBe(false);
		expect(toolError(updateRes)).toBeUndefined();

		const listRes = (await mcpCall<{ content: Array<{ text: string }> }>(
			workspaceId,
			"list_projects",
			{},
			ownerHeaders
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;
		const keys = (JSON.parse(listRes.result.content[0].text) as Array<{ key: string }>).map(
			(p) => p.key
		);
		expect(keys).not.toContain("MARCH");

		const includeArchivedRes = (await mcpCall<{ content: Array<{ text: string }> }>(
			workspaceId,
			"list_projects",
			{ includeArchived: true },
			ownerHeaders
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;
		const includeArchivedKeys = (
			JSON.parse(includeArchivedRes.result.content[0].text) as Array<{ key: string }>
		).map((p) => p.key);
		expect(includeArchivedKeys).toContain("MARCH");
	});

	it("REST create_project and MCP create_project enforce the same role guard", async () => {
		const restRes = await SELF.fetch("http://localhost/api/projects", {
			method: "POST",
			headers: memberHeaders,
			body: JSON.stringify({ name: "ByMember", key: "MEMBR" }),
		});
		const mcpRes = await mcpCall(
			workspaceId,
			"create_project",
			{ name: "ByMember", key: "MEMBR" },
			memberHeaders
		);

		// Both must reject member
		expect(restRes.status).toBe(403);
		expect(toolError(mcpRes)?.code).toBe("forbidden");
	});
});

describe("GET /api/projects cross-workspace", () => {
	async function seedTwoWorkspaceUser() {
		const { seedFixture, seedProject, seedWorkspace, seedMember, seedGroupGrant, seedUserToken } =
			await import("./helpers");
		const ws1 = await seedFixture({ role: "owner" });
		const ws2 = await seedWorkspace();
		await seedProject(ws1.workspace.id, "WS1P");
		const ws2p = await seedProject(ws2.id, "WS2P");
		await seedMember(ws2.id, ws1.user.id, "member");
		// PROJ-311: a member sees a project only via a grant (owner-of-ws1 bypasses in ws1).
		await seedGroupGrant(ws2.id, ws1.user.id, ws2p.id);
		const userToken = await seedUserToken(ws1.user.id);
		return { ws1, ws2, userToken };
	}

	async function listKeys(headers: Record<string, string>) {
		const res = await SELF.fetch("http://localhost/api/projects", { headers });
		return {
			status: res.status,
			keys: res.ok ? ((await res.json()) as Array<{ key: string }>).map((p) => p.key) : [],
		};
	}

	it("with no workspace in the request, a user-scoped token lists every workspace's projects", async () => {
		const { userToken } = await seedTwoWorkspaceUser();

		const { status, keys } = await listKeys({ Authorization: `Bearer ${userToken}` });
		expect(status).toBe(200);
		expect(keys).toContain("WS1P");
		expect(keys).toContain("WS2P");
	});

	it("scopes to the workspace named by X-Workspace-Slug", async () => {
		const { ws1, ws2, userToken } = await seedTwoWorkspaceUser();

		const inWs1 = await listKeys({
			Authorization: `Bearer ${userToken}`,
			"X-Workspace-Slug": ws1.workspace.slug,
		});
		expect(inWs1.status).toBe(200);
		expect(inWs1.keys).toContain("WS1P");
		expect(inWs1.keys).not.toContain("WS2P");

		const inWs2 = await listKeys({
			Authorization: `Bearer ${userToken}`,
			"X-Workspace-Slug": ws2.slug,
		});
		expect(inWs2.status).toBe(200);
		expect(inWs2.keys).toContain("WS2P");
		expect(inWs2.keys).not.toContain("WS1P");
	});

	it("a workspace-confined token only lists its own workspace's projects", async () => {
		const { ws1, ws2 } = await seedTwoWorkspaceUser();

		const noHeader = await listKeys({ Authorization: `Bearer ${ws1.token}` });
		expect(noHeader.status).toBe(200);
		expect(noHeader.keys).toContain("WS1P");
		expect(noHeader.keys).not.toContain("WS2P");

		const otherWorkspace = await listKeys({
			Authorization: `Bearer ${ws1.token}`,
			"X-Workspace-Slug": ws2.slug,
		});
		expect(otherWorkspace.status).toBe(403);
	});

	it("rejects a workspace the user is not a member of", async () => {
		const { seedWorkspace } = await import("./helpers");
		const { userToken } = await seedTwoWorkspaceUser();
		const stranger = await seedWorkspace();

		const { status } = await listKeys({
			Authorization: `Bearer ${userToken}`,
			"X-Workspace-Slug": stranger.slug,
		});
		expect(status).toBe(403);
	});

	it("does not return projects from workspaces the user is not a member of", async () => {
		const { seedFixture, seedProject, seedWorkspace } = await import("./helpers");

		const user = await seedFixture({ role: "owner" });
		const other = await seedWorkspace();
		await seedProject(user.workspace.id, "MINE");
		await seedProject(other.id, "NOTMINE");

		const res = await SELF.fetch("http://localhost/api/projects", {
			headers: { Authorization: `Bearer ${user.token}` },
		});
		expect(res.status).toBe(200);
		const keys = ((await res.json()) as Array<{ key: string }>).map((p) => p.key);
		expect(keys).toContain("MINE");
		expect(keys).not.toContain("NOTMINE");
	});

	it("returns 401 with no auth", async () => {
		const res = await SELF.fetch("http://localhost/api/projects");
		expect(res.status).toBe(401);
	});

	it("open_issue_count reflects non-done issues only", async () => {
		const { seedFixture, seedProject, seedIssue } = await import("./helpers");

		const fixture = await seedFixture({ role: "owner" });
		const project = await seedProject(fixture.workspace.id, "ICNT");

		await seedIssue(fixture.workspace.id, project.id, fixture.user.id, { status: "backlog" });
		await seedIssue(fixture.workspace.id, project.id, fixture.user.id, { status: "todo" });
		await seedIssue(fixture.workspace.id, project.id, fixture.user.id, { status: "done" });

		const res = await SELF.fetch("http://localhost/api/projects", {
			headers: { Authorization: `Bearer ${fixture.token}` },
		});
		const projects = (await res.json()) as Array<{ key: string; open_issue_count: number }>;
		const proj = projects.find((p) => p.key === "ICNT");
		expect(proj).toBeTruthy();
		expect(proj!.open_issue_count).toBe(2);
	});
});

describe("list_projects writable filter (PROJ-1158)", () => {
	it("lists only projects the caller can write to, on REST and MCP", async () => {
		const { seedProject } = await import("./helpers");
		const roles = await seedWorkspaceRoles();
		const slug = roles.workspace.slug;
		const writable = await seedProject(roles.workspace.id, "WRT");
		const readOnly = await seedProject(roles.workspace.id, "RDO");
		await seedProject(roles.workspace.id, "HID");
		await seedGroupGrant(roles.workspace.id, roles.member.user.id, writable.id, "member");
		await seedGroupGrant(roles.workspace.id, roles.member.user.id, readOnly.id, "viewer");
		await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, writable.id, "member");

		const rest = async (token: string, query: string) => {
			await resetRateLimits();
			const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/projects${query}`, {
				headers: authHeaders(token, slug),
			});
			expect(res.status).toBe(200);
			return ((await res.json()) as Array<{ key: string }>).map((p) => p.key).sort();
		};
		expect(await rest(roles.member.token, "")).toEqual(["RDO", "WRT"]);
		expect(await rest(roles.member.token, "?writable=true")).toEqual(["WRT"]);
		expect(await rest(roles.viewer.token, "?writable=true")).toEqual(["WRT"]);
		expect(await rest(roles.owner.token, "?writable=true")).toEqual(["HID", "RDO", "WRT"]);

		const mcp = (await mcpCall<{ content: Array<{ text: string }> }>(
			roles.workspace.id,
			"list_projects",
			{ writable: true },
			authHeaders(roles.member.token, slug)
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;
		expect(JSON.parse(mcp.result.content[0].text).map((p: { key: string }) => p.key)).toEqual([
			"WRT",
		]);
	});

	it("carries the caller's role on each writable project, the strongest grant winning", async () => {
		const { seedProject } = await import("./helpers");
		const roles = await seedWorkspaceRoles();
		const slug = roles.workspace.slug;
		const edit = await seedProject(roles.workspace.id, "EDT");
		const admin = await seedProject(roles.workspace.id, "ADM");
		await seedGroupGrant(roles.workspace.id, roles.member.user.id, edit.id, "member");
		await seedGroupGrant(roles.workspace.id, roles.member.user.id, admin.id, "member");
		await seedGroupGrant(roles.workspace.id, roles.member.user.id, admin.id, "admin");

		const rolesFor = async (token: string) => {
			await resetRateLimits();
			const res = await SELF.fetch(
				`http://localhost/api/workspaces/${slug}/projects?writable=true`,
				{ headers: authHeaders(token, slug) }
			);
			const rows = (await res.json()) as Array<{ key: string; role: string }>;
			return Object.fromEntries(rows.map((p) => [p.key, p.role]));
		};
		expect(await rolesFor(roles.member.token)).toEqual({ ADM: "admin", EDT: "member" });
		expect(await rolesFor(roles.owner.token)).toEqual({ ADM: "admin", EDT: "admin" });
	});
});
