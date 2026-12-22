import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
	authHeaders,
	type JsonRpcError,
	type JsonRpcResult,
	postAsHuman,
	seedComment,
	seedFixture,
	seedGroupGrant,
	seedIssue,
	seedMember,
	seedProject,
	seedProjectFixture,
	seedToken,
	seedUser,
	seedWorkspaceRoles,
	toolError,
} from "./helpers";

async function mcpCall<T>(
	workspaceId: string,
	method: string,
	params: unknown,
	headers: Record<string, string>
): Promise<JsonRpcResult<T> | JsonRpcError> {
	const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers,
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
	return res.json();
}

describe("Comments REST API", () => {
	let token: string;
	let slug: string;
	let userId: string;
	let issueId: string;

	beforeEach(async () => {
		const fixture = await seedProjectFixture();
		({ token, slug, userId } = fixture);

		const res = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId: fixture.projectId, title: "Issue with comments" }),
		});
		const body = (await res.json()) as { id: string };
		issueId = body.id;
	});

	it("GET /:issueId/comments returns empty list", async () => {
		const res = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(200);
		const data = (await res.json()) as unknown[];
		expect(Array.isArray(data)).toBe(true);
		expect(data).toHaveLength(0);
	});

	it("POST uses the path issue even when the body names another (PROJ-895)", async () => {
		const res = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ issueId: "PROJ-99999", body: "lands on the path issue" }),
		});
		expect(res.status).toBe(201);
		const list = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			headers: authHeaders(token, slug),
		});
		expect(((await list.json()) as unknown[]).length).toBe(1);
	});

	it("POST /:issueId/comments creates a comment", async () => {
		const res = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ body: "Hello world" }),
		});
		expect(res.status).toBe(201);
		const data = (await res.json()) as { id: string };
		expect(data.id).toBeTruthy();
	});

	// PROJ-328: author_kind is stamped from the authenticated principal type, not a
	// caller-supplied field. Tests authenticate over Bearer tokens (see authHeaders),
	// same as agents — see middleware/auth.ts / conventions.md for the human/agent split.
	it("stamps author_kind from the auth transport, not a caller-supplied field", async () => {
		const res = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ body: "Hello world", authorKind: "human" }),
		});
		expect(res.status).toBe(201);
		const data = (await res.json()) as { id: string };

		const row = await env.DB.prepare("SELECT author_kind FROM issue_comments WHERE id = ?")
			.bind(data.id)
			.first<{ author_kind: string | null }>();
		expect(row?.author_kind).toBe("agent");
	});

	it("GET after POST returns the comment", async () => {
		await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ body: "First comment" }),
		});

		const res = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			headers: authHeaders(token, slug),
		});
		const data = (await res.json()) as Array<{ body: string }>;
		expect(data).toHaveLength(1);
		expect(data[0].body).toBe("First comment");
	});

	it("POST rejects body that exceeds 10000 chars", async () => {
		const res = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ body: "x".repeat(10001) }),
		});
		expect(res.status).toBe(400);
	});

	it("POST rejects empty body", async () => {
		const res = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ body: "" }),
		});
		expect(res.status).toBe(400);
	});

	// PROJ-374: addComment was missing the viewer-role guard every other write path
	// enforces (comments.ts:76) — a workspace/project viewer could post comments.
	it("POST returns 403 for a project viewer", async () => {
		const roles = await seedWorkspaceRoles();
		const project = await seedProject(roles.workspace.id);
		await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, project.id, "viewer");

		const issueRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(roles.owner.token, roles.workspace.slug),
			body: JSON.stringify({ projectId: project.id, title: "Viewer-visible issue" }),
		});
		const { id: viewerIssueId } = (await issueRes.json()) as { id: string };

		const res = await SELF.fetch(`http://localhost/api/issues/${viewerIssueId}/comments`, {
			method: "POST",
			headers: authHeaders(roles.viewer.token, roles.workspace.slug),
			body: JSON.stringify({ body: "Viewers shouldn't be able to post this" }),
		});
		expect(res.status).toBe(403);
	});

	it("GET returns 404 for issue in another workspace", async () => {
		const other = await seedFixture();
		// issueId belongs to the first workspace; use other workspace's token+slug
		const res = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			headers: authHeaders(other.token, other.workspace.slug),
		});
		expect(res.status).toBe(404);
	});

	it("PATCH updates own comment", async () => {
		const comment = await seedComment(issueId, userId);

		const res = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments/${comment.id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ body: "Updated text" }),
		});
		expect(res.status).toBe(200);

		const listRes = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			headers: authHeaders(token, slug),
		});
		const data = (await listRes.json()) as Array<{ body: string }>;
		expect(data[0].body).toBe("Updated text");
	});

	it("PATCH returns 403 when editing another user's comment", async () => {
		const other = await seedFixture();
		// Seed a comment by a different user on the same issue (cross-user test within same ws)
		const comment = await seedComment(issueId, other.user.id);

		const res = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments/${comment.id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ body: "Hijacked" }),
		});
		expect(res.status).toBe(403);
	});

	it("DELETE removes own comment", async () => {
		const comment = await seedComment(issueId, userId);

		const res = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments/${comment.id}`, {
			method: "DELETE",
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(200);

		const listRes = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			headers: authHeaders(token, slug),
		});
		const data = (await listRes.json()) as unknown[];
		expect(data).toHaveLength(0);
	});
});

describe("Comments MCP cross-workspace security", () => {
	it("MCP add_comment rejects issueId belonging to another workspace", async () => {
		const wsA = await seedFixture({ slug: `ws-a-${crypto.randomUUID().slice(0, 6)}` });
		const wsB = await seedFixture({ slug: `ws-b-${crypto.randomUUID().slice(0, 6)}` });
		const projB = await seedProject(wsB.workspace.id, "VIC");
		await seedGroupGrant(wsB.workspace.id, wsB.user.id, projB.id);

		const issueRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(wsB.token, wsB.workspace.slug),
			body: JSON.stringify({ projectId: projB.id, title: "Secret issue" }),
		});
		const { id: victimIssueId } = (await issueRes.json()) as { id: string };

		const res = (await mcpCall<{ content: Array<{ text: string }> }>(
			wsA.workspace.id,
			"tools/call",
			{ name: "add_comment", arguments: { issueId: victimIssueId, body: "Injected comment" } },
			authHeaders(wsA.token, wsA.workspace.slug)
		)) as JsonRpcError;

		expect(res.error).toBeUndefined();
		expect(toolError(res)?.code).toBe("not_found");
	});

	it("MCP list_comments rejects issueId belonging to another workspace", async () => {
		const wsA = await seedFixture({ slug: `ws-c-${crypto.randomUUID().slice(0, 6)}` });
		const wsB = await seedFixture({ slug: `ws-d-${crypto.randomUUID().slice(0, 6)}` });
		const projB = await seedProject(wsB.workspace.id, "SEC");
		await seedGroupGrant(wsB.workspace.id, wsB.user.id, projB.id);

		const issueRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(wsB.token, wsB.workspace.slug),
			body: JSON.stringify({ projectId: projB.id, title: "Private issue" }),
		});
		const { id: victimIssueId } = (await issueRes.json()) as { id: string };

		// Add a comment so there's something to leak if scoping breaks
		await SELF.fetch(`http://localhost/api/issues/${victimIssueId}/comments`, {
			method: "POST",
			headers: authHeaders(wsB.token, wsB.workspace.slug),
			body: JSON.stringify({ body: "Secret comment content" }),
		});

		const res = (await mcpCall<{ content: Array<{ text: string }> }>(
			wsA.workspace.id,
			"tools/call",
			{ name: "list_comments", arguments: { issueId: victimIssueId } },
			authHeaders(wsA.token, wsA.workspace.slug)
		)) as JsonRpcError;

		expect(res.error).toBeUndefined();
		expect(toolError(res)?.code).toBe("not_found");
	});
});

