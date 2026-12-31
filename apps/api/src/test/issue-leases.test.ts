import { env, SELF } from "cloudflare:test";
import { drizzle, schema } from "@projektor/db";
import { beforeEach, describe, expect, it } from "vitest";
import { fetchAgentWipCap } from "../services/issue-leases";
import type { ServiceCtx } from "../services/types";
import {
	authHeaders,
	seedAgentLease,
	seedFixture,
	seedIssue,
	seedProject,
	seedProjectFixture,
	seedToken,
} from "./helpers";
import { resetRateLimits } from "./rate-limit-reset";

describe("Issue leases API (PROJ-184)", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	let userId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture());
	});

	async function registerAgent(name: string): Promise<string> {
		const res = await SELF.fetch("http://localhost/api/agents", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ name }),
		});
		const session = (await res.json()) as { id: string };
		return session.id;
	}

	function claim(issueId: string, agentId: string) {
		return SELF.fetch(`http://localhost/api/issues/${issueId}/claim`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ agentId }),
		});
	}

	function release(issueId: string, agentId?: string) {
		return SELF.fetch(`http://localhost/api/issues/${issueId}/release`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify(agentId ? { agentId } : {}),
		});
	}

	function backdateHeartbeat(agentId: string, secondsAgo = 200) {
		const stale = Math.floor(Date.now() / 1000) - secondsAgo;
		return env.DB.prepare("UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?")
			.bind(stale, agentId)
			.run();
	}

	it("claims an unleased issue", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Claim me" });
		const agent = await registerAgent("a1");

		const res = await claim(issue.id, agent);
		expect(res.status).toBe(201);
		const lease = (await res.json()) as { issueId: string; agentSessionId: string };
		expect(lease.issueId).toBe(issue.id);
		expect(lease.agentSessionId).toBe(agent);
	});

	it("claims with an empty body when the credential has one live session (PROJ-895)", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "No body" });
		const agent = await registerAgent("solo");
		const res = await SELF.fetch(`http://localhost/api/issues/${issue.id}/claim`, {
			method: "POST",
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(201);
		expect(((await res.json()) as { agentSessionId: string }).agentSessionId).toBe(agent);
	});

	it("rejects a second claim while the first holder is live", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Contended" });
		const a1 = await registerAgent("a1");
		const a2 = await registerAgent("a2");

		expect((await claim(issue.id, a1)).status).toBe(201);
		const res = await claim(issue.id, a2);
		expect(res.status).toBe(409); // ConflictError
	});

	it("reclaims a lease whose holder stopped heartbeating", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Stale holder" });
		const a1 = await registerAgent("a1");
		const a2 = await registerAgent("a2");

		expect((await claim(issue.id, a1)).status).toBe(201);
		// a1 goes dark — its session is now stale, so its lease is reclaimable.
		await backdateHeartbeat(a1);

		const res = await claim(issue.id, a2);
		expect(res.status).toBe(201);
		const lease = (await res.json()) as { agentSessionId: string };
		expect(lease.agentSessionId).toBe(a2);
	});

	it("revives a stale but active session when its own credential claims (PROJ-1010)", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Stale claimer" });
		const a1 = await registerAgent("a1");
		await backdateHeartbeat(a1);

		const res = await claim(issue.id, a1);
		expect(res.status).toBe(201);
		const row = await env.DB.prepare(
			"SELECT last_heartbeat_at AS hb FROM agent_sessions WHERE id = ?"
		)
			.bind(a1)
			.first<{ hb: number }>();
		expect(row?.hb).toBeGreaterThan(Math.floor(Date.now() / 1000) - 120);
	});

	it("tells a revived session it already holds its own stale lease", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Mine already" });
		const a1 = await registerAgent("a1");
		expect((await claim(issue.id, a1)).status).toBe(201);
		await backdateHeartbeat(a1);

		const res = await claim(issue.id, a1);
		expect(res.status).toBe(409);
		expect(JSON.stringify(await res.json())).toContain("already leased by this session");
	});

	it("claim_files revives a stale session that re-claims its own paths", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Files" });
		const a1 = await registerAgent("a1");
		const claimFiles = () =>
			SELF.fetch("http://localhost/api/file-claims", {
				method: "POST",
				headers: authHeaders(token, slug),
				body: JSON.stringify({ issueId: issue.id, agentId: a1, paths: ["src/a.ts"] }),
			});
		expect((await claimFiles()).status).toBe(201);
		await backdateHeartbeat(a1);

		expect((await claimFiles()).status).toBe(201);
		const row = await env.DB.prepare(
			"SELECT last_heartbeat_at AS hb FROM agent_sessions WHERE id = ?"
		)
			.bind(a1)
			.first<{ hb: number }>();
		expect(row?.hb).toBeGreaterThan(Math.floor(Date.now() / 1000) - 120);
	});

	it("refuses a stale session's claim from a different credential", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Foreign claimer" });
		const a1 = await registerAgent("a1");
		await backdateHeartbeat(a1);
		const other = await seedToken(workspaceId, userId);

		const res = await SELF.fetch(`http://localhost/api/issues/${issue.id}/claim`, {
			method: "POST",
			headers: authHeaders(other, slug),
			body: JSON.stringify({ agentId: a1 }),
		});
		expect(res.status).toBe(400);
	});

	it("refuses a claim from an ended session", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Ended claimer" });
		const a1 = await registerAgent("a1");
		const endRes = await SELF.fetch(`http://localhost/api/agents/${a1}/end`, {
			method: "POST",
			headers: authHeaders(token, slug),
		});
		expect(endRes.status).toBe(200);

		const res = await claim(issue.id, a1);
		expect(res.status).toBe(400);
		expect(JSON.stringify(await res.json())).toContain("start_work");
	});

	it("names the holder, issue ref and lease age on a conflict (PROJ-1010)", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Held" });
		const a1 = await registerAgent("holder-one");
		const a2 = await registerAgent("a2");
		expect((await claim(issue.id, a1)).status).toBe(201);

		const res = await claim(issue.id, a2);
		expect(res.status).toBe(409);
		const text = JSON.stringify(await res.json());
		expect(text).toContain('agent \\"holder-one\\"');
		expect(text).toMatch(/[A-Z]+-\d+ is leased/);
		expect(text).toContain("claimed 0 min ago");
	});

	it("release frees the issue for another agent", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Release me" });
		const a1 = await registerAgent("a1");
		const a2 = await registerAgent("a2");

		expect((await claim(issue.id, a1)).status).toBe(201);
		expect((await release(issue.id)).status).toBe(200);
		// Now claimable again.
		expect((await claim(issue.id, a2)).status).toBe(201);
	});

	it("ending an agent releases its leases", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "End releases" });
		const a1 = await registerAgent("a1");
		const a2 = await registerAgent("a2");

		expect((await claim(issue.id, a1)).status).toBe(201);
		const endRes = await SELF.fetch(`http://localhost/api/agents/${a1}/end`, {
			method: "POST",
			headers: authHeaders(token, slug),
		});
		expect(endRes.status).toBe(200);

		// a1's lease was released on end → a2 can claim.
		expect((await claim(issue.id, a2)).status).toBe(201);
	});

	it("GET /:id/leases lists the active lease with a live flag", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Listed" });
		const a1 = await registerAgent("a1");
		await claim(issue.id, a1);

		const res = await SELF.fetch(`http://localhost/api/issues/${issue.id}/leases`, {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { items: Array<{ agentSessionId: string; live: boolean }> };
		expect(body.items).toHaveLength(1);
		expect(body.items[0].agentSessionId).toBe(a1);
		expect(body.items[0].live).toBe(true);
	});

	it("workspace isolation: cannot claim an issue from another workspace", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Mine" });
		const other = await seedFixture();
		const otherAgentRes = await SELF.fetch("http://localhost/api/agents", {
			method: "POST",
			headers: authHeaders(other.token, other.workspace.slug),
			body: JSON.stringify({ name: "intruder" }),
		});
		const otherAgent = (await otherAgentRes.json()) as { id: string };

		const res = await SELF.fetch(`http://localhost/api/issues/${issue.id}/claim`, {
			method: "POST",
			headers: authHeaders(other.token, other.workspace.slug),
			body: JSON.stringify({ agentId: otherAgent.id }),
		});
		expect(res.status).toBe(404); // issue not found in the intruder's workspace
	});
});

