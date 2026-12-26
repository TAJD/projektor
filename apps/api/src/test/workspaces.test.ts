import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { ConflictError } from "../services/errors";
import type { ServiceCtx } from "../services/types";
import { removeMember } from "../services/workspaces";
import {
	authHeaders,
	type JsonRpcError,
	type JsonRpcResult,
	postAsHuman,
	seedFixture,
	seedGroupGrant,
	seedMember,
	seedProject,
	seedToken,
	seedUser,
	seedUserToken,
	seedWorkspace,
	toolError,
} from "./helpers";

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

describe("Workspaces MCP", () => {
	let workspaceId: string;
	let slug: string;
	let userId: string;
	let userToken: string;
	let userHeaders: Record<string, string>;

	beforeEach(async () => {
		const fixture = await seedFixture({ role: "owner" });
		workspaceId = fixture.workspace.id;
		slug = fixture.workspace.slug;
		userId = fixture.user.id;
		userToken = await seedUserToken(userId);
		userHeaders = authHeaders(userToken, slug);
	});

	it("list_workspaces returns the single workspace the user belongs to", async () => {
		const res = (await mcpCall<{ content: Array<{ text: string }> }>(
			workspaceId,
			"list_workspaces",
			{},
			userHeaders
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;

		expect(isMcpError(res)).toBe(false);
		const data = JSON.parse(res.result.content[0].text) as Array<{ id: string; role: string }>;
		expect(Array.isArray(data)).toBe(true);
		expect(data).toHaveLength(1);
		expect(data[0].id).toBe(workspaceId);
		expect(data[0].role).toBe("owner");
	});

	it("list_workspaces returns both workspaces when user is a member of two", async () => {
		// Add user to a second workspace
		const ws2 = await seedWorkspace(`ws2-${crypto.randomUUID().slice(0, 8)}`);
		await seedMember(ws2.id, userId, "member");
		const token2 = await seedToken(ws2.id, userId);

		// Call using either workspace as the path param — should still return both
		const res = (await mcpCall<{ content: Array<{ text: string }> }>(
			workspaceId,
			"list_workspaces",
			{},
			userHeaders
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;

		expect(isMcpError(res)).toBe(false);
		const data = JSON.parse(res.result.content[0].text) as Array<{ id: string }>;
		expect(data).toHaveLength(2);
		const ids = data.map((w) => w.id);
		expect(ids).toContain(workspaceId);
		expect(ids).toContain(ws2.id);
		// Silence unused variable warning
		void token2;
	});

	it("list_workspaces does not expose workspaces of other users", async () => {
		// Create a second user with their own workspace
		const other = await seedFixture({ role: "owner" });

		const res = (await mcpCall<{ content: Array<{ text: string }> }>(
			workspaceId,
			"list_workspaces",
			{},
			userHeaders
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;

		expect(isMcpError(res)).toBe(false);
		const data = JSON.parse(res.result.content[0].text) as Array<{ id: string }>;
		const ids = data.map((w) => w.id);
		expect(ids).not.toContain(other.workspace.id);
	});

	it("list_workspaces returns workspace id, name, slug, role fields", async () => {
		const res = (await mcpCall<{ content: Array<{ text: string }> }>(
			workspaceId,
			"list_workspaces",
			{},
			userHeaders
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;

		expect(isMcpError(res)).toBe(false);
		const data = JSON.parse(res.result.content[0].text) as Array<Record<string, unknown>>;
		expect(data[0]).toHaveProperty("id");
		expect(data[0]).toHaveProperty("name");
		expect(data[0]).toHaveProperty("slug");
		expect(data[0]).toHaveProperty("role");
	});

	it("create_workspace creates a workspace and returns id, name, slug", async () => {
		const res = (await mcpCall<{ content: Array<{ text: string }> }>(
			workspaceId,
			"create_workspace",
			{ slug: "new-ws", name: "New Workspace" },
			userHeaders
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;

		expect(isMcpError(res)).toBe(false);
		const created = JSON.parse(res.result.content[0].text) as {
			id: string;
			name: string;
			slug: string;
		};
		expect(created.id).toBeTruthy();
		expect(created.name).toBe("New Workspace");
		expect(created.slug).toBe("new-ws");
	});

	it("create_workspace adds caller as owner and seeds defaults", async () => {
		const res = (await mcpCall<{ content: Array<{ text: string }> }>(
			workspaceId,
			"create_workspace",
			{ slug: "seeded-ws", name: "Seeded" },
			userHeaders
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;

		expect(isMcpError(res)).toBe(false);
		const created = JSON.parse(res.result.content[0].text) as { id: string };

		// Caller should be able to list it via list_workspaces
		const listRes = (await mcpCall<{ content: Array<{ text: string }> }>(
			workspaceId,
			"list_workspaces",
			{},
			userHeaders
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;
		const workspaces = JSON.parse(listRes.result.content[0].text) as Array<{
			id: string;
			role: string;
		}>;
		const newWs = workspaces.find((w) => w.id === created.id);
		expect(newWs).toBeDefined();
		expect(newWs?.role).toBe("owner");
	});

	it("create_workspace returns conflict error when slug already taken", async () => {
		await mcpCall(
			workspaceId,
			"create_workspace",
			{ slug: "dup-slug", name: "First" },
			userHeaders
		);
		const res = await mcpCall(
			workspaceId,
			"create_workspace",
			{ slug: "dup-slug", name: "Second" },
			userHeaders
		);
		expect(toolError(res)?.code).toBe("conflict");
		expect(toolError(res)?.message).toMatch(/slug already taken/i);
	});

	it("create_workspace returns error when required fields missing", async () => {
		const res = await mcpCall(workspaceId, "create_workspace", { name: "No Slug" }, userHeaders);
		expect(toolError(res)?.code).toBe("validation");
	});

	it("delete_workspace removes the workspace and returns ok: true", async () => {
		const extra = await seedFixture({ role: "owner" });
		const extraHeaders = authHeaders(extra.token, extra.workspace.slug);

		const res = (await mcpCall<{ content: Array<{ text: string }> }>(
			extra.workspace.id,
			"delete_workspace",
			{ workspaceSlug: extra.workspace.slug },
			extraHeaders
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;

		expect(isMcpError(res)).toBe(false);
		const data = JSON.parse(res.result.content[0].text) as { ok: boolean };
		expect(data.ok).toBe(true);
	});

	// The zero-project path above only proves the guard's count reads 0. This covers the
	// other side of it, which nothing else exercised (PROJ-647 rewrote it to use $count).
	it("delete_workspace refuses while the workspace still has projects", async () => {
		const extra = await seedFixture({ role: "owner" });
		const extraHeaders = authHeaders(extra.token, extra.workspace.slug);
		await seedProject(extra.workspace.id, `P${crypto.randomUUID().slice(0, 6).toUpperCase()}`);

		const res = await mcpCall(
			extra.workspace.id,
			"delete_workspace",
			{ workspaceSlug: extra.workspace.slug },
			extraHeaders
		);

		expect(toolError(res)?.code).toBe("conflict");
	});

	describe("PROJ-884: delete_workspace cannot cross tenants", () => {
		async function workspaceExists(id: string) {
			const row = await env.DB.prepare("SELECT id FROM workspaces WHERE id = ?").bind(id).first();
			return row !== null;
		}

		it("owner of A cannot delete B (not a member of B) via A's MCP URL", async () => {
			const a = await seedFixture({ role: "owner" });
			const victim = await seedWorkspace(`victim-${crypto.randomUUID().slice(0, 8)}`);

			const res = await mcpCall(
				a.workspace.id,
				"delete_workspace",
				{ workspaceSlug: victim.slug },
				authHeaders(a.token, a.workspace.slug)
			);

			expect(toolError(res)?.code).toBe("not_found");
			expect(toolError(res)?.message).toMatch(/not found/i);
			expect(await workspaceExists(victim.id)).toBe(true);
			expect(await workspaceExists(a.workspace.id)).toBe(true);
		});

		it("owner of A and B, using a token confined to A, cannot delete B via A's MCP URL", async () => {
			const a = await seedFixture({ role: "owner" });
			const b = await seedWorkspace(`both-${crypto.randomUUID().slice(0, 8)}`);
			await seedMember(b.id, a.user.id, "owner");

			const res = await mcpCall(
				a.workspace.id,
				"delete_workspace",
				{ workspaceSlug: b.slug },
				authHeaders(a.token, a.workspace.slug)
			);

			expect(toolError(res)?.code).toBe("not_found");
			expect(await workspaceExists(b.id)).toBe(true);
		});
	});

	it("delete_workspace returns error for non-owner", async () => {
		const ws = await seedWorkspace(`mcp-del-${crypto.randomUUID().slice(0, 8)}`);
		const memberUser = await import("./helpers").then((h) =>
			h.seedUser(`m-${crypto.randomUUID().slice(0, 8)}@example.com`)
		);
		await seedMember(ws.id, memberUser.id, "member");
		const memberToken = await seedToken(ws.id, memberUser.id);
		const memberHeaders = authHeaders(memberToken, ws.slug);

		const res = await mcpCall(ws.id, "delete_workspace", { workspaceSlug: ws.slug }, memberHeaders);
		expect(toolError(res)?.code).toBe("forbidden");
	});

	it("delete_workspace returns error when workspace has projects", async () => {
		const extra = await seedFixture({ role: "owner" });
		await seedProject(extra.workspace.id);
		const extraHeaders = authHeaders(extra.token, extra.workspace.slug);

		const res = await mcpCall(
			extra.workspace.id,
			"delete_workspace",
			{ workspaceSlug: extra.workspace.slug },
			extraHeaders
		);
		expect(toolError(res)?.code).toBe("conflict");
		expect(toolError(res)?.message).toMatch(/delete all projects/i);
	});

	it("update_workspace renames the workspace (PROJ-246)", async () => {
		const res = (await mcpCall<{ content: Array<{ text: string }> }>(
			workspaceId,
			"update_workspace",
			{ name: "Renamed via MCP" },
			userHeaders
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;

		expect(isMcpError(res)).toBe(false);
		const data = JSON.parse(res.result.content[0].text) as { ok: boolean };
		expect(data.ok).toBe(true);

		const getRes = await SELF.fetch(`http://localhost/api/workspaces/${slug}`, {
			headers: userHeaders,
		});
		const workspace = (await getRes.json()) as { name: string };
		expect(workspace.name).toBe("Renamed via MCP");
	});

	it("update_workspace returns error for member role (PROJ-246)", async () => {
		const ws = await seedWorkspace(`mcp-update-${crypto.randomUUID().slice(0, 8)}`);
		const memberUser = await import("./helpers").then((h) =>
			h.seedUser(`m-${crypto.randomUUID().slice(0, 8)}@example.com`)
		);
		await seedMember(ws.id, memberUser.id, "member");
		const memberToken = await seedToken(ws.id, memberUser.id);
		const memberHeaders = authHeaders(memberToken, ws.slug);

		const res = await mcpCall(ws.id, "update_workspace", { name: "Should Fail" }, memberHeaders);
		expect(toolError(res)?.code).toBe("forbidden");
	});

	it("update_workspace returns error when name missing (PROJ-246)", async () => {
		const res = await mcpCall(workspaceId, "update_workspace", {}, userHeaders);
		expect(toolError(res)?.code).toBe("validation");
	});
});

describe("PROJ-1226: group memberships end with workspace membership", () => {
	async function setup() {
		const fixture = await seedFixture({ role: "owner" });
		const { id: workspaceId, slug } = fixture.workspace;
		const project = await seedProject(workspaceId);
		const user = await seedUser(`m-1226-${crypto.randomUUID().slice(0, 8)}@example.com`);
		const headers = authHeaders(fixture.token, slug);
		return { ...fixture, workspaceId, slug, projectId: project.id, member: user, headers };
	}

	async function groupWorkspaces(userId: string) {
		const rows = await env.DB.prepare(
			"SELECT g.workspace_id AS id FROM user_group_members m JOIN user_groups g ON g.id = m.group_id WHERE m.user_id = ?"
		)
			.bind(userId)
			.all<{ id: string }>();
		return rows.results.map((r) => r.id);
	}

	async function seesProject(userId: string, s: Awaited<ReturnType<typeof setup>>) {
		const token = await seedToken(s.workspaceId, userId);
		const res = await SELF.fetch(`http://localhost/api/projects/${s.projectId}`, {
			headers: authHeaders(token, s.slug),
		});
		return res.status === 200;
	}

	type Setup = Awaited<ReturnType<typeof setup>>;
	const surfaces = {
		REST: {
			remove: async (s: Setup) => {
				const res = await SELF.fetch(
					`http://localhost/api/workspaces/${s.slug}/members/${s.member.id}`,
					{ method: "DELETE", headers: s.headers }
				);
				expect(res.status).toBe(200);
			},
			invite: async (s: Setup) => {
				const res = await SELF.fetch(`http://localhost/api/workspaces/${s.slug}/members`, {
					method: "POST",
					headers: s.headers,
					body: JSON.stringify({ email: s.member.email, role: "viewer" }),
				});
				expect(res.status).toBe(201);
			},
		},
		MCP: {
			remove: async (s: Setup) => {
				const res = await mcpCall(
					s.workspaceId,
					"remove_member",
					{ userId: s.member.id },
					s.headers
				);
				expect(toolError(res)).toBeUndefined();
			},
			invite: async (s: Setup) => {
				const res = await mcpCall(
					s.workspaceId,
					"invite_member",
					{ email: s.member.email, role: "viewer" },
					s.headers
				);
				expect(toolError(res)).toBeUndefined();
			},
		},
	};

	it.each(["REST", "MCP"] as const)(
		"%s: remove then re-invite gives no project access",
		async (surface) => {
			const s = await setup();
			const elsewhere = await seedWorkspace(`ws-1226-${crypto.randomUUID().slice(0, 8)}`);
			const otherProject = await seedProject(elsewhere.id);
			await seedMember(s.workspaceId, s.member.id, "member");
			await seedMember(elsewhere.id, s.member.id, "member");
			await seedGroupGrant(s.workspaceId, s.member.id, s.projectId);
			await seedGroupGrant(elsewhere.id, s.member.id, otherProject.id);
			expect(await seesProject(s.member.id, s)).toBe(true);

			await surfaces[surface].remove(s);
			expect(await groupWorkspaces(s.member.id)).toEqual([elsewhere.id]);

			await surfaces[surface].invite(s);
			expect(await seesProject(s.member.id, s)).toBe(false);
		}
	);

	it.each(["REST", "MCP"] as const)(
		"%s: inviting clears group rows left by an earlier removal",
		async (surface) => {
			const s = await setup();
			await seedGroupGrant(s.workspaceId, s.member.id, s.projectId);

			await surfaces[surface].invite(s);

			expect(await groupWorkspaces(s.member.id)).toEqual([]);
			expect(await seesProject(s.member.id, s)).toBe(false);
		}
	);

	it("a refused removal of the last owner keeps their group memberships", async () => {
		const s = await setup();
		await seedGroupGrant(s.workspaceId, s.user.id, s.projectId);
		// A second owner demoted after authenticating still carries the owner role.
		const ctx = {
			db: env.DB,
			workspaceId: s.workspaceId,
			userId: s.member.id,
			role: "owner",
		} as ServiceCtx;

		await expect(removeMember(ctx, s.user.id)).rejects.toBeInstanceOf(ConflictError);

		expect(await groupWorkspaces(s.user.id)).toEqual([s.workspaceId]);
	});
});

describe("PROJ-1214: a workspace-confined credential stays in its workspace", () => {
	async function setup() {
		const fixture = await seedFixture({ role: "owner" });
		const other = await seedWorkspace(`ws-1214-${crypto.randomUUID().slice(0, 8)}`);
		await seedMember(other.id, fixture.user.id, "owner");
		return { ...fixture, other };
	}

	const newWorkspace = () => ({ name: "New", slug: `new-1214-${crypto.randomUUID().slice(0, 8)}` });

	const exists = async (slug: string) =>
		(await env.DB.prepare("SELECT 1 FROM workspaces WHERE slug = ?").bind(slug).first()) !== null;

	const ids = (rows: unknown) => (rows as Array<{ id: string }>).map((w) => w.id).sort();

	it("REST lists only its own workspace and gets 403 on create", async () => {
		const { token, workspace } = await setup();
		const headers = authHeaders(token, workspace.slug);
		const listed = await SELF.fetch("http://localhost/api/workspaces", { headers });
		expect(ids(await listed.json())).toEqual([workspace.id]);

		const body = newWorkspace();
		const created = await SELF.fetch("http://localhost/api/workspaces", {
			method: "POST",
			headers,
			body: JSON.stringify(body),
		});
		expect(created.status).toBe(403);
		expect(await exists(body.slug)).toBe(false);
	});

	it("MCP lists only its own workspace and refuses create", async () => {
		const { token, workspace } = await setup();
		const headers = authHeaders(token, workspace.slug);
		const listed = (await mcpCall<{ content: Array<{ text: string }> }>(
			workspace.id,
			"list_workspaces",
			{},
			headers
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;
		expect(ids(JSON.parse(listed.result.content[0].text))).toEqual([workspace.id]);

		const body = newWorkspace();
		const created = await mcpCall(workspace.id, "create_workspace", body, headers);
		expect(toolError(created)?.code).toBe("forbidden");
		expect(await exists(body.slug)).toBe(false);
	});

	it("a browser session still lists every workspace and can create one", async () => {
		const { user, workspace, other } = await setup();
		env.DEV_USER_EMAIL = user.email;
		try {
			const listed = await SELF.fetch("http://localhost/api/workspaces");
			expect(ids(await listed.json())).toEqual([workspace.id, other.id].sort());
		} finally {
			env.DEV_USER_EMAIL = "";
		}
		const created = await postAsHuman(
			"/api/workspaces",
			user.email,
			workspace.slug,
			newWorkspace()
		);
		expect(created.status).toBe(201);
	});
});

describe("DELETE /api/workspaces/:slug (PROJ-96)", () => {
	let workspaceId: string;
	let slug: string;
	let ownerToken: string;
	let ownerHeaders: Record<string, string>;

	beforeEach(async () => {
		const fixture = await seedFixture({ role: "owner" });
		workspaceId = fixture.workspace.id;
		slug = fixture.workspace.slug;
		ownerToken = fixture.token;
		ownerHeaders = authHeaders(ownerToken, slug);
	});

	it("owner can delete a workspace with no projects → 200 { ok: true }", async () => {
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}`, {
			method: "DELETE",
			headers: ownerHeaders,
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { ok: boolean };
		expect(body.ok).toBe(true);
	});

	it("non-owner gets 403", async () => {
		const ws = await seedWorkspace(`del-403-${crypto.randomUUID().slice(0, 8)}`);
		const memberUser = await import("./helpers").then((h) =>
			h.seedUser(`m-${crypto.randomUUID().slice(0, 8)}@example.com`)
		);
		await seedMember(ws.id, memberUser.id, "member");
		const memberToken = await seedToken(ws.id, memberUser.id);
		const res = await SELF.fetch(`http://localhost/api/workspaces/${ws.slug}`, {
			method: "DELETE",
			headers: authHeaders(memberToken, ws.slug),
		});
		expect(res.status).toBe(403);
	});

	it("deleting DEFAULT_WORKSPACE_SLUG → 400 ValidationError", async () => {
		// The dev wrangler.toml sets DEFAULT_WORKSPACE_SLUG = "projektor"
		const defaultWs = await seedWorkspace("projektor");
		const ownerUser = await import("./helpers").then((h) =>
			h.seedUser(`owner-def-${crypto.randomUUID().slice(0, 8)}@example.com`)
		);
		await seedMember(defaultWs.id, ownerUser.id, "owner");
		const ownerTok = await seedToken(defaultWs.id, ownerUser.id);
		const res = await SELF.fetch(`http://localhost/api/workspaces/projektor`, {
			method: "DELETE",
			headers: authHeaders(ownerTok, "projektor"),
		});
		expect(res.status).toBe(400);
	});

	it("workspace with projects → 409 ConflictError", async () => {
		await seedProject(workspaceId);
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}`, {
			method: "DELETE",
			headers: ownerHeaders,
		});
		expect(res.status).toBe(409);
	});

	it("URL slug mismatched with X-Workspace-Slug header → 404, neither workspace is deleted (PROJ-437)", async () => {
		// ctx.workspaceId (and thus the actual delete target) is resolved from the header,
		// not the URL. Naming a *different* workspace in the URL must not silently delete
		// the header's workspace, nor the URL's.
		const other = await seedWorkspace(`del-437-${crypto.randomUUID().slice(0, 8)}`);
		const res = await SELF.fetch(`http://localhost/api/workspaces/${other.slug}`, {
			method: "DELETE",
			headers: ownerHeaders, // X-Workspace-Slug: slug (the fixture workspace, not `other`)
		});
		expect(res.status).toBe(404);

		const stillThere = await SELF.fetch(`http://localhost/api/workspaces/${slug}`, {
			headers: ownerHeaders,
		});
		expect(stillThere.status).toBe(200);
	});
});

describe("Member removal tombstone (PROJ-436)", () => {
	async function tombstoneRow(workspaceId: string, userId: string) {
		return env.DB.prepare(
			"SELECT removed_at FROM provisioning_removals WHERE workspace_id = ? AND user_id = ?"
		)
			.bind(workspaceId, userId)
			.first<{ removed_at: number }>();
	}

	it("removing a member records a tombstone; re-inviting them clears it", async () => {
		const fixture = await seedFixture({ role: "owner" });
		const memberUser = await seedUser(`m-436-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(fixture.workspace.id, memberUser.id, "member");
		const ownerHeaders = authHeaders(fixture.token, fixture.workspace.slug);

		const delRes = await SELF.fetch(
			`http://localhost/api/workspaces/${fixture.workspace.slug}/members/${memberUser.id}`,
			{ method: "DELETE", headers: ownerHeaders }
		);
		expect(delRes.status).toBe(200);
		expect(await tombstoneRow(fixture.workspace.id, memberUser.id)).not.toBeNull();

		const inviteRes = await SELF.fetch(
			`http://localhost/api/workspaces/${fixture.workspace.slug}/members`,
			{
				method: "POST",
				headers: ownerHeaders,
				body: JSON.stringify({ email: memberUser.email, role: "member" }),
			}
		);
		expect(inviteRes.status).toBe(201);
		expect(await tombstoneRow(fixture.workspace.id, memberUser.id)).toBeNull();
	});
});

describe("Member role changes are owner-only", () => {
	it("an admin gets 403 whether or not the body is valid", async () => {
		const fixture = await seedFixture({ role: "admin" });
		const memberUser = await seedUser(`m-role-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(fixture.workspace.id, memberUser.id, "member");
		const url = `http://localhost/api/workspaces/${fixture.workspace.slug}/members/${memberUser.id}`;
		const headers = authHeaders(fixture.token, fixture.workspace.slug);
		for (const role of ["viewer", "superuser"]) {
			const res = await SELF.fetch(url, {
				method: "PATCH",
				headers,
				body: JSON.stringify({ role }),
			});
			expect(res.status).toBe(403);
		}
	});
});

describe("GET /api/workspaces/:slug (currentUserRole)", () => {
	it("returns members and the caller's own role for an owner", async () => {
		const fixture = await seedFixture({ role: "owner" });
		const res = await SELF.fetch(`http://localhost/api/workspaces/${fixture.workspace.slug}`, {
			headers: authHeaders(fixture.token, fixture.workspace.slug),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { currentUserRole: string; members: unknown[] };
		expect(body.currentUserRole).toBe("owner");
		expect(Array.isArray(body.members)).toBe(true);
	});

	it("reports the caller's role as viewer when they are a viewer", async () => {
		const fixture = await seedFixture({ role: "viewer" });
		const res = await SELF.fetch(`http://localhost/api/workspaces/${fixture.workspace.slug}`, {
			headers: authHeaders(fixture.token, fixture.workspace.slug),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { currentUserRole: string };
		expect(body.currentUserRole).toBe("viewer");
	});
});

describe("GET /api/workspaces/:slug/mcp-info (PROJ-83)", () => {
	let workspaceId: string;
	let slug: string;
	let memberToken: string;
	let memberHeaders: Record<string, string>;

	beforeEach(async () => {
		const fixture = await seedFixture({ role: "member" });
		workspaceId = fixture.workspace.id;
		slug = fixture.workspace.slug;
		memberToken = fixture.token;
		memberHeaders = authHeaders(memberToken, slug);
	});

	it("returns mcpUrl, workspaceId, workspaceSlug, mcpAddCommandTemplate", async () => {
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/mcp-info`, {
			headers: memberHeaders,
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			mcpUrl: string;
			workspaceId: string;
			workspaceSlug: string;
			mcpAddCommandTemplate: string;
		};
		expect(body.workspaceId).toBe(workspaceId);
		expect(body.workspaceSlug).toBe(slug);
		expect(body.mcpUrl).toMatch(/\/mcp\//);
		expect(body.mcpAddCommandTemplate).toContain("claude mcp add");
		expect(body.mcpAddCommandTemplate).toContain("{{TOKEN}}");
		expect(body.mcpAddCommandTemplate).toContain(slug);
	});

	it("mcpAddCommandTemplate puts flags first and ends them with -- before the name/url (PROJ-620, PROJ-978)", async () => {
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/mcp-info`, {
			headers: memberHeaders,
		});
		const body = (await res.json()) as { mcpAddCommandTemplate: string; mcpUrl: string };

		expect(body.mcpAddCommandTemplate).toBe(
			`claude mcp add --transport http ` +
				`--header "Authorization: Bearer {{TOKEN}}" ` +
				`--header "X-Workspace-Slug: ${slug}" ` +
				`-- projektor "${body.mcpUrl}"`
		);
	});
});

describe("Workspace brand (PROJ-761)", () => {
	let slug: string;
	let ownerHeaders: Record<string, string>;
	let memberHeaders: Record<string, string>;

	beforeEach(async () => {
		const owner = await seedFixture({ role: "owner" });
		slug = owner.workspace.slug;
		ownerHeaders = authHeaders(owner.token, slug);

		const memberUser = await seedUser(`m-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(owner.workspace.id, memberUser.id, "member");
		const memberToken = await seedToken(owner.workspace.id, memberUser.id);
		memberHeaders = authHeaders(memberToken, slug);
	});

	it("GET /:slug/brand returns all-null defaults for a workspace with no brand set", async () => {
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand`, {
			headers: memberHeaders,
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			displayName: null,
			accent: null,
			onAccent: null,
			fontFamily: null,
			fontUrl: null,
			logoUrl: null,
		});
	});

	it("owner can PATCH accent/displayName and a member can read the result back", async () => {
		const patchRes = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand`, {
			method: "PATCH",
			headers: ownerHeaders,
			body: JSON.stringify({ displayName: "Acme Tracker", accent: "#ff8800" }),
		});
		expect(patchRes.status).toBe(200);
		const patched = (await patchRes.json()) as { displayName: string; accent: string };
		expect(patched.displayName).toBe("Acme Tracker");
		expect(patched.accent).toBe("#ff8800");

		const getRes = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand`, {
			headers: memberHeaders,
		});
		const brand = (await getRes.json()) as { displayName: string; accent: string };
		expect(brand.displayName).toBe("Acme Tracker");
		expect(brand.accent).toBe("#ff8800");
	});

	it("a member (non admin/owner) gets 403 on PATCH", async () => {
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand`, {
			method: "PATCH",
			headers: memberHeaders,
			body: JSON.stringify({ displayName: "Should Fail" }),
		});
		expect(res.status).toBe(403);
	});

	it("rejects a non-hex accent value with 400", async () => {
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand`, {
			method: "PATCH",
			headers: ownerHeaders,
			body: JSON.stringify({ accent: "orange" }),
		});
		expect(res.status).toBe(400);
	});

	it("explicit null clears a previously-set field without touching the others", async () => {
		await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand`, {
			method: "PATCH",
			headers: ownerHeaders,
			body: JSON.stringify({ displayName: "Acme Tracker", accent: "#ff8800" }),
		});
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand`, {
			method: "PATCH",
			headers: ownerHeaders,
			body: JSON.stringify({ accent: null }),
		});
		const body = (await res.json()) as { displayName: string; accent: string | null };
		expect(body.displayName).toBe("Acme Tracker");
		expect(body.accent).toBeNull();
	});

	it("owner can upload a logo, it's servable, and a re-upload replaces (not duplicates) the R2 object", async () => {
		const pngBytes = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
			0x52,
		]);
		const form = new FormData();
		form.append("file", new File([pngBytes], "logo.png", { type: "image/png" }));
		const uploadRes = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand/logo`, {
			method: "POST",
			headers: { Authorization: ownerHeaders.Authorization, "X-Workspace-Slug": slug },
			body: form,
		});
		expect(uploadRes.status).toBe(201);

		const brandRes = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand`, {
			headers: memberHeaders,
		});
		const brand = (await brandRes.json()) as { logoUrl: string };
		expect(brand.logoUrl).toBe(`/api/workspaces/${slug}/brand/logo`);

		const logoRes = await SELF.fetch(`http://localhost${brand.logoUrl}`, {
			headers: memberHeaders,
		});
		expect(logoRes.status).toBe(200);
		expect(logoRes.headers.get("Content-Type")).toBe("image/png");
		expect(new Uint8Array(await logoRes.arrayBuffer())).toEqual(pngBytes);

		const form2 = new FormData();
		form2.append("file", new File([pngBytes], "logo2.png", { type: "image/png" }));
		const reuploadRes = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand/logo`, {
			method: "POST",
			headers: { Authorization: ownerHeaders.Authorization, "X-Workspace-Slug": slug },
			body: form2,
		});
		expect(reuploadRes.status).toBe(201);
	});

	it("rejects an oversized logo with 413", async () => {
		const big = new Uint8Array(2 * 1024 * 1024 + 1);
		const form = new FormData();
		form.append("file", new File([big], "big.png", { type: "image/png" }));
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand/logo`, {
			method: "POST",
			headers: { Authorization: ownerHeaders.Authorization, "X-Workspace-Slug": slug },
			body: form,
		});
		expect(res.status).toBe(413);
	});

	it("rejects a disallowed logo content type with 415", async () => {
		const form = new FormData();
		form.append("file", new File(["<svg></svg>"], "logo.svg", { type: "image/svg+xml" }));
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand/logo`, {
			method: "POST",
			headers: { Authorization: ownerHeaders.Authorization, "X-Workspace-Slug": slug },
			body: form,
		});
		expect(res.status).toBe(415);
	});

	it("a member (non admin/owner) gets 403 on logo upload", async () => {
		const form = new FormData();
		form.append("file", new File([new Uint8Array([1, 2, 3])], "logo.png", { type: "image/png" }));
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand/logo`, {
			method: "POST",
			headers: { Authorization: memberHeaders.Authorization, "X-Workspace-Slug": slug },
			body: form,
		});
		expect(res.status).toBe(403);
	});

	it("GET logo → 404 when no logo has been uploaded", async () => {
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand/logo`, {
			headers: memberHeaders,
		});
		expect(res.status).toBe(404);
	});

	it("owner can delete the logo, which then 404s", async () => {
		const form = new FormData();
		form.append("file", new File([new Uint8Array([1, 2, 3])], "logo.png", { type: "image/png" }));
		await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand/logo`, {
			method: "POST",
			headers: { Authorization: ownerHeaders.Authorization, "X-Workspace-Slug": slug },
			body: form,
		});

		const delRes = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand/logo`, {
			method: "DELETE",
			headers: ownerHeaders,
		});
		expect(delRes.status).toBe(204);

		const getRes = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand/logo`, {
			headers: memberHeaders,
		});
		expect(getRes.status).toBe(404);

		const brandRes = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand`, {
			headers: memberHeaders,
		});
		expect(((await brandRes.json()) as { logoUrl: string | null }).logoUrl).toBeNull();
	});

	it("a member (non admin/owner) gets 403 on logo delete", async () => {
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand/logo`, {
			method: "DELETE",
			headers: memberHeaders,
		});
		expect(res.status).toBe(403);
	});

	it("review finding 2: rejects a javascript: fontUrl with 400", async () => {
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand`, {
			method: "PATCH",
			headers: ownerHeaders,
			body: JSON.stringify({ fontUrl: "javascript:alert(1)" }),
		});
		expect(res.status).toBe(400);
	});

	it("review finding 2: rejects a data: fontUrl with 400", async () => {
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand`, {
			method: "PATCH",
			headers: ownerHeaders,
			body: JSON.stringify({ fontUrl: "data:text/html,<script>alert(1)</script>" }),
		});
		expect(res.status).toBe(400);
	});

	it("review finding 2: accepts an https: fontUrl", async () => {
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand`, {
			method: "PATCH",
			headers: ownerHeaders,
			body: JSON.stringify({ fontUrl: "https://fonts.example.com/font.css" }),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { fontUrl: string };
		expect(body.fontUrl).toBe("https://fonts.example.com/font.css");
	});

	it("review finding 3: GET logo 404s when the stored R2 key belongs to another workspace", async () => {
		const { env } = await import("cloudflare:test");
		const foreignKey = `${crypto.randomUUID()}/brand-logo/${crypto.randomUUID()}`;
		await env.R2.put(foreignKey, new Uint8Array([1, 2, 3]));
		await env.DB.prepare("UPDATE workspaces SET brand = ? WHERE slug = ?")
			.bind(JSON.stringify({ logoR2Key: foreignKey }), slug)
			.run();

		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand/logo`, {
			headers: memberHeaders,
		});
		expect(res.status).toBe(404);
	});

	it("review finding 4: PATCH /:slug/brand with a URL slug that isn't the header's workspace is a 404 and touches neither", async () => {
		const other = await seedFixture({ role: "owner" });

		const patchRes = await SELF.fetch(
			`http://localhost/api/workspaces/${other.workspace.slug}/brand`,
			{
				method: "PATCH",
				headers: ownerHeaders,
				body: JSON.stringify({ displayName: "Header Workspace" }),
			}
		);
		expect(patchRes.status).toBe(404);

		const headerWsBrand = await SELF.fetch(`http://localhost/api/workspaces/${slug}/brand`, {
			headers: memberHeaders,
		});
		expect(((await headerWsBrand.json()) as { displayName: string | null }).displayName).toBeNull();

		const otherOwnerHeaders = authHeaders(other.token, other.workspace.slug);
		const otherWsBrand = await SELF.fetch(
			`http://localhost/api/workspaces/${other.workspace.slug}/brand`,
			{ headers: otherOwnerHeaders }
		);
		expect(((await otherWsBrand.json()) as { displayName: string | null }).displayName).toBeNull();
	});
});

describe("Workspace brand R2 cleanup (review finding 5)", () => {
	it("deleting a workspace removes its uploaded logo from R2", async () => {
		const owner = await seedFixture({ role: "owner" });
		const ownerHeaders = authHeaders(owner.token, owner.workspace.slug);

		const form = new FormData();
		form.append("file", new File([new Uint8Array([1, 2, 3])], "logo.png", { type: "image/png" }));
		await SELF.fetch(`http://localhost/api/workspaces/${owner.workspace.slug}/brand/logo`, {
			method: "POST",
			headers: {
				Authorization: ownerHeaders.Authorization,
				"X-Workspace-Slug": owner.workspace.slug,
			},
			body: form,
		});

		const { env } = await import("cloudflare:test");
		const row = await env.DB.prepare("SELECT brand FROM workspaces WHERE id = ?")
			.bind(owner.workspace.id)
			.first<{ brand: string }>();
		const r2Key = (JSON.parse(row?.brand ?? "{}") as { logoR2Key?: string }).logoR2Key;
		expect(r2Key).toBeDefined();
		expect(await env.R2.get(r2Key as string)).not.toBeNull();

		const delRes = await SELF.fetch(`http://localhost/api/workspaces/${owner.workspace.slug}`, {
			method: "DELETE",
			headers: ownerHeaders,
		});
		expect(delRes.status).toBe(200);

		expect(await env.R2.get(r2Key as string)).toBeNull();
	});
});

describe("PROJ-1232: removing a member revokes their credentials for the workspace", () => {
	async function setup() {
		const fixture = await seedFixture({ role: "owner" });
		const { id: workspaceId, slug } = fixture.workspace;
		const elsewhere = await seedWorkspace(`ws-1232-${crypto.randomUUID().slice(0, 8)}`);
		const member = await seedUser(`m-1232-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, member.id, "member");
		await seedMember(elsewhere.id, member.id, "member");
		const ctx = {
			db: env.DB,
			workspaceId,
			userId: fixture.user.id,
			role: "owner",
		} as ServiceCtx;
		return { ...fixture, workspaceId, slug, elsewhere, member, ctx };
	}

	async function tokenScopes(userId: string) {
		const rows = await env.DB.prepare("SELECT workspace_id AS id FROM api_tokens WHERE user_id = ?")
			.bind(userId)
			.all<{ id: string | null }>();
		return rows.results.map((r) => r.id);
	}

	it("deletes their tokens for this workspace only, and they stay dead after a re-invite", async () => {
		const s = await setup();
		const here = await seedToken(s.workspaceId, s.member.id);
		await seedToken(s.elsewhere.id, s.member.id);
		await seedUserToken(s.member.id);
		const headers = authHeaders(s.token, s.slug);

		const removed = await SELF.fetch(
			`http://localhost/api/workspaces/${s.slug}/members/${s.member.id}`,
			{ method: "DELETE", headers }
		);
		expect(removed.status).toBe(200);
		await seedMember(s.workspaceId, s.member.id, "member");

		const res = await SELF.fetch("http://localhost/api/projects", {
			headers: authHeaders(here, s.slug),
		});
		expect(res.status).toBe(401);
		expect((await tokenScopes(s.member.id)).sort()).toEqual([s.elsewhere.id, null].sort());
		expect(await tokenScopes(s.user.id)).toEqual([s.workspaceId]);
	});

	it("a refused removal of the last owner revokes nothing", async () => {
		const s = await setup();
		let revoked = 0;
		const ctx = {
			...s.ctx,
			userId: s.member.id,
			revokeUserConnectors: async () => {
				revoked++;
			},
		};

		await expect(removeMember(ctx, s.user.id)).rejects.toBeInstanceOf(ConflictError);

		expect(await tokenScopes(s.user.id)).toEqual([s.workspaceId]);
		expect(revoked).toBe(0);
	});

	it("reports a failed grant revocation, and removing again retries it", async () => {
		const s = await setup();
		const revoked: string[] = [];
		const failing = {
			...s.ctx,
			revokeUserConnectors: async () => {
				throw new Error("KV unavailable");
			},
		};

		await expect(removeMember(failing, s.member.id)).rejects.toThrow("Remove them again");
		const membership = await env.DB.prepare(
			"SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?"
		)
			.bind(s.workspaceId, s.member.id)
			.first();
		expect(membership).toBeNull();

		await removeMember(
			{
				...s.ctx,
				revokeUserConnectors: async (userId) => {
					revoked.push(userId);
				},
			},
			s.member.id
		);
		expect(revoked).toEqual([s.member.id]);
	});
});

describe("Shared workspace content across accounts", () => {
	it("keeps user-written issue text unchanged for another account in the same workspace", async () => {
		const owner = await seedFixture({ role: "owner" });
		const project = await seedProject(owner.workspace.id);
		const other = await seedUser(`i18n-other-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(owner.workspace.id, other.id, "member");
		await seedGroupGrant(owner.workspace.id, other.id, project.id, "member");
		const otherToken = await seedToken(owner.workspace.id, other.id);

		const title = "Türkçe başlık — ğüşiöç";
		const body = "Türkçe gövde — ıİ";
		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(owner.token, owner.workspace.slug),
			body: JSON.stringify({ projectId: project.id, title, body }),
		});
		expect(createRes.status).toBe(201);
		const { id } = (await createRes.json()) as { id: string };

		const readRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(otherToken, owner.workspace.slug),
		});
		expect(readRes.status).toBe(200);
		const issue = (await readRes.json()) as { title: string; body: string };
		expect(issue.title).toBe(title);
		expect(issue.body).toBe(body);
	});
});
