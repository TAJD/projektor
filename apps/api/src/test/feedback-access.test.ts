import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
	authHeaders,
	type JsonRpcResult,
	seedGroupGrant,
	seedProject,
	seedProjectFixture,
	seedWorkspaceRoles,
	toolError,
} from "./helpers";

type Fixture = Readonly<{ projectId: string; token: string; slug: string }>;

async function createSource(
	f: Fixture,
	body: Record<string, unknown> = { name: "Widget" }
): Promise<{ id: string; token: string }> {
	const res = await SELF.fetch(`http://localhost/api/projects/${f.projectId}/feedback-sources`, {
		method: "POST",
		headers: authHeaders(f.token, f.slug),
		body: JSON.stringify(body),
	});
	expect(res.status).toBe(201);
	return (await res.json()) as { id: string; token: string };
}

async function listSources(f: Fixture) {
	return SELF.fetch(`http://localhost/api/projects/${f.projectId}/feedback-sources`, {
		headers: authHeaders(f.token, f.slug),
	});
}

async function submit(token: string, body: Record<string, unknown>, origin?: string) {
	const headers: Record<string, string> = {
		Authorization: `Bearer ${token}`,
		"Content-Type": "application/json",
	};
	if (origin) headers.Origin = origin;
	return SELF.fetch("http://localhost/api/feedback/submit", {
		method: "POST",
		headers,
		body: JSON.stringify(body),
	});
}

async function mcpCall(
	workspaceId: string,
	name: string,
	args: unknown,
	headers: Record<string, string>
): Promise<unknown> {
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

function mcpText<T>(r: unknown): T {
	return JSON.parse(
		(r as JsonRpcResult<{ content: Array<{ text: string }> }>).result.content[0].text
	);
}

async function rolesWithProject() {
	const roles = await seedWorkspaceRoles();
	const proj = await seedProject(roles.workspace.id, "FBA");
	const as = (who: "owner" | "member" | "viewer"): Fixture => ({
		projectId: proj.id,
		token: roles[who].token,
		slug: roles.workspace.slug,
	});
	return { roles, proj, as };
}

describe("PROJ-1118: listing feedback sources needs project access, not admin", () => {
	it("a viewer with a grant can list sources over REST and MCP", async () => {
		const { roles, proj, as } = await rolesWithProject();
		await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, proj.id, "viewer");
		await createSource(as("owner"), { name: "In-app" });

		const res = await listSources(as("viewer"));
		expect(res.status).toBe(200);
		const list = (await res.json()) as Array<{ name: string }>;
		expect(list.map((s) => s.name)).toEqual(["In-app"]);

		const mcp = await mcpCall(
			roles.workspace.id,
			"list_feedback_sources",
			{ projectId: proj.id },
			authHeaders(roles.viewer.token, roles.workspace.slug)
		);
		expect(toolError(mcp)).toBeUndefined();
		expect(mcpText<Array<{ name: string }>>(mcp).map((s) => s.name)).toEqual(["In-app"]);
	});

	it("a member without a grant on the project gets 404", async () => {
		const { as } = await rolesWithProject();
		await createSource(as("owner"));
		const res = await listSources(as("member"));
		expect(res.status).toBe(404);
	});

	it("managing a source stays owner/admin-only for a member with a grant", async () => {
		const { roles, proj, as } = await rolesWithProject();
		await seedGroupGrant(roles.workspace.id, roles.member.user.id, proj.id, "member");
		const { id } = await createSource(as("owner"));
		const res = await SELF.fetch(
			`http://localhost/api/projects/${proj.id}/feedback-sources/${id}/rotate`,
			{ method: "POST", headers: authHeaders(roles.member.token, roles.workspace.slug) }
		);
		expect(res.status).toBe(403);
	});
});

describe("PROJ-1118: get_feedback_source enforces project access", () => {
	it("404s for a workspace member with no grant on the source's project", async () => {
		const { roles, as } = await rolesWithProject();
		const { id } = await createSource(as("owner"));
		const res = await SELF.fetch(`http://localhost/api/feedback-sources/${id}`, {
			headers: authHeaders(roles.member.token, roles.workspace.slug),
		});
		expect(res.status).toBe(404);

		const mcp = await mcpCall(
			roles.workspace.id,
			"get_feedback_source",
			{ sourceId: id },
			authHeaders(roles.member.token, roles.workspace.slug)
		);
		expect(toolError(mcp)?.code).toBe("not_found");
	});

	it("200s for a member with a grant", async () => {
		const { roles, proj, as } = await rolesWithProject();
		await seedGroupGrant(roles.workspace.id, roles.member.user.id, proj.id, "viewer");
		const { id } = await createSource(as("owner"));
		const res = await SELF.fetch(`http://localhost/api/feedback-sources/${id}`, {
			headers: authHeaders(roles.member.token, roles.workspace.slug),
		});
		expect(res.status).toBe(200);
		expect(((await res.json()) as { projectId: string }).projectId).toBe(proj.id);
	});
});