describe("get_prioritized_issues excludeClaimed (PROJ-184)", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	let userId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture());
	});

	async function callPrioritized(args: Record<string, unknown>) {
		const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: { ...authHeaders(token, slug), "Content-Type": "application/json" },
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "get_prioritized_issues", arguments: { ...args, verbose: true } },
			}),
		});
		const json = (await res.json()) as {
			result?: { content: Array<{ text: string }> };
		};
		const text = json.result?.content?.[0]?.text ?? "{}";
		return JSON.parse(text) as { issues: Array<{ id: string }> };
	}

	it("excludes live-leased issues only when excludeClaimed is true", async () => {
		const a = await seedIssue(workspaceId, projectId, userId, { title: "A", priority: "high" });
		const b = await seedIssue(workspaceId, projectId, userId, { title: "B", priority: "high" });

		const agentRes = await SELF.fetch("http://localhost/api/agents", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ name: "worker" }),
		});
		const agent = (await agentRes.json()) as { id: string };
		await SELF.fetch(`http://localhost/api/issues/${a.id}/claim`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ agentId: agent.id }),
		});

		const withoutFlag = await callPrioritized({ limit: 50, includeNotReady: true });
		expect(withoutFlag.issues.map((i) => i.id).sort()).toEqual([a.id, b.id].sort());

		const withFlag = await callPrioritized({
			limit: 50,
			excludeClaimed: true,
			includeNotReady: true,
		});
		const ids = withFlag.issues.map((i) => i.id);
		expect(ids).toContain(b.id);
		expect(ids).not.toContain(a.id);
	});
});

