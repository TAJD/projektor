import { env, SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	authHeaders,
	seedFixture,
	seedIssue,
	seedIssueFixture,
	seedProject,
	seedToken,
	toolError,
} from "./helpers";

describe("File Claims API", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	let userId: string;
	let issueId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId, issueId } = await seedIssueFixture());
	});

	async function claimFiles(body: Record<string, unknown>, t = token, s = slug) {
		return SELF.fetch("http://localhost/api/file-claims", {
			method: "POST",
			headers: authHeaders(t, s),
			body: JSON.stringify(body),
		});
	}

	async function releaseFiles(body: Record<string, unknown>, t = token, s = slug) {
		return SELF.fetch("http://localhost/api/file-claims/release", {
			method: "POST",
			headers: authHeaders(t, s),
			body: JSON.stringify(body),
		});
	}

	async function listFileClaims(params: Record<string, string> = {}, t = token, s = slug) {
		const qs = new URLSearchParams(params).toString();
		return SELF.fetch(`http://localhost/api/file-claims${qs ? `?${qs}` : ""}`, {
			headers: authHeaders(t, s),
		});
	}

	// X-Workspace-Slug is required by workspaceMiddleware (reads slug, not path param)
	async function mcpCall(
		method: string,
		args: Record<string, unknown>,
		t = token,
		s = slug,
		wsId = workspaceId
	) {
		return SELF.fetch(`http://localhost/mcp/${wsId}`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${t}`,
				"X-Workspace-Slug": s,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: method, arguments: args },
			}),
		});
	}

	// B1: claim_files creates active claims; list_file_claims({issueId}) returns them
	// REST: 3 requests (claim, list, MCP list) — within RATE_LIMIT_API_MAX=5
	it("B1: POST /api/file-claims creates active claims; GET list by issueId returns them", async () => {
		const paths = ["src/foo.ts", "src/bar.ts"];
		const res = await claimFiles({ issueId, paths });
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			created: Array<{ id: string; path: string; releasedAt: null }>;
			overridden: unknown[];
		};
		expect(body.created).toHaveLength(2);
		expect(body.overridden).toHaveLength(0);
		expect(body.created.every((c) => c.releasedAt === null)).toBe(true);
		const returnedPaths = body.created.map((c) => c.path);
		expect(returnedPaths).toContain("src/foo.ts");
		expect(returnedPaths).toContain("src/bar.ts");

		const listRes = await listFileClaims({ issueId });
		expect(listRes.status).toBe(200);
		const listBody = (await listRes.json()) as { items: Array<{ path: string }> };
		expect(listBody.items.some((i) => i.path === "src/foo.ts")).toBe(true);
		expect(listBody.items.some((i) => i.path === "src/bar.ts")).toBe(true);

		// Verify via MCP — workspaceMiddleware requires X-Workspace-Slug
		const mcpRes = await mcpCall("list_file_claims", { issueId });
		expect(mcpRes.status).toBe(200);
		const mcpBody = (await mcpRes.json()) as { result: { content: Array<{ text: string }> } };
		const mcpData = JSON.parse(mcpBody.result.content[0].text) as {
			items: Array<{ path: string }>;
		};
		expect(mcpData.items.some((i) => i.path === "src/foo.ts")).toBe(true);
	});

	// B2: conflict on held path (force false) -> 409; batch does NOT partially claim
	// 4 requests (claim, conflict-claim, list other, MCP conflict) — within limit
	it("B2: second claim on held path (force=false) returns 409 naming holder; batch stays atomic", async () => {
		// Claim one path in issue A
		await claimFiles({ issueId, paths: ["src/held.ts"] });

		// Second issue
		const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Issue 2" });

		// Try to claim [held, new] — should fail entirely
		const res = await claimFiles({ issueId: issue2.id, paths: ["src/held.ts", "src/other.ts"] });
		expect(res.status).toBe(409);
		const body = (await res.json()) as { error: string };
		expect(body.error).toContain(issueId);

		// Assert "src/other.ts" was NOT claimed (batch all-or-nothing)
		const listRes = await listFileClaims({ path: "src/other.ts" });
		const listBody = (await listRes.json()) as { items: Array<{ path: string }> };
		expect(listBody.items).toHaveLength(0);

		// Verify via MCP — should also return a conflict tool error with holder info
		const mcpRes = await mcpCall("claim_files", { issueId: issue2.id, paths: ["src/held.ts"] });
		expect(mcpRes.status).toBe(200);
		const mcpBody = (await mcpRes.json()) as { error?: unknown };
		expect(mcpBody.error).toBeUndefined();
		expect(toolError(mcpBody)?.code).toBe("conflict");
		expect(toolError(mcpBody)?.message).toContain(issueId);
	});

	// B3: force:true steals — prior released, new active, overridden list non-empty
	// 3 requests (claim, force-claim, list) — within limit
	it("B3: force:true releases prior claim and creates new; overridden list contains prior claim", async () => {
		// Claim path in issue A
		await claimFiles({ issueId, paths: ["src/steal.ts"] });

		// Second issue steals it
		const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Issue 2" });
		const forceRes = await claimFiles({ issueId: issue2.id, paths: ["src/steal.ts"], force: true });
		expect(forceRes.status).toBe(201);
		const forceBody = (await forceRes.json()) as {
			created: Array<{ issueId: string; path: string; releasedAt: null }>;
			overridden: Array<{ issueId: string; path: string; releasedAt: number }>;
		};
		expect(forceBody.created).toHaveLength(1);
		expect(forceBody.created[0].issueId).toBe(issue2.id);
		expect(forceBody.created[0].releasedAt).toBeNull();
		expect(forceBody.overridden).toHaveLength(1);
		expect(forceBody.overridden[0].issueId).toBe(issueId);
		expect(forceBody.overridden[0].releasedAt).toBeGreaterThan(0);

		// Verify new holder via list
		const listRes = await listFileClaims({ path: "src/steal.ts" });
		const listBody = (await listRes.json()) as { items: Array<{ issueId: string }> };
		expect(listBody.items).toHaveLength(1);
		expect(listBody.items[0].issueId).toBe(issue2.id);
	});

	// B4a: release_files sets released_at; path becomes re-claimable
	// 3 requests (claim, release, re-claim) — within limit
	it("B4a: release_files sets released_at and path becomes re-claimable", async () => {
		await claimFiles({ issueId, paths: ["src/release-me.ts"] });

		const releaseRes = await releaseFiles({ paths: ["src/release-me.ts"], issueId });
		expect(releaseRes.status).toBe(200);
		const releaseBody = (await releaseRes.json()) as {
			released: Array<{ releasedAt: number }>;
			count: number;
		};
		expect(releaseBody.count).toBe(1);
		expect(releaseBody.released[0].releasedAt).toBeGreaterThan(0);

		// Should now be re-claimable
		const reclaimRes = await claimFiles({ issueId, paths: ["src/release-me.ts"] });
		expect(reclaimRes.status).toBe(201);
	});

	// B4b: ending an agent session auto-releases that agent's claims; path becomes re-claimable
	// 5 requests (register-agent, claim, end-agent, list, re-claim) — at limit of 5
	it("B4b: endAgent auto-releases agent file claims; path becomes re-claimable", async () => {
		// Register an agent session
		const agentRes = await SELF.fetch("http://localhost/api/agents", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ name: "test-agent-fc" }),
		});
		expect(agentRes.status).toBe(201);
		const agent = (await agentRes.json()) as { id: string };

		// Claim a file as that agent
		const agentClaimRes = await claimFiles({
			issueId,
			agentId: agent.id,
			paths: ["src/agent-file.ts"],
		});
		expect(agentClaimRes.status).toBe(201);

		// End the agent session — should auto-release claims
		const endRes = await SELF.fetch(`http://localhost/api/agents/${agent.id}/end`, {
			method: "POST",
			headers: authHeaders(token, slug),
		});
		expect(endRes.status).toBe(200);

		// Claim should now be gone
		const listRes = await listFileClaims({ path: "src/agent-file.ts" });
		const listBody = (await listRes.json()) as { items: Array<unknown> };
		expect(listBody.items).toHaveLength(0);

		// Path is re-claimable
		const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "After agent end" });
		const reclaimRes = await claimFiles({ issueId: issue2.id, paths: ["src/agent-file.ts"] });
		expect(reclaimRes.status).toBe(201);
	});

	// B5: list_file_claims({path}) returns holder across issues; tenant isolation
	// 3 requests (claim, list by path, list from other workspace) — within limit
	it("B5: list_file_claims({path}) returns holder; claims in workspace X not visible from workspace Y", async () => {
		await claimFiles({ issueId, paths: ["src/shared.ts"] });

		// List by path — should identify the holder
		const listRes = await listFileClaims({ path: "src/shared.ts" });
		const listBody = (await listRes.json()) as { items: Array<{ issueId: string; path: string }> };
		expect(listBody.items).toHaveLength(1);
		expect(listBody.items[0].issueId).toBe(issueId);
		expect(listBody.items[0].path).toBe("src/shared.ts");

		// Tenant isolation: workspace Y should not see workspace X's claims
		const other = await seedFixture();
		const otherListRes = await listFileClaims({}, other.token, other.workspace.slug);
		expect(otherListRes.status).toBe(200);
		const otherBody = (await otherListRes.json()) as { items: Array<{ issueId: string }> };
		expect(otherBody.items.some((i) => i.issueId === issueId)).toBe(false);
	});

	// PROJ-337: rejecting a conflicting claim inserts a claim_conflicts row (forced=0)
	// 1 request (claim) + setup claim already counted below — within limit
	it("PROJ-337: rejecting a conflicting claim inserts a claim_conflicts row with forced=0", async () => {
		await claimFiles({ issueId, paths: ["src/conflict-log.ts"] });

		const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Rejected issue" });
		const res = await claimFiles({ issueId: issue2.id, paths: ["src/conflict-log.ts"] });
		expect(res.status).toBe(409);

		const rows = await env.DB.prepare(
			"SELECT * FROM claim_conflicts WHERE workspace_id = ? AND path = ?"
		)
			.bind(workspaceId, "src/conflict-log.ts")
			.all();
		expect(rows.results).toHaveLength(1);
		const row = rows.results[0] as Record<string, unknown>;
		expect(row.forced).toBe(0);
		expect(row.rejected_issue_id).toBe(issue2.id);
		expect(row.holding_issue_id).toBe(issueId);
	});

	// PROJ-337: rejecting a call where multiple paths are held records one row per contended path
	it("PROJ-337: rejecting a multi-path claim records one row per contended path", async () => {
		await claimFiles({ issueId, paths: ["src/multi-a.ts", "src/multi-b.ts"] });

		const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Multi rejected" });
		const res = await claimFiles({
			issueId: issue2.id,
			paths: ["src/multi-a.ts", "src/multi-b.ts"],
		});
		expect(res.status).toBe(409);

		const rows = await env.DB.prepare(
			"SELECT path FROM claim_conflicts WHERE workspace_id = ? AND rejected_issue_id = ? AND forced = 0"
		)
			.bind(workspaceId, issue2.id)
			.all();
		expect(rows.results).toHaveLength(2);
		const paths = rows.results.map((r) => (r as Record<string, unknown>).path).sort();
		expect(paths).toEqual(["src/multi-a.ts", "src/multi-b.ts"]);
	});

	// PROJ-337: force:true override inserts a claim_conflicts row (forced=1)
	it("PROJ-337: force:true override inserts a claim_conflicts row with forced=1", async () => {
		await claimFiles({ issueId, paths: ["src/force-log.ts"] });

		const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Forcing issue" });
		const res = await claimFiles({
			issueId: issue2.id,
			paths: ["src/force-log.ts"],
			force: true,
		});
		expect(res.status).toBe(201);

		const rows = await env.DB.prepare(
			"SELECT * FROM claim_conflicts WHERE workspace_id = ? AND path = ?"
		)
			.bind(workspaceId, "src/force-log.ts")
			.all();
		expect(rows.results).toHaveLength(1);
		const row = rows.results[0] as Record<string, unknown>;
		expect(row.forced).toBe(1);
		expect(row.rejected_issue_id).toBe(issue2.id);
		expect(row.holding_issue_id).toBe(issueId);
	});

	// PROJ-337: a non-conflicting claim inserts no claim_conflicts rows
	it("PROJ-337: a non-conflicting claim inserts no claim_conflicts rows", async () => {
		const res = await claimFiles({ issueId, paths: ["src/no-conflict.ts"] });
		expect(res.status).toBe(201);

		const rows = await env.DB.prepare(
			"SELECT * FROM claim_conflicts WHERE workspace_id = ? AND path = ?"
		)
			.bind(workspaceId, "src/no-conflict.ts")
			.all();
		expect(rows.results).toHaveLength(0);
	});

	async function listMessagesForScope(scope: string) {
		const res = await SELF.fetch(
			`http://localhost/api/agent-messages?scope=${encodeURIComponent(scope)}`,
			{ headers: authHeaders(token, slug) }
		);
		expect(res.status).toBe(200);
		return (await res.json()) as { items: Array<{ body: string }> };
	}

	// PROJ-624: rejection (force=false) must not post any agent message — this was
	// previously mis-stated in the project's own docs as a message-posting path.
	it("PROJ-624: a rejected claim (force=false) posts no agent message to any scope", async () => {
		await claimFiles({ issueId, paths: ["src/no-message-on-reject.ts"] });

		const issue2 = await seedIssue(workspaceId, projectId, userId, {
			title: "Rejected, no message",
		});
		const res = await claimFiles({ issueId: issue2.id, paths: ["src/no-message-on-reject.ts"] });
		expect(res.status).toBe(409);

		const holderMessages = await listMessagesForScope(`issue:${issueId}`);
		expect(holderMessages.items).toHaveLength(0);

		const rejectedMessages = await listMessagesForScope(`issue:${issue2.id}`);
		expect(rejectedMessages.items).toHaveLength(0);
	});

	it("PROJ-635/624: force:true override posts a message to both the now-holding and the displaced issue", async () => {
		await claimFiles({ issueId, paths: ["src/message-on-force.ts"] });

		const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Force claims" });
		const forceRes = await claimFiles({
			issueId: issue2.id,
			paths: ["src/message-on-force.ts"],
			force: true,
		});
		expect(forceRes.status).toBe(201);

		const messages = await listMessagesForScope(`issue:${issue2.id}`);
		expect(messages.items).toHaveLength(1);
		expect(messages.items[0].body).toContain("src/message-on-force.ts");
		expect(messages.items[0].body).toContain(issueId);

		const priorHolderMessages = await listMessagesForScope(`issue:${issueId}`);
		expect(priorHolderMessages.items).toHaveLength(1);
		expect(priorHolderMessages.items[0].body).toContain("src/message-on-force.ts");
		expect(priorHolderMessages.items[0].body).toContain(issue2.id);
	});

	it("PROJ-635: force:true override on multiple paths held by the same issue posts one message per side, not one per path", async () => {
		await claimFiles({
			issueId,
			paths: ["src/multi-a.ts", "src/multi-b.ts", "src/multi-c.ts"],
		});

		const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Force claims" });
		const forceRes = await claimFiles({
			issueId: issue2.id,
			paths: ["src/multi-a.ts", "src/multi-b.ts", "src/multi-c.ts"],
			force: true,
		});
		expect(forceRes.status).toBe(201);

		const messages = await listMessagesForScope(`issue:${issue2.id}`);
		expect(messages.items).toHaveLength(1);
		expect(messages.items[0].body).toContain("src/multi-a.ts");
		expect(messages.items[0].body).toContain("src/multi-b.ts");
		expect(messages.items[0].body).toContain("src/multi-c.ts");

		const priorHolderMessages2 = await listMessagesForScope(`issue:${issueId}`);
		expect(priorHolderMessages2.items).toHaveLength(1);
		expect(priorHolderMessages2.items[0].body).toContain("src/multi-a.ts");
		expect(priorHolderMessages2.items[0].body).toContain("src/multi-b.ts");
		expect(priorHolderMessages2.items[0].body).toContain("src/multi-c.ts");
	});

	// PROJ-636: a claim whose holding session stopped heartbeating is reclaimed by the next
	// claim on that path, the way issue leases already were.
	//
	// The distinction that matters throughout: a *crashed* agent keeps status 'active' with a
	// stale heartbeat, because status only becomes 'ended' when it calls end_agent — which by
	// definition it didn't. B4b above covers the clean-exit path; none of these do.
	describe("PROJ-636: stale-holder reclaim", () => {
		async function seedSession(
			opts: Readonly<{ status?: string; heartbeatAgeSecs?: number; name?: string }> = {}
		): Promise<string> {
			const id = crypto.randomUUID();
			const now = Math.floor(Date.now() / 1000);
			await env.DB.prepare(
				`INSERT INTO agent_sessions
	         (id, workspace_id, issue_id, token_id, name, kind, status, started_at,
	          last_heartbeat_at, ended_at, user_id)
	       VALUES (?, ?, NULL, NULL, ?, 'agent', ?, ?, ?, NULL, ?)`
			)
				.bind(
					id,
					workspaceId,
					opts.name ?? "crashed-agent",
					opts.status ?? "active",
					now,
					now - (opts.heartbeatAgeSecs ?? 0),
					userId
				)
				.run();
			return id;
		}

		async function claimRow(path: string) {
			return env.DB.prepare(
				"SELECT released_at, release_reason FROM issue_file_claims WHERE path = ? AND workspace_id = ?"
			)
				.bind(path, workspaceId)
				.first<{ released_at: number | null; release_reason: string | null }>();
		}

		it("a crashed agent's claim no longer blocks another issue", async () => {
			// 200s > the 120s TTL. Status stays 'active' — that is the whole point.
			const dead = await seedSession({ heartbeatAgeSecs: 200 });
			expect(
				(await claimFiles({ issueId, agentId: dead, paths: ["src/abandoned.ts"] })).status
			).toBe(201);

			const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Takes over" });
			const res = await claimFiles({ issueId: issue2.id, paths: ["src/abandoned.ts"] });
			expect(res.status).toBe(201);

			const body = (await res.json()) as {
				created: Array<{ issueId: string }>;
				reclaimed: Array<{ path: string; releaseReason: string }>;
			};
			expect(body.created[0].issueId).toBe(issue2.id);
			// Reported, not silent: an agent that took over an abandoned path should be able to
			// tell that from an uncontested first claim.
			expect(body.reclaimed.map((r) => r.path)).toEqual(["src/abandoned.ts"]);
			expect(body.reclaimed[0].releaseReason).toBe("expired");
		});

		it("marks the reclaimed claim expired, distinct from agent_ended", async () => {
			const dead = await seedSession({ heartbeatAgeSecs: 200 });
			await claimFiles({ issueId, agentId: dead, paths: ["src/reason.ts"] });

			const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Takes over" });
			await claimFiles({ issueId: issue2.id, paths: ["src/reason.ts"] });

			// Two rows now share this path; the released one is the original holder's.
			const released = await env.DB.prepare(
				"SELECT release_reason FROM issue_file_claims WHERE path = ? AND released_at IS NOT NULL"
			)
				.bind("src/reason.ts")
				.first<{ release_reason: string }>();
			// Not 'agent_ended' — the factory-health tile uses that to mean a clean exit, and a
			// crash reported as a clean exit would hide exactly the failure this ticket is about.
			expect(released?.release_reason).toBe("expired");
		});

		it("a live agent's claim still blocks, and is not silently expired", async () => {
			// The control. Without this, a bug that expired every claim regardless of heartbeat
			// would satisfy every other test in this block.
			const live = await seedSession({ heartbeatAgeSecs: 5, name: "live-agent" });
			await claimFiles({ issueId, agentId: live, paths: ["src/held.ts"] });

			const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Blocked" });
			expect((await claimFiles({ issueId: issue2.id, paths: ["src/held.ts"] })).status).toBe(409);
			expect((await claimRow("src/held.ts"))?.released_at).toBeNull();
		});

		it("an agentless claim within its TTL is not auto-reclaimed", async () => {
			// No session means no heartbeat to judge, so freshness is judged by claim age instead
			// (PROJ-928, FILE_CLAIM_TTL_SECONDS, default 24h) — a claim made moments ago is well
			// inside that window and still blocks; `force` remains the only way past it early.
			await claimFiles({ issueId, paths: ["src/no-agent.ts"] });

			const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Blocked" });
			expect((await claimFiles({ issueId: issue2.id, paths: ["src/no-agent.ts"] })).status).toBe(
				409
			);
		});

		it("does not record a conflict when superseding a dead holder", async () => {
			const dead = await seedSession({ heartbeatAgeSecs: 200 });
			await claimFiles({ issueId, agentId: dead, paths: ["src/no-conflict.ts"] });

			const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Takes over" });
			await claimFiles({ issueId: issue2.id, paths: ["src/no-conflict.ts"] });

			// claim_conflicts drives the heatmap's contention mode, whose argument is that a
			// repeatedly-hot path says something about how the work was sliced. Fleet mortality
			// is not contention, so counting it there would corrupt the signal.
			const conflicts = await env.DB.prepare(
				"SELECT COUNT(*) AS n FROM claim_conflicts WHERE path = ?"
			)
				.bind("src/no-conflict.ts")
				.first<{ n: number }>();
			expect(conflicts?.n).toBe(0);
		});

		it("still records a conflict when the holder is live", async () => {
			// The paired control for the assertion above: proves the zero there comes from the
			// holder being dead, not from conflict recording having been broken outright.
			const live = await seedSession({ heartbeatAgeSecs: 5 });
			await claimFiles({ issueId, agentId: live, paths: ["src/live-conflict.ts"] });

			const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Rejected" });
			await claimFiles({ issueId: issue2.id, paths: ["src/live-conflict.ts"] });

			const conflicts = await env.DB.prepare(
				"SELECT COUNT(*) AS n FROM claim_conflicts WHERE path = ?"
			)
				.bind("src/live-conflict.ts")
				.first<{ n: number }>();
			expect(conflicts?.n).toBe(1);
		});

		it("reclaims only the stale paths in a mixed multi-path claim", async () => {
			// Claims are all-or-nothing, so a request spanning a dead holder and a live one must
			// still be refused whole — and must not expire the dead one as a side effect of a
			// request that failed.
			const dead = await seedSession({ heartbeatAgeSecs: 200 });
			const live = await seedSession({ heartbeatAgeSecs: 5 });
			await claimFiles({ issueId, agentId: dead, paths: ["src/dead-path.ts"] });
			const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Live holder" });
			await claimFiles({ issueId: issue2.id, agentId: live, paths: ["src/live-path.ts"] });

			const issue3 = await seedIssue(workspaceId, projectId, userId, { title: "Wants both" });
			const res = await claimFiles({
				issueId: issue3.id,
				paths: ["src/dead-path.ts", "src/live-path.ts"],
			});
			expect(res.status).toBe(409);

			// The live path is untouched.
			expect((await claimRow("src/live-path.ts"))?.released_at).toBeNull();
			// The dead one was released on the way through. Documenting the actual behaviour
			// rather than asserting the tidier alternative: reclaim happens before conflict
			// evaluation, so a refused request can still have freed an abandoned path. That is
			// harmless — the path was reclaimable by anyone — but it is a real ordering
			// consequence and worth pinning so a future change to it is a visible decision.
			expect((await claimRow("src/dead-path.ts"))?.release_reason).toBe("expired");
		});

		it("list_file_claims flags a stale holder as not live", async () => {
			const dead = await seedSession({ heartbeatAgeSecs: 200 });
			await claimFiles({ issueId, agentId: dead, paths: ["src/listed-dead.ts"] });
			const live = await seedSession({ heartbeatAgeSecs: 5 });
			const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Live" });
			await claimFiles({ issueId: issue2.id, agentId: live, paths: ["src/listed-live.ts"] });

			// PROJ-932: the default listing excludes stale holders outright — pass
			// includeStale to see both, still flagged via `live`.
			const listRes = await listFileClaims({ includeStale: "true" });
			const body = (await listRes.json()) as { items: Array<{ path: string; live: boolean }> };
			const byPath = new Map(body.items.map((i) => [i.path, i.live]));
			expect(byPath.get("src/listed-dead.ts")).toBe(false);
			expect(byPath.get("src/listed-live.ts")).toBe(true);
		});

		// PROJ-929: claim_files refreshes an already-live agent's heartbeat, but must never
		// revive a crashed one — that would silently defeat the reclaim this block tests.
		it("refreshes a live agent's heartbeat, but does not revive a dead one", async () => {
			const live = await seedSession({ heartbeatAgeSecs: 5 });
			await claimFiles({ issueId, agentId: live, paths: ["src/touch-live.ts"] });
			const liveRow = await env.DB.prepare(
				"SELECT last_heartbeat_at FROM agent_sessions WHERE id = ?"
			)
				.bind(live)
				.first<{ last_heartbeat_at: number }>();
			expect(liveRow?.last_heartbeat_at).toBeGreaterThan(Math.floor(Date.now() / 1000) - 5);

			const dead = await seedSession({ heartbeatAgeSecs: 200 });
			const deadBefore = await env.DB.prepare(
				"SELECT last_heartbeat_at FROM agent_sessions WHERE id = ?"
			)
				.bind(dead)
				.first<{ last_heartbeat_at: number }>();
			const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Dead claimer" });
			await claimFiles({ issueId: issue2.id, agentId: dead, paths: ["src/touch-dead.ts"] });
			const deadAfter = await env.DB.prepare(
				"SELECT last_heartbeat_at FROM agent_sessions WHERE id = ?"
			)
				.bind(dead)
				.first<{ last_heartbeat_at: number }>();
			expect(deadAfter?.last_heartbeat_at).toBe(deadBefore?.last_heartbeat_at);
		});

		// PROJ-928: an agentless claim has no heartbeat to judge staleness by, so it is judged
		// by claim age against a configurable TTL (FILE_CLAIM_TTL_SECONDS, default 24h) instead —
		// same reclaim path as a claim whose agent session went stale.
		describe("PROJ-928: agentless claim TTL", () => {
			async function backdateClaim(path: string, secondsAgo: number) {
				const claimedAt = Math.floor(Date.now() / 1000) - secondsAgo;
				await env.DB.prepare(
					"UPDATE issue_file_claims SET claimed_at = ? WHERE path = ? AND workspace_id = ?"
				)
					.bind(claimedAt, path, workspaceId)
					.run();
			}

			it("an agentless claim past the default 24h TTL is reclaimed by the next claimer", async () => {
				await claimFiles({ issueId, paths: ["src/ttl-expired.ts"] });
				await backdateClaim("src/ttl-expired.ts", 24 * 60 * 60 + 1);

				const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Takes over" });
				const res = await claimFiles({ issueId: issue2.id, paths: ["src/ttl-expired.ts"] });
				expect(res.status).toBe(201);
				const body = (await res.json()) as {
					reclaimed: Array<{ path: string; releaseReason: string }>;
				};
				expect(body.reclaimed.map((r) => r.path)).toEqual(["src/ttl-expired.ts"]);
				expect(body.reclaimed[0].releaseReason).toBe("expired");
			});

			it("FILE_CLAIM_TTL_SECONDS overrides the default", async () => {
				const previous = env.FILE_CLAIM_TTL_SECONDS;
				env.FILE_CLAIM_TTL_SECONDS = "60";
				try {
					await claimFiles({ issueId, paths: ["src/ttl-short.ts"] });
					await backdateClaim("src/ttl-short.ts", 61);

					const issue2 = await seedIssue(workspaceId, projectId, userId, { title: "Takes over" });
					const res = await claimFiles({ issueId: issue2.id, paths: ["src/ttl-short.ts"] });
					expect(res.status).toBe(201);
				} finally {
					env.FILE_CLAIM_TTL_SECONDS = previous;
				}
			});
		});
	});

	// PROJ-928: moving an issue to done/cancelled releases its file claims (release_reason
	// "issue_closed") so a closed issue doesn't keep blocking the fleet on paths no one is
	// still working.
	describe("PROJ-928: issue close releases file claims", () => {
		async function patchStatus(id: string, status: string) {
			return SELF.fetch(`http://localhost/api/issues/${id}`, {
				method: "PATCH",
				headers: authHeaders(token, slug),
				body: JSON.stringify({ status }),
			});
		}

		it("marking an issue done releases its file claims", async () => {
			await claimFiles({ issueId, paths: ["src/done-releases.ts"] });

			expect((await patchStatus(issueId, "done")).status).toBe(200);

			const listRes = await listFileClaims({ path: "src/done-releases.ts" });
			const listBody = (await listRes.json()) as { items: Array<unknown> };
			expect(listBody.items).toHaveLength(0);

			const row = await env.DB.prepare(
				"SELECT release_reason FROM issue_file_claims WHERE path = ? AND workspace_id = ?"
			)
				.bind("src/done-releases.ts", workspaceId)
				.first<{ release_reason: string }>();
			expect(row?.release_reason).toBe("issue_closed");
		});

		it("marking an issue cancelled releases its file claims", async () => {
			await claimFiles({ issueId, paths: ["src/cancelled-releases.ts"] });

			expect((await patchStatus(issueId, "cancelled")).status).toBe(200);

			const listRes = await listFileClaims({ path: "src/cancelled-releases.ts" });
			const listBody = (await listRes.json()) as { items: Array<unknown> };
			expect(listBody.items).toHaveLength(0);
		});

		it("a title-only update of an already-done issue does not re-release a new claim", async () => {
			expect((await patchStatus(issueId, "done")).status).toBe(200);
			// A fresh claim made after the issue is already done — a subsequent non-status
			// update must not sweep it up.
			await claimFiles({ issueId, paths: ["src/after-done.ts"] });

			const res = await SELF.fetch(`http://localhost/api/issues/${issueId}`, {
				method: "PATCH",
				headers: authHeaders(token, slug),
				body: JSON.stringify({ title: "Renamed" }),
			});
			expect(res.status).toBe(200);

			const listRes = await listFileClaims({ path: "src/after-done.ts" });
			const listBody = (await listRes.json()) as { items: Array<unknown> };
			expect(listBody.items).toHaveLength(1);
		});
	});

	// PROJ-932: list_file_claims defaults to live entries only; projectId scopes to one
	// project (key or uuid); every item carries the linked issue's ref.
	describe("PROJ-932: projectId filter and issueRef", () => {
		const projectKey = "PROJ"; // seedProject's default key

		it("every item carries the issue's issueRef", async () => {
			await claimFiles({ issueId, paths: ["src/ref-check.ts"] });

			const issueRow = await env.DB.prepare("SELECT number FROM issues WHERE id = ?")
				.bind(issueId)
				.first<{ number: number }>();

			const listRes = await listFileClaims({ path: "src/ref-check.ts" });
			const body = (await listRes.json()) as { items: Array<{ issueRef: string }> };
			expect(body.items).toHaveLength(1);
			expect(body.items[0].issueRef).toBe(`${projectKey}-${issueRow?.number}`);
		});

		// projectId must exclude a claim in a SECOND project in the SAME workspace, not just
		// a claim that happens to live in another workspace (which the plain visibility
		// filter would already have excluded, passing even with the filter absent).
		it("projectId filters to the granted project's claim, excluding a second same-workspace project's (by key and uuid)", async () => {
			const otherProject = await seedProject(workspaceId, "OTHR");
			const otherIssue = await seedIssue(workspaceId, otherProject.id, userId, {
				title: "Other project",
			});

			await claimFiles({ issueId, paths: ["src/in-project.ts"] });
			await claimFiles({ issueId: otherIssue.id, paths: ["src/in-other.ts"] });

			const byKey = await listFileClaims({ projectId: projectKey });
			const byKeyPaths = ((await byKey.json()) as { items: Array<{ path: string }> }).items.map(
				(i) => i.path
			);
			expect(byKeyPaths).toContain("src/in-project.ts");
			expect(byKeyPaths).not.toContain("src/in-other.ts");

			const byUuid = await listFileClaims({ projectId });
			const byUuidPaths = ((await byUuid.json()) as { items: Array<{ path: string }> }).items.map(
				(i) => i.path
			);
			expect(byUuidPaths).toContain("src/in-project.ts");
			expect(byUuidPaths).not.toContain("src/in-other.ts");
		});

		it("REST parity: GET /api/file-claims accepts includeStale and projectId", async () => {
			await claimFiles({ issueId, paths: ["src/rest-parity.ts"] });

			const byKey = await listFileClaims({ projectId: projectKey });
			const byKeyBody = (await byKey.json()) as { items: Array<{ path: string }> };
			expect(byKeyBody.items.map((i) => i.path)).toContain("src/rest-parity.ts");

			const stale = await listFileClaims({ includeStale: "true" });
			expect(stale.status).toBe(200);
		});
	});

	// PROJ-932: default listing excludes a stale-holder claim regardless of holder shape
	// (agent-linked vs agentless); includeStale restores it. Both cases fail if the
	// `if (!includeStale)` filter in listFileClaims is removed.
	describe("PROJ-932: default excludes stale/expired claims; includeStale includes them", () => {
		async function seedStaleAgentSession(): Promise<string> {
			const id = crypto.randomUUID();
			const now = Math.floor(Date.now() / 1000);
			await env.DB.prepare(
				`INSERT INTO agent_sessions
				   (id, workspace_id, issue_id, token_id, name, kind, status, started_at, last_heartbeat_at, ended_at, user_id)
				 VALUES (?, ?, NULL, NULL, ?, 'agent', 'active', ?, ?, NULL, ?)`
			)
				.bind(id, workspaceId, "stale-session-932", now, now - 200, userId) // 200s > the 120s TTL
				.run();
			return id;
		}

		it("excludes an agent-linked claim whose session heartbeat is stale; includeStale:true includes it, flagged live:false", async () => {
			const dead = await seedStaleAgentSession();
			expect(
				(await claimFiles({ issueId, agentId: dead, paths: ["src/stale-agent-932.ts"] })).status
			).toBe(201);

			const withoutFlag = await listFileClaims({ path: "src/stale-agent-932.ts" });
			expect(((await withoutFlag.json()) as { items: unknown[] }).items).toHaveLength(0);

			const withFlag = await listFileClaims({
				path: "src/stale-agent-932.ts",
				includeStale: "true",
			});
			const withBody = (await withFlag.json()) as { items: Array<{ live: boolean }> };
			expect(withBody.items).toHaveLength(1);
			expect(withBody.items[0].live).toBe(false);
		});

		it("excludes an agentless claim past the file-claim TTL; includeStale:true includes it, flagged live:false", async () => {
			expect((await claimFiles({ issueId, paths: ["src/expired-agentless-932.ts"] })).status).toBe(
				201
			);
			await env.DB.prepare(
				"UPDATE issue_file_claims SET claimed_at = ? WHERE path = ? AND workspace_id = ?"
			)
				.bind(
					Math.floor(Date.now() / 1000) - (24 * 60 * 60 + 1), // past the default 24h TTL
					"src/expired-agentless-932.ts",
					workspaceId
				)
				.run();

			const withoutFlag = await listFileClaims({ path: "src/expired-agentless-932.ts" });
			expect(((await withoutFlag.json()) as { items: unknown[] }).items).toHaveLength(0);

			const withFlag = await listFileClaims({
				path: "src/expired-agentless-932.ts",
				includeStale: "true",
			});
			const withBody = (await withFlag.json()) as { items: Array<{ live: boolean }> };
			expect(withBody.items).toHaveLength(1);
			expect(withBody.items[0].live).toBe(false);
		});
	});
});