describe("PROJ-1213: writing comments needs edit access to the project", () => {
	type Surface = "REST" | "MCP";
	type Op = "add" | "update" | "delete";

	async function setup(workspaceRole: string, grant: string) {
		const fixture = await seedFixture({ role: workspaceRole });
		const { id: workspaceId, slug } = fixture.workspace;
		const project = await seedProject(workspaceId);
		if (grant !== "none") {
			await seedGroupGrant(workspaceId, fixture.user.id, project.id, grant);
		}
		const issueId = (await seedIssue(workspaceId, project.id, fixture.user.id)).id;
		const own = await seedComment(issueId, fixture.user.id, "own");
		return { workspaceId, slug, token: fixture.token, issueId, commentId: own.id };
	}

	/** "ok" or "forbidden", whichever surface was used. */
	async function write(surface: Surface, op: Op, s: Awaited<ReturnType<typeof setup>>) {
		const { issueId, commentId, token, slug, workspaceId } = s;
		if (surface === "REST") {
			const base = `http://localhost/api/issues/${issueId}/comments`;
			const res = await SELF.fetch(op === "add" ? base : `${base}/${commentId}`, {
				method: { add: "POST", update: "PATCH", delete: "DELETE" }[op],
				headers: authHeaders(token, slug),
				body: op === "delete" ? undefined : JSON.stringify({ body: "changed" }),
			});
			if (res.status === 403) return "forbidden";
			return res.ok ? "ok" : String(res.status);
		}
		const args = {
			add: { issueId, body: "changed" },
			update: { issueId, commentId, body: "changed" },
			delete: { issueId, commentId },
		}[op];
		const res = await mcpCall(
			workspaceId,
			"tools/call",
			{ name: `${op}_comment`, arguments: args },
			authHeaders(token, slug)
		);
		return toolError(res)?.code ?? ("error" in res ? "protocol error" : "ok");
	}

	async function bodies(issueId: string) {
		const rows = await env.DB.prepare("SELECT body FROM issue_comments WHERE issue_id = ?")
			.bind(issueId)
			.all<{ body: string }>();
		return rows.results.map((r) => r.body);
	}

	const cases = (["REST", "MCP"] as const).flatMap((surface) =>
		(["add", "update", "delete"] as const).map((op) => [surface, op] as const)
	);

	it.each(cases)("%s %s is refused with a viewer grant", async (surface, op) => {
		const s = await setup("member", "viewer");
		expect(await write(surface, op, s)).toBe("forbidden");
		expect(await bodies(s.issueId)).toEqual(["own"]);
	});

	it.each(cases)("%s %s is allowed with a member grant", async (surface, op) => {
		const s = await setup("member", "member");
		expect(await write(surface, op, s)).toBe("ok");
	});

	// PROJ-1229: the project grant decides, not the workspace role.
	it.each(cases)(
		"%s %s is allowed for a workspace viewer with a member grant",
		async (surface, op) => {
			const s = await setup("viewer", "member");
			expect(await write(surface, op, s)).toBe("ok");
		}
	);

	it.each(cases)(
		"%s %s is refused for a workspace viewer with a viewer grant",
		async (surface, op) => {
			const s = await setup("viewer", "viewer");
			expect(await write(surface, op, s)).toBe("forbidden");
			expect(await bodies(s.issueId)).toEqual(["own"]);
		}
	);

	it.each(cases)("%s %s is refused for a workspace viewer with no grant", async (surface, op) => {
		const s = await setup("viewer", "none");
		expect(["404", "not_found"]).toContain(await write(surface, op, s));
		expect(await bodies(s.issueId)).toEqual(["own"]);
	});

	it.each(["owner", "admin"])("a workspace %s can delete anyone's comment", async (role) => {
		const s = await setup("member", "member");
		const other = await seedUser(`${role}-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(s.workspaceId, other.id, role);
		const token = await seedToken(s.workspaceId, other.id);
		expect(await write("REST", "delete", { ...s, token })).toBe("ok");
		expect(await bodies(s.issueId)).toEqual([]);
	});
});

// PROJ-438: the browser reaches an issue page by ref, so making it resolve the UUID
// before it can ask for comments put a whole round trip of dead time on the critical
// path. These reads now take either identifier.
describe("PROJ-438 — comments accept an issue ref", () => {
	it("GET /:ref/comments returns the same comments as GET /:uuid/comments", async () => {
		const fixture = await seedProjectFixture({ role: "owner" });
		const issue = await seedIssue(fixture.workspaceId, fixture.projectId, fixture.userId, {
			title: "Referenced issue",
		});
		await seedComment(issue.id, fixture.userId, "visible via both identifiers");

		const detail = await SELF.fetch(`http://localhost/api/issues/${issue.id}`, {
			headers: authHeaders(fixture.token, fixture.slug),
		});
		const { project_key: key, number } = (await detail.json()) as {
			project_key: string;
			number: number;
		};

		const byRef = await SELF.fetch(`http://localhost/api/issues/${key}-${number}/comments`, {
			headers: authHeaders(fixture.token, fixture.slug),
		});
		const byUuid = await SELF.fetch(`http://localhost/api/issues/${issue.id}/comments`, {
			headers: authHeaders(fixture.token, fixture.slug),
		});

		expect(byRef.status).toBe(200);
		expect(await byRef.json()).toEqual(await byUuid.json());
	});

	// The whole point of resolving inside the caller's workspace. A ref is guessable in a
	// way a UUID isn't — KEY-1 exists almost everywhere — so this is the case that would
	// turn refs into a cross-tenant read.
	//
	// Both workspaces get the *same* project key and the same issue number deliberately.
	// With distinct keys this would still pass with the resolver's workspace filter
	// deleted, because listComments re-filters on workspace and 404s anyway — the test
	// would be green while the thing it names was broken.
	it("resolves a colliding ref inside the caller's own workspace, not the other one", async () => {
		const mine = await seedFixture({ role: "owner" });
		const myProject = await seedProject(mine.workspace.id, "DUP");
		const myIssue = await seedIssue(mine.workspace.id, myProject.id, mine.user.id, {
			title: "Mine",
		});
		await seedComment(myIssue.id, mine.user.id, "mine");

		const theirs = await seedFixture({ role: "owner" });
		const theirProject = await seedProject(theirs.workspace.id, "DUP");
		const theirIssue = await seedIssue(theirs.workspace.id, theirProject.id, theirs.user.id, {
			title: "Not yours",
		});
		await seedComment(theirIssue.id, theirs.user.id, "secret");

		const res = await SELF.fetch("http://localhost/api/issues/DUP-1/comments", {
			headers: authHeaders(mine.token, mine.workspace.slug),
		});

		expect(res.status).toBe(200);
		const bodies = ((await res.json()) as Array<{ body: string }>).map((c) => c.body);
		expect(bodies).toEqual(["mine"]);
	});

	it("a ref that exists only in another workspace is 404", async () => {
		const mine = await seedProjectFixture({ role: "owner" });
		const theirs = await seedFixture({ role: "owner" });
		const theirProject = await seedProject(theirs.workspace.id, "OTHER");
		const theirIssue = await seedIssue(theirs.workspace.id, theirProject.id, theirs.user.id, {
			title: "Not yours",
		});
		await seedComment(theirIssue.id, theirs.user.id, "secret");

		const res = await SELF.fetch("http://localhost/api/issues/OTHER-1/comments", {
			headers: authHeaders(mine.token, mine.slug),
		});

		expect(res.status).toBe(404);
	});

	// The ref path must not become a way around PROJ-311 project grants.
	it("a ref for an issue in a project the caller has no grant on is 404", async () => {
		const fixture = await seedProjectFixture({ role: "member" });
		const ungranted = await seedProject(fixture.workspaceId, "NOGRANT");
		const issue = await seedIssue(fixture.workspaceId, ungranted.id, fixture.userId, {
			title: "Invisible",
		});
		await seedComment(issue.id, fixture.userId, "secret");

		const res = await SELF.fetch("http://localhost/api/issues/NOGRANT-1/comments", {
			headers: authHeaders(fixture.token, fixture.slug),
		});

		expect(res.status).toBe(404);
	});
});