describe("claim_issue agent WIP limit (PROJ-253)", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	let userId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture({ role: "owner" }));
	});

	async function registerAgent(name: string): Promise<string> {
		const res = await SELF.fetch("http://localhost/api/agents", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ name }),
		});
		const session = (await res.json()) as { id: string };
		return session.id;
	}

	function claim(issueId: string, agentId: string) {
		return SELF.fetch(`http://localhost/api/issues/${issueId}/claim`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ agentId }),
		});
	}

	// Under a WIP cap of 1: registers an agent, seeds two issues, and asserts the first
	// claim succeeds while the second is rejected as over-cap.
	async function expectWipCapBlocksSecondClaim() {
		const agent = await registerAgent("worker");
		const [first, second] = await Promise.all([
			seedIssue(workspaceId, projectId, userId, { title: "First" }),
			seedIssue(workspaceId, projectId, userId, { title: "Second" }),
		]);

		expect((await claim(first.id, agent)).status).toBe(201);
		const res = await claim(second.id, agent);
		expect(res.status).toBe(409);
	}

	it("blocks the 4th concurrent agent-held lease at the default cap of 3", async () => {
		const agent = await registerAgent("worker");
		const issues = await Promise.all(
			Array.from({ length: 4 }, (_, i) =>
				seedIssue(workspaceId, projectId, userId, { title: `Issue ${i}` })
			)
		);

		for (const issue of issues.slice(0, 3)) {
			expect((await claim(issue.id, agent)).status).toBe(201);
		}

		const res = await claim(issues[3].id, agent);
		expect(res.status).toBe(409);
		const body = (await res.json()) as { error?: string };
		expect(JSON.stringify(body)).toMatch(/WIP limit/i);
	});

	// PROJ-624: the Nth claim (at the cap) must succeed and the (N+1)th must be
	// rejected with an error that names the actual configured cap — read from
	// fetchAgentWipCap (exported), not retyped as a literal, so the assertion
	// stays honest if DEFAULT_AGENT_WIP_LIMIT ever changes.
	it("PROJ-624: claim at the cap succeeds; the (cap+1)th is rejected and the error names the cap", async () => {
		const orm = drizzle(env.DB, { schema });
		const cap = await fetchAgentWipCap(orm, { workspaceId } as ServiceCtx, projectId);

		const agent = await registerAgent("worker");
		const issues = await Promise.all(
			Array.from({ length: cap + 1 }, (_, i) =>
				seedIssue(workspaceId, projectId, userId, { title: `Cap ${i}` })
			)
		);

		for (const issue of issues.slice(0, cap)) {
			expect((await claim(issue.id, agent)).status).toBe(201);
		}

		const res = await claim(issues[cap].id, agent);
		expect(res.status).toBe(409);
		const body = (await res.json()) as { error?: string };
		// Anchored to the phrase, not a bare `toContain(String(cap))`: the message
		// also lists `cap` held issue UUIDs, and a single digit occurs in those by
		// chance often enough that the loose form passes even if the cap is dropped.
		expect(body.error).toMatch(new RegExp(`WIP limit reached \\(${cap}\\)`));
	});

	it("records a wip_cap_denials event when a claim is rejected over-cap (PROJ-342)", async () => {
		const agent = await registerAgent("worker");
		const issues = await Promise.all(
			Array.from({ length: 4 }, (_, i) =>
				seedIssue(workspaceId, projectId, userId, { title: `Denial ${i}` })
			)
		);

		for (const issue of issues.slice(0, 3)) {
			expect((await claim(issue.id, agent)).status).toBe(201);
		}

		expect((await claim(issues[3].id, agent)).status).toBe(409);

		const row = await env.DB.prepare(
			"SELECT project_id, issue_id, agent_session_id FROM wip_cap_denials WHERE workspace_id = ?"
		)
			.bind(workspaceId)
			.first<{ project_id: string; issue_id: string; agent_session_id: string }>();

		expect(row).not.toBeNull();
		expect(row?.project_id).toBe(projectId);
		expect(row?.issue_id).toBe(issues[3].id);
		expect(row?.agent_session_id).toBe(agent);
	});

	it("TOCTOU: N concurrent claims never push a project over the cap (PROJ-290)", async () => {
		const agent = await registerAgent("worker");
		const issues = await Promise.all(
			Array.from({ length: 8 }, (_, i) =>
				seedIssue(workspaceId, projectId, userId, { title: `C${i}` })
			)
		);

		// Fire all claims at once: the read-then-insert bug let several each see cap-1
		// and all proceed. The guarded INSERT must let at most `cap` (default 3) win.
		const results = await Promise.all(issues.map((iss) => claim(iss.id, agent)));
		const granted = results.filter((r) => r.status === 201).length;
		expect(granted).toBeLessThanOrEqual(3);

		const row = await env.DB.prepare(
			`SELECT COUNT(*) AS n FROM issue_leases il JOIN issues i ON i.id = il.issue_id
			 WHERE il.released_at IS NULL AND i.project_id = ?`
		)
			.bind(projectId)
			.first<{ n: number }>();
		expect(row!.n).toBeLessThanOrEqual(3);
	});

	it("respects a project's own agent_wip_limit override", async () => {
		const patchRes = await SELF.fetch(`http://localhost/api/projects/${projectId}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ agentWipLimit: 1 }),
		});
		expect(patchRes.status).toBe(200);

		await expectWipCapBlocksSecondClaim();
	});

	// --- REST/MCP parity (PROJ-301) ---

	it("MCP parity: update_project sets agent_wip_limit the same as REST PATCH", async () => {
		const mcpRes = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "update_project", arguments: { id: projectId, agentWipLimit: 1 } },
			}),
		});
		expect(mcpRes.status).toBe(200);

		await expectWipCapBlocksSecondClaim();
	});

	it("MCP parity: create_project sets agent_wip_limit the same as REST create", async () => {
		const mcpRes = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: {
					name: "create_project",
					arguments: { name: "MCP WIP Project", key: "MCPWIP", agentWipLimit: 1 },
				},
			}),
		});
		expect(mcpRes.status).toBe(200);
		const body = (await mcpRes.json()) as {
			result: { content: Array<{ text: string }> };
		};
		const created = JSON.parse(body.result.content[0].text) as { id: string };

		const agent = await registerAgent("worker2");
		const [first, second] = await Promise.all([
			seedIssue(workspaceId, created.id, userId, { title: "First" }),
			seedIssue(workspaceId, created.id, userId, { title: "Second" }),
		]);

		expect((await claim(first.id, agent)).status).toBe(201);
		const res = await claim(second.id, agent);
		expect(res.status).toBe(409);
	});

	// PROJ-928: moving an issue to done/cancelled releases its lease (release_reason
	// "issue_closed") so a closed issue doesn't keep blocking the fleet's WIP cap on a
	// lease no one is still working.
	describe("PROJ-928: issue close releases its lease", () => {
		function patchStatus(id: string, status: string, completionReport?: object) {
			return SELF.fetch(`http://localhost/api/issues/${id}`, {
				method: "PATCH",
				headers: authHeaders(token, slug),
				body: JSON.stringify(completionReport ? { status, completionReport } : { status }),
			});
		}
		// An issue an agent held a lease on requires a completion report to close as done.
		const REPORT = { summary: "Done", verification: "pnpm test" };

		it("marking a leased issue done releases its lease", async () => {
			const issue = await seedIssue(workspaceId, projectId, userId, { title: "Closes done" });
			const a1 = await registerAgent("a1");
			expect((await claim(issue.id, a1)).status).toBe(201);

			expect((await patchStatus(issue.id, "done", REPORT)).status).toBe(200);

			const leases = await env.DB.prepare(
				"SELECT release_reason FROM issue_leases WHERE issue_id = ? AND released_at IS NOT NULL"
			)
				.bind(issue.id)
				.first<{ release_reason: string }>();
			expect(leases?.release_reason).toBe("issue_closed");

			// Freed for another agent to pick up once it is reopened.
			await resetRateLimits();
			expect((await patchStatus(issue.id, "todo")).status).toBe(200);
			const a2 = await registerAgent("a2");
			expect((await claim(issue.id, a2)).status).toBe(201);
		});

		it("marking a leased issue cancelled releases its lease", async () => {
			const issue = await seedIssue(workspaceId, projectId, userId, { title: "Closes cancelled" });
			const a1 = await registerAgent("a1");
			expect((await claim(issue.id, a1)).status).toBe(201);

			expect((await patchStatus(issue.id, "cancelled")).status).toBe(200);

			await resetRateLimits();
			expect((await patchStatus(issue.id, "todo")).status).toBe(200);
			const a2 = await registerAgent("a2");
			expect((await claim(issue.id, a2)).status).toBe(201);
		});

		it("a non-status update of a done issue does not disturb a newer lease", async () => {
			const issue = await seedIssue(workspaceId, projectId, userId, { title: "Already done" });
			expect((await patchStatus(issue.id, "done")).status).toBe(200);

			// Claims refuse a closed issue (PROJ-1267), so this is one from before that rule.
			await seedAgentLease(workspaceId, issue.id, { live: true });

			const res = await SELF.fetch(`http://localhost/api/issues/${issue.id}`, {
				method: "PATCH",
				headers: authHeaders(token, slug),
				body: JSON.stringify({ title: "Renamed" }),
			});
			expect(res.status).toBe(200);

			const leases = await env.DB.prepare(
				"SELECT COUNT(*) AS n FROM issue_leases WHERE issue_id = ? AND released_at IS NULL"
			)
				.bind(issue.id)
				.first<{ n: number }>();
			expect(leases?.n).toBe(1);
		});
	});
});

