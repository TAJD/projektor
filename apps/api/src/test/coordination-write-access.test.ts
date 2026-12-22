// PROJ-1211: agent-coordination writes need edit access to the project, and a session, its
// lease and its claims can only be controlled by the user who registered it or by an admin.

import { env, SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	authHeaders,
	seedGroupGrant,
	seedIssue,
	seedMember,
	seedProject,
	seedToken,
	seedUser,
	seedWorkspaceRoles,
} from "./helpers";

type Args = Record<string, unknown>;
type Outcome = { status: "ok" | "forbidden" | "other"; value: Record<string, unknown> };

const PATH = "src/held.ts";

const REST: Record<string, (a: Args) => [string, Args]> = {
	post_message: (a) => ["/api/agent-messages", a],
	register_agent: (a) => ["/api/agents", a],
	start_work: (a) => ["/api/agents/start-work", a],
	finish_work: (a) => ["/api/agents/finish-work", a],
	heartbeat_agent: ({ id }) => [`/api/agents/${id}/heartbeat`, {}],
	end_agent: ({ id }) => [`/api/agents/${id}/end`, {}],
	claim_issue: ({ issueId, ...a }) => [`/api/issues/${issueId}/claim`, a],
	release_issue: ({ issueId, ...a }) => [`/api/issues/${issueId}/release`, a],
	claim_files: (a) => ["/api/file-claims", a],
	release_files: (a) => ["/api/file-claims/release", a],
};