describe("PROJ-1110: list_comments returns author_kind", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let issueId: string;

	beforeEach(async () => {
		const fixture = await seedFixture();
		({ token } = fixture);
		({ slug, id: workspaceId } = fixture.workspace);
		const project = await seedProject(workspaceId);
		await seedGroupGrant(workspaceId, fixture.user.id, project.id);
		issueId = (await seedIssue(workspaceId, project.id, fixture.user.id)).id;

		await seedComment(issueId, fixture.user.id, "legacy");
		const human = await postAsHuman(`/api/issues/${issueId}/comments`, fixture.user.email, slug, {
			body: "human reply",
		});
		expect(human.status).toBe(201);
		const agent = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ body: "agent note" }),
		});
		expect(agent.status).toBe(201);
	});

	const expected = [
		{ body: "legacy", author_kind: null },
		{ body: "human reply", author_kind: "human" },
		{ body: "agent note", author_kind: "agent" },
	];

	function pick(rows: Array<Record<string, unknown>>) {
		expect(rows.every((r) => "author_kind" in r)).toBe(true);
		return rows.map((r) => ({ body: r.body, author_kind: r.author_kind }));
	}

	it("REST GET returns author_kind on every row, null for a legacy row", async () => {
		const res = await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(200);
		expect(pick((await res.json()) as Array<Record<string, unknown>>)).toEqual(expected);
	});

	it.each([
		["slim", {}],
		["verbose", { verbose: true }],
		["latest", { latest: 3 }],
	])("MCP list_comments (%s) returns author_kind on every item", async (_label, extra) => {
		const res = (await mcpCall<{ content: Array<{ text: string }> }>(
			workspaceId,
			"tools/call",
			{ name: "list_comments", arguments: { issueId, ...extra } },
			authHeaders(token, slug)
		)) as JsonRpcResult<{ content: Array<{ text: string }> }>;
		const { items } = JSON.parse(res.result.content[0].text) as {
			items: Array<Record<string, unknown>>;
		};
		expect(pick(items)).toEqual(expected);
	});
});