// PROJ-932: list_issue_leases defaults to live entries only (unreleased AND the holding
// session is within the heartbeat TTL); includeStale restores the old unfiltered
// behaviour; projectId scopes to one project (key or uuid); and every item carries
// issueRef. Visibility (PROJ-316) is covered by coordination-access.test.ts, which
// exercises this same query.
describe("PROJ-932: list_issue_leases live-only default", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	const projectKey = "PROJ"; // seedProject's default key
	let userId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture({
			role: "owner",
		}));
	});

	async function registerAgent(name: string): Promise<string> {
		const res = await SELF.fetch("http://localhost/api/agents", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ name }),
		});
		const session = (await res.json()) as { id: string };
		return session.id;
	}

	function claim(issueId: string, agentId: string) {
		return SELF.fetch(`http://localhost/api/issues/${issueId}/claim`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ agentId }),
		});
	}

	function backdateHeartbeat(agentId: string, secondsAgo = 200) {
		const stale = Math.floor(Date.now() / 1000) - secondsAgo;
		return env.DB.prepare("UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?")
			.bind(stale, agentId)
			.run();
	}

	async function mcpLeases(args: Record<string, unknown>) {
		const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "list_issue_leases", arguments: args },
			}),
		});
		const json = (await res.json()) as { result?: { content: Array<{ text: string }> } };
		const text = json.result?.content?.[0]?.text ?? "{}";
		return JSON.parse(text) as {
			items: Array<{ id: string; issueId: string; issueRef: string; live: boolean }>;
		};
	}

	it("excludes a lease whose session has gone stale by default; includeStale:true includes it", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Stale by default" });
		const agent = await registerAgent("stale-holder");
		expect((await claim(issue.id, agent)).status).toBe(201);
		await backdateHeartbeat(agent);

		const withoutFlag = await mcpLeases({ issueId: issue.id });
		expect(withoutFlag.items).toHaveLength(0);

		const withFlag = await mcpLeases({ issueId: issue.id, includeStale: true });
		expect(withFlag.items).toHaveLength(1);
		expect(withFlag.items[0].live).toBe(false);
	});

	it("excludes a released lease regardless of includeStale", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Released" });
		const agent = await registerAgent("releaser");
		expect((await claim(issue.id, agent)).status).toBe(201);
		expect(
			(
				await SELF.fetch(`http://localhost/api/issues/${issue.id}/release`, {
					method: "POST",
					headers: authHeaders(token, slug),
					body: JSON.stringify({}),
				})
			).status
		).toBe(200);

		expect((await mcpLeases({ issueId: issue.id })).items).toHaveLength(0);
		expect((await mcpLeases({ issueId: issue.id, includeStale: true })).items).toHaveLength(0);
	});

	it("every item carries the issue's issueRef", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Ref check" });
		const agent = await registerAgent("ref-holder");
		expect((await claim(issue.id, agent)).status).toBe(201);

		const { items } = await mcpLeases({ issueId: issue.id });
		expect(items).toHaveLength(1);
		expect(items[0].issueRef).toBe(`${projectKey}-${issue.number}`);
	});

	// projectId must exclude a lease in a SECOND project in the SAME workspace, not just a
	// lease that happens to live in another workspace (which the plain visibility filter
	// would already have excluded, passing even with the filter absent). Leases are seeded
	// directly (bypassing the register/claim API calls) to stay well under the test
	// environment's per-token rate limit (RATE_LIMIT_API_MAX=5).
	it("projectId filters to the granted project's lease, excluding a second same-workspace project's (by key and uuid)", async () => {
		const otherProject = await seedProject(workspaceId, "OTHR");

		const issueA = await seedIssue(workspaceId, projectId, userId, { title: "In project" });
		await seedAgentLease(workspaceId, issueA.id, { name: "a" });

		const issueB = await seedIssue(workspaceId, otherProject.id, userId, { title: "In other" });
		await seedAgentLease(workspaceId, issueB.id, { name: "b" });

		const byKey = await mcpLeases({ projectId: projectKey, verbose: true });
		expect(byKey.items.map((i) => i.issueId)).toEqual([issueA.id]);

		const byUuid = await mcpLeases({ projectId, verbose: true });
		expect(byUuid.items.map((i) => i.issueId)).toEqual([issueA.id]);
	});

	it("REST parity: GET /api/issues/:id/leases accepts includeStale", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "REST parity" });
		const agent = await registerAgent("rest-holder");
		expect((await claim(issue.id, agent)).status).toBe(201);
		await backdateHeartbeat(agent);

		const defaultRes = await SELF.fetch(`http://localhost/api/issues/${issue.id}/leases`, {
			headers: authHeaders(token, slug),
		});
		const defaultBody = (await defaultRes.json()) as { items: unknown[] };
		expect(defaultBody.items).toHaveLength(0);

		const staleRes = await SELF.fetch(
			`http://localhost/api/issues/${issue.id}/leases?includeStale=true`,
			{ headers: authHeaders(token, slug) }
		);
		const staleBody = (await staleRes.json()) as { items: unknown[] };
		expect(staleBody.items).toHaveLength(1);
	});

	// PROJ-932: GET /api/issue-leases is the workspace-wide REST twin of MCP's
	// list_issue_leases (matching /api/file-claims and /api/agents), distinct from the
	// single-issue GET /api/issues/:id/leases tested above. The lease is seeded directly
	// (bypassing register/claim API calls) so the five GET calls below stay within the
	// test environment's per-token rate limit (RATE_LIMIT_API_MAX=5).
	it("REST parity: GET /api/issue-leases accepts issueId, agentId, projectId and includeStale", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Workspace-wide REST" });
		const { agentSessionId: agent } = await seedAgentLease(workspaceId, issue.id, {
			name: "workspace-rest-holder",
		});

		const byIssue = await SELF.fetch(`http://localhost/api/issue-leases?issueId=${issue.id}`, {
			headers: authHeaders(token, slug),
		});
		expect(byIssue.status).toBe(200);
		const byIssueBody = (await byIssue.json()) as {
			items: Array<{ id: string; issueId: string; agentSessionId: string; issueRef: string }>;
		};
		expect(byIssueBody.items).toHaveLength(1);
		expect(byIssueBody.items[0].issueId).toBe(issue.id);
		expect(byIssueBody.items[0].issueRef).toBe(`${projectKey}-${issue.number}`);

		const byAgent = await SELF.fetch(`http://localhost/api/issue-leases?agentId=${agent}`, {
			headers: authHeaders(token, slug),
		});
		const byAgentBody = (await byAgent.json()) as { items: Array<{ agentSessionId: string }> };
		expect(byAgentBody.items.some((i) => i.agentSessionId === agent)).toBe(true);

		const byProjectKey = await SELF.fetch(
			`http://localhost/api/issue-leases?projectId=${projectKey}`,
			{ headers: authHeaders(token, slug) }
		);
		const byProjectKeyBody = (await byProjectKey.json()) as { items: Array<{ issueId: string }> };
		expect(byProjectKeyBody.items.some((i) => i.issueId === issue.id)).toBe(true);

		await backdateHeartbeat(agent);
		const defaultRes = await SELF.fetch("http://localhost/api/issue-leases", {
			headers: authHeaders(token, slug),
		});
		const defaultBody = (await defaultRes.json()) as { items: Array<{ issueId: string }> };
		expect(defaultBody.items.some((i) => i.issueId === issue.id)).toBe(false);

		const staleRes = await SELF.fetch("http://localhost/api/issue-leases?includeStale=true", {
			headers: authHeaders(token, slug),
		});
		const staleBody = (await staleRes.json()) as {
			items: Array<{ issueId: string; live: boolean }>;
		};
		const staleItem = staleBody.items.find((i) => i.issueId === issue.id);
		expect(staleItem).toBeDefined();
		expect(staleItem?.live).toBe(false);
	});
});