describe.each(["REST", "MCP"] as const)("PROJ-1211: coordination writes over %s", (transport) => {
	const prevApiMax = env.RATE_LIMIT_API_MAX;
	beforeAll(() => {
		env.RATE_LIMIT_API_MAX = "1000";
	});
	afterAll(() => {
		env.RATE_LIMIT_API_MAX = prevApiMax;
	});

	let ws: Awaited<ReturnType<typeof seedWorkspaceRoles>>;
	let projectId: string;
	let issueId: string;
	let freeIssueId: string;
	let startIssueId: string;
	let other: string;
	let admin: string;
	let sessionId: string;

	async function call(token: string, op: string, args: Args): Promise<Outcome> {
		if (transport === "REST") {
			const [path, body] = REST[op](args);
			const res = await SELF.fetch(`http://localhost${path}`, {
				method: "POST",
				headers: authHeaders(token, ws.workspace.slug),
				body: JSON.stringify(body),
			});
			const value = (await res.json()) as Record<string, unknown>;
			const status = res.ok ? "ok" : res.status === 403 ? "forbidden" : "other";
			return { status, value };
		}
		const res = await SELF.fetch(`http://localhost/mcp/${ws.workspace.id}`, {
			method: "POST",
			headers: authHeaders(token, ws.workspace.slug),
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: op, arguments: args },
			}),
		});
		const body = (await res.json()) as {
			result: { isError?: boolean; content: Array<{ text: string }> };
		};
		const value = JSON.parse(body.result.content[0].text) as Record<string, unknown>;
		if (!body.result.isError) return { status: "ok", value };
		const code = (value.error as { code: string }).code;
		return { status: code === "forbidden" ? "forbidden" : "other", value };
	}

	const state = () =>
		env.DB.prepare(
			`SELECT
			   (SELECT COUNT(*) FROM agent_messages WHERE workspace_id = ?1) AS messages,
			   (SELECT COUNT(*) FROM agent_sessions WHERE workspace_id = ?1) AS sessions,
			   (SELECT COUNT(*) FROM agent_sessions WHERE workspace_id = ?1 AND status = 'active') AS active,
			   (SELECT COUNT(*) FROM issue_leases WHERE workspace_id = ?1 AND released_at IS NULL) AS leases,
			   (SELECT group_concat(issue_id || path) FROM issue_file_claims
			     WHERE workspace_id = ?1 AND released_at IS NULL) AS claims`
		)
			.bind(ws.workspace.id)
			.first();

	const writes = (): Array<[string, Args]> => [
		["post_message", { scope: `issue:${issueId}`, body: "hi" }],
		["post_message", { scope: "project", projectId, body: "hi" }],
		["post_message", { body: "hi" }],
		["register_agent", { name: "x", issueId }],
		["register_agent", { name: "x" }],
		["start_work", { name: "x", issue: startIssueId }],
		["claim_issue", { issueId: freeIssueId, agentId: sessionId }],
		["claim_files", { issueId, paths: ["src/new.ts"] }],
		["claim_files", { issueId: freeIssueId, paths: [PATH], force: true }],
		["heartbeat_agent", { id: sessionId }],
		["end_agent", { id: sessionId }],
		["finish_work", { sessionId, issue: issueId }],
		["release_issue", { issueId }],
		["release_files", { paths: [PATH] }],
		["release_files", { issueId }],
		["release_files", { agentId: sessionId }],
	];

	const control = (): Array<[string, Args]> => writes().slice(9);

	beforeEach(async () => {
		ws = await seedWorkspaceRoles();
		const project = await seedProject(ws.workspace.id, "CWA");
		projectId = project.id;
		const newUser = async (role: string) => {
			const user = await seedUser(`${role}-${crypto.randomUUID()}@example.com`);
			await seedMember(ws.workspace.id, user.id, role);
			return { user, token: await seedToken(ws.workspace.id, user.id) };
		};
		const second = await newUser("member");
		other = second.token;
		admin = (await newUser("admin")).token;
		await seedGroupGrant(ws.workspace.id, ws.member.user.id, projectId, "member");
		await seedGroupGrant(ws.workspace.id, second.user.id, projectId, "member");
		await seedGroupGrant(ws.workspace.id, ws.viewer.user.id, projectId, "viewer");
		issueId = (await seedIssue(ws.workspace.id, projectId, ws.owner.user.id)).id;
		freeIssueId = (await seedIssue(ws.workspace.id, projectId, ws.owner.user.id)).id;
		startIssueId = (await seedIssue(ws.workspace.id, projectId, ws.owner.user.id)).id;

		// The member's working session: holds the lease and a file claim on `issueId`.
		const started = await call(ws.member.token, "start_work", {
			name: "worker",
			issue: issueId,
			paths: [PATH],
		});
		expect(started.status, JSON.stringify(started.value)).toBe("ok");
		sessionId = started.value.sessionId as string;
	});

	it("a viewer is refused on every write and changes nothing", async () => {
		const before = await state();
		for (const [op, args] of writes()) {
			const { status } = await call(ws.viewer.token, op, args);
			expect(status, `${op} ${JSON.stringify(args)}`).toBe("forbidden");
		}
		expect(await state()).toEqual(before);
	});

	it("edit access is required even for a session the viewer registered themself", async () => {
		await env.DB.prepare("UPDATE agent_sessions SET user_id = ? WHERE id = ?")
			.bind(ws.viewer.user.id, sessionId)
			.run();
		for (const [op, args] of control()) {
			const { status } = await call(ws.viewer.token, op, args);
			expect(status, `${op} ${JSON.stringify(args)}`).toBe("forbidden");
		}
	});

	it("a member with edit access succeeds on every write", async () => {
		const ok = async (op: string, args: Args) => {
			const r = await call(ws.member.token, op, args);
			expect(r.status, `${op} ${JSON.stringify(args)} ${JSON.stringify(r.value)}`).toBe("ok");
		};
		for (const [op, args] of writes().slice(0, 10)) await ok(op, args);
		await ok("release_issue", { issueId });
		await ok("release_files", { paths: [PATH] });
		await ok("end_agent", { id: sessionId });
		await ok("finish_work", { sessionId, issue: issueId });
	});

	it("another member cannot heartbeat, end or release the session, lease or claims", async () => {
		const before = await state();
		for (const [op, args] of control()) {
			// By issueId alone, release_files only ever takes the caller's own claims.
			const ownOnly = op === "release_files" && "issueId" in args;
			const { status } = await call(other, op, args);
			expect(status, `${op} ${JSON.stringify(args)}`).toBe(ownOnly ? "ok" : "forbidden");
		}
		expect(await state()).toEqual(before);
	});

	it.each([
		["heartbeat_agent", () => ({ id: sessionId })],
		["release_issue", () => ({ issueId })],
		["release_files", () => ({ paths: [PATH] })],
		["end_agent", () => ({ id: sessionId })],
		["finish_work", () => ({ sessionId, issue: issueId })],
	] as const)("a workspace admin can %s another user's", async (op, args) => {
		expect((await call(admin, op, args())).status).toBe("ok");
	});

	it("the same user controls the session with another of their tokens", async () => {
		const second = await seedToken(ws.workspace.id, ws.member.user.id);
		for (const op of ["heartbeat_agent", "end_agent"]) {
			expect((await call(second, op, { id: sessionId })).status, op).toBe("ok");
		}
	});

	it("naming another user's session on a write does not heartbeat it", async () => {
		const stale = Math.floor(Date.now() / 1000) - 60;
		await env.DB.prepare("UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?")
			.bind(stale, sessionId)
			.run();
		await call(other, "post_message", { body: "hi", agentId: sessionId });
		await call(other, "claim_files", { issueId, paths: ["src/b.ts"], agentId: sessionId });
		const row = await env.DB.prepare(
			"SELECT last_heartbeat_at AS at FROM agent_sessions WHERE id = ?"
		)
			.bind(sessionId)
			.first<{ at: number }>();
		expect(row?.at).toBe(stale);
	});

	it("claim_files force takes over another user's claim and leaves a record", async () => {
		const forced = await call(other, "claim_files", {
			issueId: freeIssueId,
			paths: [PATH],
			force: true,
		});
		expect(forced.status).toBe("ok");
		const record = await env.DB.prepare(
			`SELECT
			   (SELECT release_reason FROM issue_file_claims
			     WHERE workspace_id = ?1 AND issue_id = ?2) AS reason,
			   (SELECT forced FROM claim_conflicts WHERE workspace_id = ?1) AS forced,
			   (SELECT COUNT(*) FROM agent_messages
			     WHERE workspace_id = ?1 AND scope = 'issue:' || ?2 AND body LIKE '%force-claimed%') AS notices`
		)
			.bind(ws.workspace.id, issueId)
			.first();
		expect(record).toEqual({ reason: "overridden", forced: 1, notices: 1 });
	});
});
