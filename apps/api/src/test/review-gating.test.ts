import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
	authHeaders,
	seedAgentLease,
	seedIssue,
	seedProjectFixture,
	seedTaskStatus,
} from "./helpers";

// PROJ-254 gate, hardened by PROJ-287/289/292/293: the in_review report requirement is
// bound to the issue's LIVE AGENT LEASE (an agent can't spoof it by omitting
// agentSessionId or self-declaring kind:"human"); the done-report requirement is scoped
// to agent-worked issues; review is keyed on any review-like status; the report is only
// stamped on a real transition. PROJ-375 removed the old block on an agent (live lease)
// transitioning to done — agents can close freely now; see the needsAudit tests below.
describe("Review gating (PROJ-254/287/289/292/293/375)", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	let userId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture({ role: "owner" }));
	});

	function patch(id: string, body: Record<string, unknown>) {
		return SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify(body),
		});
	}

	async function completionReportAtOf(id: string): Promise<number | null> {
		const row = await env.DB.prepare("SELECT completion_report_at FROM issues WHERE id = ?")
			.bind(id)
			.first<{ completion_report_at: number | null }>();
		return row?.completion_report_at ?? null;
	}

	async function needsAuditOf(id: string): Promise<boolean> {
		const row = await env.DB.prepare("SELECT needs_audit FROM issues WHERE id = ?")
			.bind(id)
			.first<{ needs_audit: number }>();
		return Boolean(row?.needs_audit);
	}

	async function commentBodies(id: string): Promise<string[]> {
		const res = await SELF.fetch(`http://localhost/api/issues/${id}/comments`, {
			headers: authHeaders(token, slug),
		});
		const comments = (await res.json()) as Array<{ body: string }>;
		return comments.map((c) => c.body);
	}

	const report = { summary: "Did the thing", verification: "pnpm test" };

	async function seedFlaggedAndCleanDoneIssues() {
		const flagged = await seedIssue(workspaceId, projectId, userId, { title: "Flagged" });
		const clean = await seedIssue(workspaceId, projectId, userId, { title: "Clean" });
		const { agentSessionId: flaggedAgent } = await seedAgentLease(workspaceId, flagged.id);
		const { agentSessionId: cleanAgent } = await seedAgentLease(workspaceId, clean.id);

		await patch(flagged.id, {
			status: "done",
			agentSessionId: flaggedAgent,
			completionReport: report,
		});
		await patch(clean.id, {
			status: "done",
			agentSessionId: cleanAgent,
			completionReport: {
				summary: "Did the thing",
				verification: "https://github.com/TAJD/projektor/pull/93",
			},
		});

		return { flagged, clean };
	}

	// --- Agent path (live agent lease present) ---

	it("rejects an agent (live lease) entering in_review without a completion report", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "No report" });
		await seedAgentLease(workspaceId, issue.id);

		const res = await patch(issue.id, { status: "in_review" });
		expect(res.status).toBe(400);
	});

	it("accepts an agent (live lease) entering in_review with a report, and posts it", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "With report" });
		await seedAgentLease(workspaceId, issue.id);

		const res = await patch(issue.id, { status: "in_review", completionReport: report });
		expect(res.status).toBe(200);
		expect(await completionReportAtOf(issue.id)).toEqual(expect.any(Number));
		expect((await commentBodies(issue.id)).some((b) => b.includes("Did the thing"))).toBe(true);
	});

	it("accepts a completion report with a non-URL prLink placeholder, dropping just that field", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Placeholder prLink" });
		await seedAgentLease(workspaceId, issue.id);

		const res = await patch(issue.id, {
			status: "in_review",
			completionReport: { ...report, prLink: "pending combined PR..." },
		});
		expect(res.status).toBe(200);
		const bodies = await commentBodies(issue.id);
		expect(bodies.some((b) => b.includes("Did the thing"))).toBe(true);
		expect(bodies.some((b) => b.includes("**PR:**"))).toBe(false);
	});

	it("still records a valid prLink URL as before", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Valid prLink" });
		await seedAgentLease(workspaceId, issue.id);

		const prLink = "https://github.com/TAJD/projektor/pull/99";
		const res = await patch(issue.id, {
			status: "in_review",
			completionReport: { ...report, prLink },
		});
		expect(res.status).toBe(200);
		expect((await commentBodies(issue.id)).some((b) => b.includes(prLink))).toBe(true);
	});

	it("drops a protocol-less prLink the same as any other invalid URL", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, {
			title: "Protocol-less prLink",
		});
		await seedAgentLease(workspaceId, issue.id);

		const res = await patch(issue.id, {
			status: "in_review",
			completionReport: { ...report, prLink: "github.com/TAJD/projektor/pull/99" },
		});
		expect(res.status).toBe(200);
		expect((await commentBodies(issue.id)).some((b) => b.includes("**PR:**"))).toBe(false);
	});

	// --- PROJ-375: agents close to done directly, no block ---

	it("lets an agent (live lease) transition an issue directly to done", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Agent closes" });
		const { agentSessionId } = await seedAgentLease(workspaceId, issue.id);

		const res = await patch(issue.id, { status: "done", agentSessionId, completionReport: report });
		expect(res.status).toBe(200);
	});

	it("flags an agent-initiated done closure with freeform verification as needsAudit", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Freeform close" });
		const { agentSessionId } = await seedAgentLease(workspaceId, issue.id);

		await patch(issue.id, { status: "done", agentSessionId, completionReport: report });
		expect(await needsAuditOf(issue.id)).toBe(true);
	});

	it("does not flag an agent-initiated done closure with an externally-checkable link", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Verifiable close" });
		const { agentSessionId } = await seedAgentLease(workspaceId, issue.id);

		await patch(issue.id, {
			status: "done",
			agentSessionId,
			completionReport: {
				summary: "Did the thing",
				verification: "https://github.com/TAJD/projektor/pull/93 — CI green",
			},
		});
		expect(await needsAuditOf(issue.id)).toBe(false);
	});

	// These calls authenticate with an API token, so the credential is an agent's
	// (authKind "agent") whether or not the caller passes agentSessionId.

	it("flags a token close of an agent-worked issue with freeform evidence and no agentSessionId", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "No session id" });
		await seedAgentLease(workspaceId, issue.id, { live: false });

		await patch(issue.id, { status: "done", completionReport: report });
		expect(await needsAuditOf(issue.id)).toBe(true);
	});

	it("flags a token close whose agentSessionId is not a live session", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Stale session close" });
		await seedAgentLease(workspaceId, issue.id, { live: false });

		await patch(issue.id, {
			status: "done",
			agentSessionId: crypto.randomUUID(), // never existed — can't resolve to a live session
			completionReport: report,
		});
		expect(await needsAuditOf(issue.id)).toBe(true);
	});

	it("flags a token close of a never-leased issue when it supplies freeform evidence", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Never leased" });

		await patch(issue.id, { status: "done", completionReport: report });
		expect(await needsAuditOf(issue.id)).toBe(true);
	});

	it("does not flag a token close with no agentSessionId when the evidence is checkable", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Checkable" });
		await seedAgentLease(workspaceId, issue.id, { live: false });

		await patch(issue.id, {
			status: "done",
			completionReport: { summary: "Did the thing", verification: "Merged in commit b6ca8a7f927" },
		});
		expect(await needsAuditOf(issue.id)).toBe(false);
	});

	it("does not flag a token close of a never-leased issue with no report (chores, duplicates)", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Chore" });

		expect((await patch(issue.id, { status: "done" })).status).toBe(200);
		expect(await needsAuditOf(issue.id)).toBe(false);
	});

	it("records the agent session on the completion-report comment, and only a real one", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Traceable" });
		const { agentSessionId } = await seedAgentLease(workspaceId, issue.id, { userId });
		await patch(issue.id, { status: "done", agentSessionId, completionReport: report });

		const other = await seedIssue(workspaceId, projectId, userId, { title: "Made-up session" });
		await patch(other.id, {
			status: "done",
			agentSessionId: crypto.randomUUID(),
			completionReport: report,
		});

		const sessionOf = async (id: string) => {
			const res = await SELF.fetch(`http://localhost/api/issues/${id}/comments`, {
				headers: authHeaders(token, slug),
			});
			return ((await res.json()) as Array<{ agent_session_id?: string }>).map(
				(c) => c.agent_session_id
			);
		};
		expect(await sessionOf(issue.id)).toEqual([agentSessionId]);
		expect(await sessionOf(other.id)).toEqual([undefined]);

		// The MCP surface shapes each comment; the session id must survive that shaping.
		const mcp = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "list_comments", arguments: { issueId: issue.id } },
			}),
		});
		const text = ((await mcp.json()) as { result: { content: Array<{ text: string }> } }).result
			.content[0].text;
		const items = (JSON.parse(text) as { items: Array<{ agentSessionId?: string }> }).items;
		expect(items.map((c) => c.agentSessionId)).toEqual([agentSessionId]);
	});

	it("flags needsAudit even once the agent's lease has been released before closing", async () => {
		// The exact scenario PROJ-375 was filed for: release_issue then update_issue done.
		const issue = await seedIssue(workspaceId, projectId, userId, {
			title: "Released then closed",
		});
		const { agentSessionId } = await seedAgentLease(workspaceId, issue.id);
		await SELF.fetch(`http://localhost/api/issues/${issue.id}/release`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ agentId: agentSessionId }),
		});

		const res = await patch(issue.id, { status: "done", agentSessionId, completionReport: report });
		expect(res.status).toBe(200);
		expect(await needsAuditOf(issue.id)).toBe(true);
	});

	// --- Human path scoped to agent-worked issues (PROJ-289) ---

	it("lets a human close a never-agent-leased issue with no report", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Plain human close" });

		const res = await patch(issue.id, { status: "done" });
		expect(res.status).toBe(200);
	});

	it("still requires a report to close an agent-worked issue (lease no longer live)", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Agent worked" });
		await seedAgentLease(workspaceId, issue.id, { live: false });

		expect((await patch(issue.id, { status: "done" })).status).toBe(400);
		expect((await patch(issue.id, { status: "done", completionReport: report })).status).toBe(200);
	});

	// --- Custom review status designated as a review step (PROJ-292, PROJ-749) ---

	it("gates a custom review-step status (category in_progress) the same as in_review", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Custom review" });
		await seedAgentLease(workspaceId, issue.id);
		const custom = await seedTaskStatus(workspaceId, {
			key: "code-review",
			name: "Code Review",
			category: "in_progress",
			isReviewStep: true,
		});

		expect((await patch(issue.id, { statusId: custom.id })).status).toBe(400);
		expect((await patch(issue.id, { statusId: custom.id, completionReport: report })).status).toBe(
			200
		);
	});

	// --- REST/MCP parity (PROJ-301/375) ---

	it("MCP parity: update_issue lets an agent close directly to done and flags weak evidence", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "MCP done" });
		const { agentSessionId } = await seedAgentLease(workspaceId, issue.id);

		const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: {
					name: "update_issue",
					arguments: { id: issue.id, status: "done", agentSessionId, completionReport: report },
				},
			}),
		});
		const body = (await res.json()) as { result?: unknown; error?: unknown };
		expect(body.error).toBeUndefined();
		expect(body.result).toBeDefined();
		expect(await needsAuditOf(issue.id)).toBe(true);
	});

	// --- Audit query filter (PROJ-375) ---

	it("list_issues({ needsAudit: true }) surfaces flagged closures only", async () => {
		const { flagged, clean } = await seedFlaggedAndCleanDoneIssues();

		const res = await SELF.fetch(
			`http://localhost/api/issues?projectId=${projectId}&needsAudit=true`,
			{ headers: authHeaders(token, slug) }
		);
		const { items } = (await res.json()) as { items: Array<{ id: string }> };
		const ids = items.map((i) => i.id);
		expect(ids).toContain(flagged.id);
		expect(ids).not.toContain(clean.id);
	});

	it("list_issues({ needsAudit: false }) surfaces unflagged closures only (PROJ-449)", async () => {
		const { flagged, clean } = await seedFlaggedAndCleanDoneIssues();

		// z.coerce.boolean() would coerce the string "false" to true, silently
		// inverting this filter. Guards against regressing to that.
		const res = await SELF.fetch(
			`http://localhost/api/issues?projectId=${projectId}&needsAudit=false`,
			{ headers: authHeaders(token, slug) }
		);
		const { items } = (await res.json()) as { items: Array<{ id: string }> };
		const ids = items.map((i) => i.id);
		expect(ids).toContain(clean.id);
		expect(ids).not.toContain(flagged.id);
	});

	// --- Report stamped only on a real transition (PROJ-293) ---

	it("rejects, and does not stamp/post, a completionReport on a title-only update", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Pre-stamp attempt" });

		const res = await patch(issue.id, { title: "Renamed", completionReport: report });
		expect(res.status).toBe(400);
		expect(await completionReportAtOf(issue.id)).toBeNull();
		expect((await commentBodies(issue.id)).some((b) => b.includes("Did the thing"))).toBe(false);
	});

	// --- Heartbeat refresh on a live agentSessionId (PROJ-929) ---

	async function heartbeatOf(id: string): Promise<number> {
		const row = await env.DB.prepare("SELECT last_heartbeat_at FROM agent_sessions WHERE id = ?")
			.bind(id)
			.first<{ last_heartbeat_at: number }>();
		return row!.last_heartbeat_at;
	}

	it("update_issue refreshes a live agentSessionId's heartbeat, but never revives a stale one", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Heartbeat live" });
		const { agentSessionId: live } = await seedAgentLease(workspaceId, issue.id);
		const backdated = Math.floor(Date.now() / 1000) - 10;
		await env.DB.prepare("UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?")
			.bind(backdated, live)
			.run();

		const res = await patch(issue.id, { title: "Renamed by agent", agentSessionId: live });
		expect(res.status).toBe(200);
		expect(await heartbeatOf(live)).toBeGreaterThan(backdated);

		const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Heartbeat dead" });
		const { agentSessionId: dead } = await seedAgentLease(workspaceId, issue2.id, { live: false });
		const deadBefore = await heartbeatOf(dead);

		const res2 = await patch(issue2.id, { title: "Renamed anyway", agentSessionId: dead });
		expect(res2.status).toBe(200);
		expect(await heartbeatOf(dead)).toBe(deadBefore);
	});
});