// PROJ-932: a member without a group grant on a project must get an empty result for
// that project's key or uuid — not just fewer results, none at all — proving the
// projectId filter composes with (rather than bypasses) PROJ-316 visibility.
describe("PROJ-932: list_issue_leases projectId + visibility for a non-admin member", () => {
	it("a hidden project's key or uuid returns no leases", async () => {
		const { token, slug, workspaceId, userId } = await seedProjectFixture({
			role: "member",
		});
		const hidden = await seedProject(workspaceId, "HIDN");
		// No seedGroupGrant for `userId` on `hidden` — it stays invisible to them.
		const hiddenIssue = await seedIssue(workspaceId, hidden.id, userId, { title: "Hidden" });

		const agentRes = await SELF.fetch("http://localhost/api/agents", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ name: "hidden-holder" }),
		});
		const agent = (await agentRes.json()) as { id: string };
		// Claiming from an owner-equivalent path isn't needed — seed the lease directly so
		// this test isn't gated on claim_issue's own access rules.
		const now = Math.floor(Date.now() / 1000);
		await env.DB.prepare(
			`INSERT INTO issue_leases (id, workspace_id, issue_id, agent_session_id, claimed_at, released_at, release_reason)
			 VALUES (?, ?, ?, ?, ?, NULL, NULL)`
		)
			.bind(crypto.randomUUID(), workspaceId, hiddenIssue.id, agent.id, now)
			.run();

		async function mcpLeases(args: Record<string, unknown>) {
			const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
				method: "POST",
				headers: authHeaders(token, slug),
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: "list_issue_leases", arguments: args },
				}),
			});
			const json = (await res.json()) as { result?: { content: Array<{ text: string }> } };
			const text = json.result?.content?.[0]?.text ?? "{}";
			return JSON.parse(text) as { items: unknown[] };
		}

		expect((await mcpLeases({ projectId: "HIDN" })).items).toHaveLength(0);
		expect((await mcpLeases({ projectId: hidden.id })).items).toHaveLength(0);
	});
});