describe("PROJ-1118: token preview is a hint of the raw token", () => {
	it("shows fbk_… plus the token's last 4 characters, and follows a rotate", async () => {
		const f = await seedProjectFixture({ role: "owner" });
		const { id, token } = await createSource(f);

		const list = (await (await listSources(f)).json()) as Array<{ tokenPreview: string | null }>;
		expect(list[0].tokenPreview).toBe(`fbk_…${token.slice(-4)}`);

		const rotated = await SELF.fetch(
			`http://localhost/api/projects/${f.projectId}/feedback-sources/${id}/rotate`,
			{ method: "POST", headers: authHeaders(f.token, f.slug) }
		);
		const { token: newToken } = (await rotated.json()) as { token: string };
		const one = await SELF.fetch(`http://localhost/api/feedback-sources/${id}`, {
			headers: authHeaders(f.token, f.slug),
		});
		expect(((await one.json()) as { tokenPreview: string }).tokenPreview).toBe(
			`fbk_…${newToken.slice(-4)}`
		);
	});

	it("is null for a source minted before hints existed, and never exposes the hash", async () => {
		const f = await seedProjectFixture({ role: "owner" });
		const { id } = await createSource(f);
		await env.DB.prepare("UPDATE feedback_sources SET token_hint = NULL WHERE id = ?")
			.bind(id)
			.run();
		const hash = await env.DB.prepare("SELECT token_hash FROM feedback_sources WHERE id = ?")
			.bind(id)
			.first<{ token_hash: string }>();

		const res = await listSources(f);
		const text = await res.text();
		expect((JSON.parse(text) as Array<{ tokenPreview: string | null }>)[0].tokenPreview).toBeNull();
		expect(text).not.toContain(hash!.token_hash.slice(0, 12));
	});
});

describe("PROJ-1118: allowedOrigins can be edited after creation", () => {
	it("PATCH replaces the list, and null removes the restriction", async () => {
		const f = await seedProjectFixture({ role: "owner" });
		const { id, token } = await createSource(f, {
			name: "W",
			allowedOrigins: ["https://old.example"],
		});
		const patch = (allowedOrigins: string[] | null) =>
			SELF.fetch(`http://localhost/api/projects/${f.projectId}/feedback-sources/${id}`, {
				method: "PATCH",
				headers: authHeaders(f.token, f.slug),
				body: JSON.stringify({ allowedOrigins }),
			});

		expect((await patch(["https://new.example"])).status).toBe(200);
		const listed = (await (await listSources(f)).json()) as Array<{
			allowedOrigins: string[] | null;
		}>;
		expect(listed[0].allowedOrigins).toEqual(["https://new.example"]);

		const res = await submit(token, { body: "hi" }, "https://new.example");
		expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://new.example");
		const old = await submit(token, { body: "hi" }, "https://old.example");
		expect(old.headers.get("Access-Control-Allow-Origin")).toBeNull();

		expect((await patch(null)).status).toBe(200);
		const cleared = (await (await listSources(f)).json()) as Array<{
			allowedOrigins: string[] | null;
		}>;
		expect(cleared[0].allowedOrigins).toBeNull();
	});

	it("update_feedback_source accepts allowedOrigins over MCP", async () => {
		const f = await seedProjectFixture({ role: "owner" });
		const { id } = await createSource(f);
		const mcp = await mcpCall(
			f.workspaceId,
			"update_feedback_source",
			{ sourceId: id, allowedOrigins: ["https://app.example"] },
			authHeaders(f.token, f.slug)
		);
		expect(toolError(mcp)).toBeUndefined();
		const row = await env.DB.prepare("SELECT allowed_origins FROM feedback_sources WHERE id = ?")
			.bind(id)
			.first<{ allowed_origins: string }>();
		expect(JSON.parse(row!.allowed_origins)).toEqual(["https://app.example"]);
	});
});