// PROJ-932: a member without a group grant on a project must get an empty result for
// that project's key or uuid — not just fewer results, none at all — proving the
// projectId filter composes with (rather than bypasses) PROJ-316 visibility.
describe("PROJ-932: list_file_claims projectId + visibility for a non-admin member", () => {
	it("a hidden project's key or uuid returns no claims", async () => {
		const { token, slug, workspaceId, userId } = await seedIssueFixture({ role: "member" });
		const hidden = await seedProject(workspaceId, "HIDN");
		// No group grant for `userId` on `hidden` — it stays invisible to them.
		const hiddenIssue = await seedIssue(workspaceId, hidden.id, userId, { title: "Hidden" });

		await env.DB.prepare(
			`INSERT INTO issue_file_claims (id, workspace_id, issue_id, agent_id, path, claimed_at, released_at)
			 VALUES (?, ?, ?, NULL, ?, ?, NULL)`
		)
			.bind(
				crypto.randomUUID(),
				workspaceId,
				hiddenIssue.id,
				"hidden/secret.ts",
				Math.floor(Date.now() / 1000)
			)
			.run();

		async function list(params: Record<string, string>) {
			const qs = new URLSearchParams(params).toString();
			return SELF.fetch(`http://localhost/api/file-claims?${qs}`, {
				headers: authHeaders(token, slug),
			});
		}

		const byKey = await list({ projectId: "HIDN" });
		expect(((await byKey.json()) as { items: unknown[] }).items).toHaveLength(0);

		const byUuid = await list({ projectId: hidden.id });
		expect(((await byUuid.json()) as { items: unknown[] }).items).toHaveLength(0);
	});
});