describe("PROJ-1236: allowed origins are checked and tidied when saved", () => {
	const TYPED = [
		"https://Acme.test",
		"https://acme.test:443",
		"https://acme.test/",
		"https://acme.test/feedback?x=1",
	];
	const REFUSED = ["acme.test", "ftp://acme.test", "*"];

	type Save = (
		f: Awaited<ReturnType<typeof seedProjectFixture>>,
		allowedOrigins: string[]
	) => Promise<string | undefined>;

	async function restError(res: Response): Promise<string | undefined> {
		if (res.ok) return undefined;
		expect(res.status).toBe(400);
		return res.text();
	}

	const saves: Array<[string, Save]> = [
		[
			"REST create",
			async (f, allowedOrigins) =>
				restError(
					await SELF.fetch(`http://localhost/api/projects/${f.projectId}/feedback-sources`, {
						method: "POST",
						headers: authHeaders(f.token, f.slug),
						body: JSON.stringify({ name: "W", allowedOrigins }),
					})
				),
		],
		[
			"REST update",
			async (f, allowedOrigins) => {
				const { id } = await createSource(f);
				return restError(
					await SELF.fetch(`http://localhost/api/projects/${f.projectId}/feedback-sources/${id}`, {
						method: "PATCH",
						headers: authHeaders(f.token, f.slug),
						body: JSON.stringify({ allowedOrigins }),
					})
				);
			},
		],
		[
			"MCP create",
			async (f, allowedOrigins) => {
				const res = await mcpCall(
					f.workspaceId,
					"create_feedback_source",
					{ projectId: f.projectId, name: "W", allowedOrigins },
					authHeaders(f.token, f.slug)
				);
				const error = toolError(res);
				if (error) expect(error.code).toBe("validation");
				return error && JSON.stringify(error);
			},
		],
		[
			"MCP update",
			async (f, allowedOrigins) => {
				const { id } = await createSource(f);
				const res = await mcpCall(
					f.workspaceId,
					"update_feedback_source",
					{ sourceId: id, allowedOrigins },
					authHeaders(f.token, f.slug)
				);
				const error = toolError(res);
				if (error) expect(error.code).toBe("validation");
				return error && JSON.stringify(error);
			},
		],
	];

	async function storedOrigins(projectId: string): Promise<string[] | null> {
		const row = await env.DB.prepare(
			"SELECT allowed_origins FROM feedback_sources WHERE project_id = ?"
		)
			.bind(projectId)
			.first<{ allowed_origins: string | null }>();
		return JSON.parse(row?.allowed_origins ?? "null");
	}

	it.each(saves)("%s stores the canonical origin", async (_name, save) => {
		const f = await seedProjectFixture({ role: "owner" });
		expect(await save(f, [...TYPED, "http://Localhost:3000/app"])).toBeUndefined();
		expect(await storedOrigins(f.projectId)).toEqual([
			"https://acme.test",
			"http://localhost:3000",
		]);
	});

	it.each(saves)("%s refuses entries that aren't http(s) URLs", async (_name, save) => {
		for (const entry of REFUSED) {
			const f = await seedProjectFixture({ role: "owner" });
			expect(await save(f, ["https://acme.test", entry])).toContain(
				"Enter each origin as a full http(s) URL"
			);
		}
	});

	it.each(TYPED)("a stored %s matches the browser's origin", async (entry) => {
		const f = await seedProjectFixture({ role: "owner" });
		const { id, token } = await createSource(f);
		await env.DB.prepare("UPDATE feedback_sources SET allowed_origins = ? WHERE id = ?")
			.bind(JSON.stringify(["acme.test", entry]), id)
			.run();
		const res = await submit(token, { body: "hi" }, "https://acme.test");
		expect(res.status).toBe(201);
		expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://acme.test");
		expect((await submit(token, { body: "hi" }, "https://evil.test")).status).toBe(403);
	});
});

describe("PROJ-1118: inbox data", () => {
	it("the summary counts new items per source", async () => {
		const f = await seedProjectFixture({ role: "owner" });
		const { token } = await createSource(f);
		const first = (await (await submit(token, { body: "one" })).json()) as { id: string };
		await submit(token, { body: "two" });
		await SELF.fetch(`http://localhost/api/projects/${f.projectId}/feedback/${first.id}`, {
			method: "PATCH",
			headers: authHeaders(f.token, f.slug),
			body: JSON.stringify({ status: "reviewed" }),
		});

		const res = await SELF.fetch(`http://localhost/api/projects/${f.projectId}/feedback/summary`, {
			headers: authHeaders(f.token, f.slug),
		});
		const [summary] = (await res.json()) as Array<{ totalCount: number; newCount: number }>;
		expect(summary.totalCount).toBe(2);
		expect(summary.newCount).toBe(1);
	});

	it("list_feedback carries the linked issue's ref once converted", async () => {
		const f = await seedProjectFixture({ role: "owner" });
		const { token } = await createSource(f);
		const { id } = (await (await submit(token, { body: "Export is broken" })).json()) as {
			id: string;
		};
		await SELF.fetch(
			`http://localhost/api/projects/${f.projectId}/feedback/${id}/convert-to-issue`,
			{ method: "POST", headers: authHeaders(f.token, f.slug) }
		);
		const issue = await env.DB.prepare(
			"SELECT i.number, p.key FROM issues i JOIN projects p ON p.id = i.project_id WHERE p.id = ?"
		)
			.bind(f.projectId)
			.first<{ number: number; key: string }>();

		const res = await SELF.fetch(`http://localhost/api/projects/${f.projectId}/feedback`, {
			headers: authHeaders(f.token, f.slug),
		});
		const [row] = (await res.json()) as Array<{ linkedIssueRef: string | null }>;
		expect(row.linkedIssueRef).toBe(`${issue!.key}-${issue!.number}`);
	});
});