describe("PROJ-1009: release_files without paths, slim claim rows", () => {
	type Row = Record<string, unknown>;

	const prevApiMax = env.RATE_LIMIT_API_MAX;
	beforeAll(() => {
		env.RATE_LIMIT_API_MAX = "1000";
	});
	afterAll(() => {
		env.RATE_LIMIT_API_MAX = prevApiMax;
	});

	let token: string;
	let otherToken: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	let userId: string;
	let issueId: string;
	let otherIssueId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, projectId, userId, issueId } = await seedIssueFixture());
		otherToken = await seedToken(workspaceId, userId);
		otherIssueId = (await seedIssue(workspaceId, projectId, userId, { title: "Other issue" })).id;
	});

	async function tool(name: string, args: Record<string, unknown>, bearer = token) {
		const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: authHeaders(bearer, slug),
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name, arguments: args },
			}),
		});
		const json = (await res.json()) as { result?: { content?: Array<{ text: string }> } };
		const error = toolError(json);
		const text = json.result?.content?.[0]?.text;
		return { error, data: error || !text ? undefined : (JSON.parse(text) as Row) };
	}

	async function register(name: string, bearer = token): Promise<string> {
		const { data, error } = await tool("register_agent", { name }, bearer);
		expect(error).toBeUndefined();
		return data?.id as string;
	}

	async function claim(forIssue: string, paths: string[], agentId?: string, bearer = token) {
		const { error } = await tool(
			"claim_files",
			{ issueId: forIssue, paths, ...(agentId ? { agentId } : {}) },
			bearer
		);
		expect(error).toBeUndefined();
	}

	async function held(): Promise<string[]> {
		const { data } = await tool("list_file_claims", { includeStale: true });
		return rowsOf(data, "items")
			.map((r) => r.path as string)
			.sort();
	}

	async function lapse(sessionId: string) {
		await env.DB.prepare("UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?")
			.bind(Math.floor(Date.now() / 1000) - 600, sessionId)
			.run();
	}

	async function refOf(id: string): Promise<string> {
		const row = await env.DB.prepare(
			"SELECT p.key || '-' || i.number AS ref FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id = ?"
		)
			.bind(id)
			.first<{ ref: string }>();
		return row?.ref as string;
	}

	function rowsOf(data: Row | undefined, key: string): Row[] {
		return (data?.[key] as Row[] | undefined) ?? [];
	}

	function outcome(data: Row | undefined) {
		return { released: data?.released, paths: [...((data?.paths as string[]) ?? [])].sort() };
	}

	describe("release_files with paths omitted", () => {
		it("issueId only releases the caller's claims on that issue, not other credentials' or other issues'", async () => {
			const mine = await register("mine");
			const theirs = await register("theirs", otherToken);
			await claim(issueId, ["src/a.ts", "src/b.ts"], mine);
			await claim(issueId, ["src/agentless.ts"]);
			await claim(issueId, ["src/theirs.ts"], theirs, otherToken);
			await claim(otherIssueId, ["src/elsewhere.ts"], mine);

			const { data, error } = await tool("release_files", { issueId });

			expect(error).toBeUndefined();
			expect(outcome(data)).toEqual({
				released: 3,
				paths: ["src/a.ts", "src/agentless.ts", "src/b.ts"],
			});
			expect(await held()).toEqual(["src/elsewhere.ts", "src/theirs.ts"]);
		});

		it("issueId with several live sessions on the credential releases all of the credential's claims on it", async () => {
			const a = await register("agent-a");
			const b = await register("agent-b");
			await claim(issueId, ["src/a.ts"], a);
			await claim(issueId, ["src/b.ts"], b);

			const { data, error } = await tool("release_files", { issueId });

			expect(error).toBeUndefined();
			expect(outcome(data)).toEqual({ released: 2, paths: ["src/a.ts", "src/b.ts"] });
		});

		it("agentId only releases every active claim that session holds, on any issue", async () => {
			const mine = await register("mine");
			const bystander = await register("bystander");
			await claim(issueId, ["src/a.ts"], mine);
			await claim(otherIssueId, ["src/b.ts"], mine);
			await claim(issueId, ["src/c.ts"], bystander);

			const { data, error } = await tool("release_files", { agentId: mine });

			expect(error).toBeUndefined();
			expect(outcome(data)).toEqual({ released: 2, paths: ["src/a.ts", "src/b.ts"] });
			expect(await held()).toEqual(["src/c.ts"]);
		});

		it("agentId with issueId releases only that session's claims on that issue", async () => {
			const mine = await register("mine");
			await claim(issueId, ["src/a.ts"], mine);
			await claim(otherIssueId, ["src/b.ts"], mine);

			const { data, error } = await tool("release_files", { agentId: mine, issueId });

			expect(error).toBeUndefined();
			expect(outcome(data)).toEqual({ released: 1, paths: ["src/a.ts"] });
			expect(await held()).toEqual(["src/b.ts"]);
		});

		it("no arguments releases everything the credential's single live session holds", async () => {
			const mine = await register("mine");
			const theirs = await register("theirs", otherToken);
			await claim(issueId, ["src/a.ts"], mine);
			await claim(otherIssueId, ["src/b.ts"], mine);
			await claim(issueId, ["src/agentless.ts"]);
			await claim(issueId, ["src/theirs.ts"], theirs, otherToken);

			const { data, error } = await tool("release_files", {});

			expect(error).toBeUndefined();
			expect(outcome(data)).toEqual({ released: 2, paths: ["src/a.ts", "src/b.ts"] });
			expect(await held()).toEqual(["src/agentless.ts", "src/theirs.ts"]);
		});

		it("releases nothing, without an error, when the session holds no claims", async () => {
			await register("idle");

			const { data, error } = await tool("release_files", {});

			expect(error).toBeUndefined();
			expect(data).toEqual({ released: 0, paths: [] });
		});

		it("several live sessions and no agentId errors naming them with a pass-agentId hint, releasing nothing", async () => {
			const a = await register("agent-a");
			const b = await register("agent-b");
			await claim(issueId, ["src/a.ts"], a);

			const { data, error } = await tool("release_files", {});

			expect(data).toBeUndefined();
			expect(error?.code).toBe("validation");
			const message = (error?.fields?.agentId ?? []).join(" ");
			for (const expected of [a, b, "agent-a", "agent-b", "pass agentId"]) {
				expect(message).toContain(expected);
			}
			expect(await held()).toEqual(["src/a.ts"]);
		});

		it("PROJ-1078: agentId accepts the session name a shared-credential agent registered with", async () => {
			const a = await register("agent-a");
			const b = await register("agent-b");
			await claim(issueId, ["src/a.ts"], a);
			await claim(issueId, ["src/b.ts"], b);

			const { data, error } = await tool("release_files", { agentId: "agent-a" });

			expect(error).toBeUndefined();
			expect(outcome(data)).toEqual({ released: 1, paths: ["src/a.ts"] });
			expect(await held()).toEqual(["src/b.ts"]);
		});

		it("PROJ-1078: a session name prefers the live session over a stale one of the same name", async () => {
			const stale = await register("worker");
			const live = await register("worker");
			await claim(issueId, ["src/stale.ts"], stale);
			await claim(issueId, ["src/live.ts"], live);
			await lapse(stale);

			const { data, error } = await tool("release_files", { agentId: "worker" });

			expect(error).toBeUndefined();
			expect(outcome(data)).toEqual({ released: 1, paths: ["src/live.ts"] });
		});

		it("PROJ-1078: a name shared by several live sessions errors naming them, releasing nothing", async () => {
			const first = await register("twin");
			const second = await register("twin");
			await claim(issueId, ["src/a.ts"], first);

			const { data, error } = await tool("release_files", { agentId: "twin" });

			expect(data).toBeUndefined();
			expect(error?.code).toBe("validation");
			const message = (error?.fields?.agentId ?? []).join(" ");
			for (const expected of [first, second, "pass the session id"]) {
				expect(message).toContain(expected);
			}
			expect(await held()).toEqual(["src/a.ts"]);
		});

		it("PROJ-1078: a name only another credential uses does not resolve to its session", async () => {
			const theirs = await register("theirs", otherToken);
			await claim(issueId, ["src/theirs.ts"], theirs, otherToken);

			const { data, error } = await tool("release_files", { agentId: "theirs" });

			expect(data).toBeUndefined();
			expect(error?.fields?.agentId?.join(" ")).toContain('no active session named "theirs"');
			expect(await held()).toEqual(["src/theirs.ts"]);
		});

		it("no live session and no agentId errors with the agentId hint instead of releasing everything", async () => {
			await claim(issueId, ["src/agentless.ts"]);

			const { data, error } = await tool("release_files", {});

			expect(data).toBeUndefined();
			expect(error?.code).toBe("validation");
			expect(error?.fields?.agentId?.join(" ")).toContain("pass agentId");
			expect(await held()).toEqual(["src/agentless.ts"]);
		});

		it("a lone session whose heartbeat lapsed can still release its claims", async () => {
			const mine = await register("mine");
			await claim(issueId, ["src/a.ts"], mine);
			await lapse(mine);

			const { data, error } = await tool("release_files", {});

			expect(error).toBeUndefined();
			expect(outcome(data)).toEqual({ released: 1, paths: ["src/a.ts"] });
		});

		it("an empty paths array is rejected rather than read as everything", async () => {
			const mine = await register("mine");
			await claim(issueId, ["src/a.ts"], mine);

			const { data, error } = await tool("release_files", { paths: [], issueId });

			expect(data).toBeUndefined();
			expect(error?.code).toBe("validation");
			expect(await held()).toEqual(["src/a.ts"]);
		});

		it("explicit paths still release exactly those paths, optionally narrowed by issue", async () => {
			await claim(issueId, ["src/a.ts", "src/b.ts"]);
			await claim(otherIssueId, ["src/c.ts"]);

			const wrongIssue = await tool("release_files", { paths: ["src/c.ts"], issueId });
			expect(wrongIssue.data).toEqual({ released: 0, paths: [] });

			const { data } = await tool("release_files", { paths: ["src/a.ts", "src/c.ts"] });
			expect(outcome(data)).toEqual({ released: 2, paths: ["src/a.ts", "src/c.ts"] });
			expect(await held()).toEqual(["src/b.ts"]);
		});

		it("REST accepts a body without paths and keeps its row-array response", async () => {
			await claim(issueId, ["src/a.ts"]);

			const res = await SELF.fetch("http://localhost/api/file-claims/release", {
				method: "POST",
				headers: authHeaders(token, slug),
				body: JSON.stringify({ issueId }),
			});

			expect(res.status).toBe(200);
			const body = (await res.json()) as { released: Row[]; count: number };
			expect(body.count).toBe(1);
			expect(body.released.map((r) => r.path)).toEqual(["src/a.ts"]);
			expect(body.released[0]).toHaveProperty("id");
		});

		it("leaves claims on a project the caller cannot see alone", async () => {
			const mine = await register("mine");
			const hidden = await seedProject(workspaceId, "HIDN");
			const hiddenIssue = await seedIssue(workspaceId, hidden.id, userId, { title: "Hidden" });
			await env.DB.prepare(
				`INSERT INTO issue_file_claims (id, workspace_id, issue_id, agent_id, path, claimed_at, released_at)
				 VALUES (?, ?, ?, ?, 'hidden/secret.ts', ?, NULL)`
			)
				.bind(crypto.randomUUID(), workspaceId, hiddenIssue.id, mine, Math.floor(Date.now() / 1000))
				.run();
			await claim(issueId, ["src/visible.ts"], mine);
			const hiddenStillHeld = async () =>
				(
					await env.DB.prepare(
						"SELECT COUNT(*) AS n FROM issue_file_claims WHERE workspace_id = ? AND path = 'hidden/secret.ts' AND released_at IS NULL"
					)
						.bind(workspaceId)
						.first<{ n: number }>()
				)?.n;

			const byHiddenIssue = await tool("release_files", { agentId: mine, issueId: hiddenIssue.id });
			expect(byHiddenIssue.data).toEqual({ released: 0, paths: [] });

			const byAgent = await tool("release_files", { agentId: mine });
			expect(byAgent.data).toEqual({ released: 1, paths: ["src/visible.ts"] });

			const bySession = await tool("release_files", {});
			expect(bySession.data).toEqual({ released: 0, paths: [] });
			expect(await hiddenStillHeld()).toBe(1);
		});
	});

	describe("slim claim rows", () => {
		it("claim_files rows are {path, agentId, claimedAt}, plus expiresAt on an agentless claim", async () => {
			const mine = await register("mine");

			const linked = await tool("claim_files", { issueId, agentId: mine, paths: ["src/a.ts"] });
			expect(linked.data?.created).toEqual([
				{ path: "src/a.ts", agentId: mine, claimedAt: expect.any(Number) },
			]);

			const agentless = await tool("claim_files", { issueId, paths: ["src/b.ts"] });
			const [row] = rowsOf(agentless.data, "created");
			expect(row).toEqual({
				path: "src/b.ts",
				agentId: null,
				claimedAt: expect.any(Number),
				expiresAt: (row.claimedAt as number) + 24 * 60 * 60,
			});
		});

		it("claim_files overridden and reclaimed rows are slim too", async () => {
			const holder = await register("holder");
			const dead = await register("dead");
			const me = await register("me");
			await claim(otherIssueId, ["src/held.ts"], holder);
			await claim(otherIssueId, ["src/stale.ts"], dead);
			await lapse(dead);

			const { data, error } = await tool("claim_files", {
				issueId,
				agentId: me,
				paths: ["src/held.ts", "src/stale.ts"],
				force: true,
			});

			expect(error).toBeUndefined();
			expect(data?.overridden).toEqual([
				{ path: "src/held.ts", agentId: holder, claimedAt: expect.any(Number) },
			]);
			expect(data?.reclaimed).toEqual([
				{ path: "src/stale.ts", agentId: dead, claimedAt: expect.any(Number) },
			]);
			expect(data?.created).toHaveLength(2);
		});

		it("claim_files verbose:true returns the raw rows", async () => {
			const { data } = await tool("claim_files", { issueId, paths: ["src/a.ts"], verbose: true });

			const [row] = rowsOf(data, "created");
			expect(row).toMatchObject({
				workspaceId,
				issueId,
				path: "src/a.ts",
				agentId: null,
				releasedAt: null,
			});
			expect(row).toHaveProperty("id");
		});

		it("list_file_claims rows are {path, agentId, issueRef, claimedAt}, plus expiresAt on an agentless claim", async () => {
			const mine = await register("mine");
			await claim(issueId, ["src/a.ts"], mine);
			await claim(issueId, ["src/b.ts"]);
			const issueRef = await refOf(issueId);

			const { data } = await tool("list_file_claims", { issueId });

			const items = data?.items as Row[];
			expect(items.find((r) => r.path === "src/a.ts")).toEqual({
				path: "src/a.ts",
				agentId: mine,
				issueRef,
				claimedAt: expect.any(Number),
			});
			const agentless = items.find((r) => r.path === "src/b.ts") as Row;
			expect(agentless).toEqual({
				path: "src/b.ts",
				agentId: null,
				issueRef,
				claimedAt: expect.any(Number),
				expiresAt: (agentless.claimedAt as number) + 24 * 60 * 60,
			});
		});

		it("list_file_claims marks a reclaimable claim stale when includeStale is set", async () => {
			const live = await register("live");
			const dead = await register("dead");
			await claim(issueId, ["src/live.ts"], live);
			await claim(issueId, ["src/dead.ts"], dead);
			await lapse(dead);

			const { data } = await tool("list_file_claims", { includeStale: true });

			const byPath = Object.fromEntries(rowsOf(data, "items").map((r) => [r.path, r]));
			expect(byPath["src/dead.ts"]).toMatchObject({ stale: true });
			expect(byPath["src/live.ts"]).not.toHaveProperty("stale");
		});

		it("list_file_claims verbose:true returns the raw rows", async () => {
			await claim(issueId, ["src/a.ts"]);

			const { data } = await tool("list_file_claims", { issueId, verbose: true });

			expect(rowsOf(data, "items")[0]).toMatchObject({
				workspaceId,
				issueId,
				path: "src/a.ts",
				releasedAt: null,
				live: true,
			});
		});
	});

	describe("PROJ-1075: abandonedClaims", () => {
		async function abandoned(): Promise<number> {
			const now = Math.floor(Date.now() / 1000);
			const { data, error } = await tool("get_flow_metrics", {
				projectId,
				since: now - 3600,
				until: now + 60,
			});
			expect(error).toBeUndefined();
			return (
				(data?.factoryHealth as { abandonedClaims: number } | undefined)?.abandonedClaims ?? -1
			);
		}

		it("a clean finish_work to in_review leaving claims open is not abandonment", async () => {
			const { data } = await tool("start_work", {
				issue: issueId,
				name: "clean",
				paths: ["src/a.ts", "src/b.ts"],
			});
			const { error } = await tool("finish_work", {
				sessionId: data?.sessionId,
				issue: issueId,
				status: "in_review",
				completionReport: { summary: "s", verification: "v" },
			});
			expect(error).toBeUndefined();

			expect(await abandoned()).toBe(0);
		});

		it("a holder that stopped heartbeating counts once, however many paths were reclaimed", async () => {
			const crashed = await register("crashed");
			await claim(issueId, ["src/a.ts", "src/b.ts"], crashed);
			await lapse(crashed);
			const next = await register("next");
			await claim(otherIssueId, ["src/a.ts", "src/b.ts"], next);

			expect(await abandoned()).toBe(1);
		});
	});
});
