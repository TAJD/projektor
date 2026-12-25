import { env, SELF } from "cloudflare:test";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SESSION_TTL_SECONDS } from "../services/agent-identity";
import {
	postAsHuman,
	seedComment,
	seedFixture,
	seedGroupGrant,
	seedIssue,
	seedMember,
	seedProject,
	seedTaskStatus,
	seedToken,
	seedUser,
} from "./helpers";
import {
	createMcpReferenceTransport,
	deserializeReferenceClientState,
	fullJitterBackoff,
	McpClientError,
	ReferenceClient,
	type ReferenceClientPolicyInput,
} from "./reference-client";
import {
	ReferenceClientHarness,
	type ReferenceClientHarnessHooks,
} from "./reference-client-harness";
import { ReferenceClientHostLoop } from "./reference-client-loop";

interface Fixture {
	token: string;
	slug: string;
	workspaceId: string;
	userId: string;
	email: string;
	projectId: string;
	issueId: string;
}

interface OtherAgent {
	userId: string;
	token: string;
}

interface SessionLeaseSnapshot {
	session: { status: string; last_heartbeat_at: number } | null;
	lease: { claimed_at: number; released_at: number | null; release_reason: string | null } | null;
}

function testHub(): DurableObjectNamespace {
	const hub = (env as unknown as { TEST_WORKSPACE_HUB?: DurableObjectNamespace })
		.TEST_WORKSPACE_HUB;
	if (!hub) throw new Error("TEST_WORKSPACE_HUB binding is not configured");
	return hub;
}

function issueUri(f: Fixture): string {
	return `projektor://projects/${f.projectId}/issues/${f.issueId}`;
}

function commentsUri(f: Fixture): string {
	return `${issueUri(f)}/comments`;
}

async function seedReferenceFixture(): Promise<Fixture> {
	const email = `reference-${crypto.randomUUID().slice(0, 8)}@example.com`;
	const fixture = await seedFixture({ email, role: "member" });
	const project = await seedProject(fixture.workspace.id);
	await seedGroupGrant(fixture.workspace.id, fixture.user.id, project.id, "member");
	const issue = await seedIssue(fixture.workspace.id, project.id, fixture.user.id, {
		title: "Reference client issue",
	});
	return {
		token: fixture.token,
		slug: fixture.workspace.slug,
		workspaceId: fixture.workspace.id,
		userId: fixture.user.id,
		email: fixture.user.email,
		projectId: project.id,
		issueId: issue.id,
	};
}

async function seedOtherAgent(f: Fixture): Promise<OtherAgent> {
	const user = await seedUser(`other-agent-${crypto.randomUUID().slice(0, 8)}@example.com`);
	await seedMember(f.workspaceId, user.id, "member");
	await seedGroupGrant(f.workspaceId, user.id, f.projectId, "member");
	const token = await seedToken(f.workspaceId, user.id);
	return { userId: user.id, token };
}

/** Direct DB assignment used to seed state and to force equal-timestamp reassignment. */
async function setIssueAssignees(f: Fixture, userIds: string[], updatedAt?: number): Promise<void> {
	const now = Math.floor(Date.now() / 1000);
	const statements: D1PreparedStatement[] = [
		env.DB.prepare("DELETE FROM issue_assignees WHERE issue_id = ?").bind(f.issueId),
		env.DB.prepare("UPDATE issues SET assignee_id = ? WHERE id = ?").bind(
			userIds[0] ?? null,
			f.issueId
		),
	];
	for (const [position, userId] of userIds.entries()) {
		statements.push(
			env.DB.prepare(
				"INSERT INTO issue_assignees (issue_id, user_id, workspace_id, position, created_at) VALUES (?, ?, ?, ?, ?)"
			).bind(f.issueId, userId, f.workspaceId, position, now)
		);
	}
	if (updatedAt !== undefined) {
		statements.push(
			env.DB.prepare("UPDATE issues SET updated_at = ? WHERE id = ?").bind(updatedAt, f.issueId)
		);
	}
	await env.DB.batch(statements);
}

/** Direct DB status update for custom task-status closure cases. */
async function setIssueStatus(f: Fixture, status: { id: string; key: string }): Promise<void> {
	await env.DB.prepare("UPDATE issues SET status = ?, status_id = ? WHERE id = ?")
		.bind(status.key, status.id, f.issueId)
		.run();
}

async function activeLeaseRows(
	f: Fixture
): Promise<Array<{ id: string; agent_session_id: string }>> {
	const rows = await env.DB.prepare(
		"SELECT id, agent_session_id FROM issue_leases WHERE issue_id = ? AND released_at IS NULL"
	)
		.bind(f.issueId)
		.all<{ id: string; agent_session_id: string }>();
	return rows.results;
}

async function referenceSessions(f: Fixture): Promise<Array<{ id: string; status: string }>> {
	const rows = await env.DB.prepare(
		"SELECT id, status FROM agent_sessions WHERE workspace_id = ? AND name = ?"
	)
		.bind(f.workspaceId, "reference-client")
		.all<{ id: string; status: string }>();
	return rows.results;
}

/** Reassign through another agent's real MCP update_issue call, as the reviewer did. */
async function reassignAs(f: Fixture, agent: OtherAgent, userId: string): Promise<void> {
	const transport = makeTransport(f, agent.token);
	await transport.callTool("update_issue", { id: f.issueId, assigneeIds: [userId] });
}

/** Deterministic timer for host-loop tests: advance() fires due timers at their due time. */
function manualScheduler(start = 0) {
	let now = start;
	let nextId = 1;
	const timers = new Map<number, { fn: () => void; at: number }>();
	return {
		scheduler: {
			now: () => now,
			setTimer: (fn: () => void, delayMs: number) => {
				const id = nextId++;
				timers.set(id, { fn, at: now + delayMs });
				return id;
			},
			clearTimer: (handle: unknown) => {
				timers.delete(handle as number);
			},
		},
		advance(ms: number) {
			now += ms;
			for (const [id, timer] of [...timers.entries()]) {
				if (timer.at > now) continue;
				timers.delete(id);
				timer.fn();
			}
		},
		pendingCount: () => timers.size,
		now: () => now,
	};
}

function makeTransport(f: Fixture, token: string) {
	return createMcpReferenceTransport({
		origin: "http://localhost",
		workspaceId: f.workspaceId,
		workspaceSlug: f.slug,
		token,
		fetch: (input, init) => SELF.fetch(input, init),
	});
}

function makeClient(
	f: Fixture,
	hooks: ReferenceClientHarnessHooks = {},
	opts: Readonly<{
		token?: string;
		state?: string;
		now?: () => number;
		random?: () => number;
		policy?: ReferenceClientPolicyInput;
	}> = {}
) {
	const transport = makeTransport(f, opts.token ?? f.token);
	const harness = new ReferenceClientHarness(transport, hooks);
	const common = {
		transport: harness,
		policy: opts.policy,
		now: opts.now,
		random: opts.random,
	};
	const client = opts.state
		? ReferenceClient.restore({ ...common, state: opts.state })
		: ReferenceClient.create({
				...common,
				workspaceId: f.workspaceId,
				workspaceSlug: f.slug,
				projectId: f.projectId,
				issueId: f.issueId,
			});
	return { client, harness };
}

async function humanReply(f: Fixture, body: string): Promise<string> {
	const res = await postAsHuman(`/api/issues/${f.issueId}/comments`, f.email, f.slug, { body });
	expect(res.status).toBe(201);
	const data = (await res.json()) as { id?: unknown };
	expect(typeof data.id).toBe("string");
	return data.id as string;
}

async function agentComment(f: Fixture, agent: OtherAgent, body: string): Promise<string> {
	const transport = makeTransport(f, agent.token);
	const result = await transport.callTool("add_comment", { issueId: f.issueId, body });
	expect(typeof result.id).toBe("string");
	return result.id as string;
}

async function startWorkAs(
	f: Fixture,
	agent: OtherAgent
): Promise<{ sessionId: string; leaseId: string }> {
	const transport = makeTransport(f, agent.token);
	const result = await transport.callTool("start_work", { issue: f.issueId, name: "other-agent" });
	expect(typeof result.sessionId).toBe("string");
	expect(typeof result.leaseId).toBe("string");
	return { sessionId: result.sessionId as string, leaseId: result.leaseId as string };
}

async function seedManyReplies(
	f: Fixture,
	count: number,
	authorFor: (index: number) => string
): Promise<string[]> {
	const now = Math.floor(Date.now() / 1000);
	const ids = Array.from({ length: count }, () => crypto.randomUUID());
	await env.DB.batch(
		ids.map((id, index) =>
			env.DB.prepare(
				"INSERT INTO issue_comments (id, issue_id, author_id, body, created_at, updated_at, author_kind) VALUES (?, ?, ?, ?, ?, ?, ?)"
			).bind(id, f.issueId, authorFor(index), `reply ${index}`, now, now, "human")
		)
	);
	return ids;
}

async function readSessionAndLease(
	sessionId: string,
	leaseId: string
): Promise<SessionLeaseSnapshot> {
	const session = await env.DB.prepare(
		"SELECT status, last_heartbeat_at FROM agent_sessions WHERE id = ?"
	)
		.bind(sessionId)
		.first<{ status: string; last_heartbeat_at: number }>();
	const lease = await env.DB.prepare(
		"SELECT claimed_at, released_at, release_reason FROM issue_leases WHERE id = ?"
	)
		.bind(leaseId)
		.first<{ claimed_at: number; released_at: number | null; release_reason: string | null }>();
	return { session: session ?? null, lease: lease ?? null };
}

describe("reference MCP client", () => {
	let f: Fixture;
	const originalHub = env.WORKSPACE_HUB;
	const previousApiMax = env.RATE_LIMIT_API_MAX;

	beforeAll(() => {
		// These tests make many MCP calls per token for history paging and reconciles.
		env.RATE_LIMIT_API_MAX = "1000";
	});
	afterAll(() => {
		env.RATE_LIMIT_API_MAX = previousApiMax;
	});
	beforeEach(async () => {
		env.WORKSPACE_HUB = testHub();
		f = await seedReferenceFixture();
		await setIssueAssignees(f, [f.userId]);
	});
	afterEach(() => {
		env.WORKSPACE_HUB = originalHub;
	});

	it("main scenario: reconnect finds a same-account REST reply and a second agent comment, ignores its own question, and does not start work after reassignment", async () => {
		const other = await seedOtherAgent(f);
		const hooks: ReferenceClientHarnessHooks = { useRealSubscription: true };
		const { client, harness } = makeClient(f, hooks);

		// 1. The agent asks through real MCP as the fixture user. Its own comment ID is
		// persisted with the pending question; the question echo must not count as a reply.
		const { commentId: questionId } = await client.askQuestion(
			"Can you confirm the expected behavior?"
		);
		const stateAfterAsk = client.exportState();
		expect(stateAfterAsk.pendingQuestion?.commentId).toBe(questionId);
		expect(stateAfterAsk.pendingQuestion?.issueId).toBe(f.issueId);
		expect(stateAfterAsk.ownSentCommentIds).toEqual([questionId]);

		// 2. Initial subscription acknowledgement is followed by a fresh read before acting.
		const connected = await client.subscribe();
		expect(connected.acceptedUris).toEqual([issueUri(f), commentsUri(f)]);
		expect(connected.session).not.toBeNull();
		expect(connected.decision.kind).toBe("wait");
		expect(connected.decision.reason).toBe("awaiting_reply");
		expect(connected.decision.evidence.newCommentIds).toEqual([]);
		expect(connected.decision.evidence.filtered.ownSentIds).toEqual([questionId]);
		expect(connected.decision.evidence.assignment).toMatchObject({
			checked: true,
			viewerAssigned: true,
			assigneeIds: [f.userId],
		});
		expect(connected.decision.evidence.lease.checked).toBe(true);
		expect(connected.decision.evidence.subscription).toMatchObject({
			mode: "subscription",
			acceptedUris: [issueUri(f), commentsUri(f)],
			freshReadAfterAck: true,
		});
		expect(client.workStarted).toBe(false);
		expect(client.exportState().lastSuccessfulCommentCursor).toBe(questionId);
		const firstSubscribeIndex = harness.events.indexOf("subscribe");
		expect(harness.events.slice(firstSubscribeIndex, firstSubscribeIndex + 5)).toEqual([
			"subscribe",
			"ack:2",
			`read:${issueUri(f)}`,
			`read:${commentsUri(f)}`,
			"tool:list_issue_leases",
		]);
		expect(harness.toolCallNames()).not.toContain("start_work");

		// 3. Disconnect. A human on the same account replies through REST (dev-user helper),
		// a second agent comments through MCP, and the issue is reassigned while disconnected.
		await client.closeSubscription();
		const humanReplyId = await humanReply(f, "Yes, please proceed with the human reply.");
		const secondAgentReplyId = await agentComment(f, other, "Second agent follow-up");
		await setIssueAssignees(f, [other.userId]);

		// 4. Reconnect: fresh reads happen before acting, then the client finds both comments
		// but stops because the issue is no longer assigned to its viewer.
		const reconnectStart = harness.events.length;
		const reconnected = await client.reconnect();
		expect(reconnected.acceptedUris).toEqual([issueUri(f), commentsUri(f)]);
		expect(reconnected.session).not.toBeNull();
		expect(harness.events.slice(reconnectStart, reconnectStart + 5)).toEqual([
			"subscribe",
			"ack:2",
			`read:${issueUri(f)}`,
			`read:${commentsUri(f)}`,
			"tool:list_issue_leases",
		]);
		const decision = reconnected.decision;
		expect(decision.kind).toBe("stop");
		expect(decision.reason).toBe("not_assigned");
		expect(new Set(decision.evidence.newCommentIds)).toEqual(
			new Set([humanReplyId, secondAgentReplyId])
		);
		expect(decision.evidence.newCommentIds).not.toContain(questionId);
		expect(decision.evidence.newComments.find((c) => c.id === humanReplyId)).toMatchObject({
			authorId: f.userId,
			authorKind: "human",
			source: "resource",
		});
		expect(decision.evidence.newComments.find((c) => c.id === secondAgentReplyId)).toMatchObject({
			authorId: other.userId,
			authorKind: "agent",
			source: "resource",
		});
		expect(decision.evidence.assignment).toMatchObject({
			checked: true,
			viewerAssigned: false,
			assigneeIds: [other.userId],
		});
		expect(decision.evidence.lease.checked).toBe(true);
		expect(decision.evidence.lease.mine).toBeNull();
		expect(decision.evidence.ownership.attempt).toBeNull();
		expect(decision.evidence.retry.retryAllowed).toBe(false);
		expect(client.workStarted).toBe(false);
		expect(client.exportState().work.startEvents).toEqual([]);
		expect(harness.toolCallNames()).not.toContain("start_work");
		expect(harness.toolCallNames()).not.toContain("update_issue");
		expect(harness.toolCallNames()).not.toContain("heartbeat_agent");
		const stateAfterStop = client.exportState();
		expect(stateAfterStop.lastSuccessfulCommentCursor).toBe(secondAgentReplyId);
		expect(stateAfterStop.processedCommentIds).toEqual(
			expect.arrayContaining([questionId, humanReplyId, secondAgentReplyId])
		);

		// 5. Duplicate notifications for the same state do not start a second work item and
		// do not surface either follow-up again.
		client.notify(commentsUri(f));
		const duplicate = await client.reconcile("notification");
		expect(duplicate.kind).toBe("stop");
		expect(duplicate.reason).toBe("not_assigned");
		expect(duplicate.evidence.newCommentIds).toEqual([]);
		client.notify(commentsUri(f));
		const duplicateAgain = await client.reconcile("notification");
		expect(duplicateAgain.evidence.newCommentIds).toEqual([]);
		expect(client.exportState().work.startEvents).toEqual([]);
		expect(harness.toolCallNames()).not.toContain("start_work");
		await client.closeSubscription();
	});

	it("finds all 101 missed replies by scanning history when the resource window loses the saved cursor, without repeating processed comments", async () => {
		const other = await seedOtherAgent(f);
		const { client, harness } = makeClient(f);
		const { commentId: questionId } = await client.askQuestion("Question before 101 replies");
		const connected = await client.subscribe();
		expect(connected.decision.reason).toBe("awaiting_reply");
		await client.closeSubscription();

		// 101 replies while disconnected. One is a same-account human comment (same viewer
		// id as the agent's question); it must still be surfaced because only the persisted
		// own-sent question ID is filtered, never authorId === viewer.
		const replyIds = await seedManyReplies(f, 101, (index) =>
			index === 100 ? f.userId : other.userId
		);
		const reconnected = await client.reconnect();
		const decision = reconnected.decision;
		expect(decision.kind).toBe("continue");
		expect(decision.reason).toBe("work_started_re_evaluate");
		expect(decision.evidence.scan).toMatchObject({
			required: true,
			status: "complete",
			pages: 3,
			total: 102,
			consistencyReads: 2,
		});
		expect(decision.evidence.newCommentIds).toHaveLength(101);
		expect(new Set(decision.evidence.newCommentIds)).toEqual(new Set(replyIds));
		expect(decision.evidence.newCommentIds).not.toContain(questionId);
		expect(decision.evidence.filtered.ownSentIds).toEqual([questionId]);
		expect(decision.evidence.newComments.find((c) => c.id === replyIds[100])).toMatchObject({
			authorId: f.userId,
			authorKind: "human",
		});
		expect(decision.evidence.reads).toMatchObject({
			issueResource: 2,
			commentsResource: 1,
			leases: 2,
			historyScanPages: 3,
			historyScanConsistencyReads: 2,
			ownershipCalls: 1,
			cleanupCalls: 0,
			totalMcpCalls: 11,
		});
		expect(decision.evidence.ownership.attempt).toMatchObject({ tool: "start_work", ok: true });
		expect(decision.evidence.ownership.revalidation).toMatchObject({
			checked: true,
			ok: true,
			expectedLeaseLive: true,
		});
		expect(client.workStarted).toBe(true);
		const after = client.exportState();
		expect(after.work.startEvents).toHaveLength(1);
		expect(after.lastSuccessfulCommentCursor).toBe(replyIds[replyIds.length - 1]);
		expect(after.processedCommentIds).toHaveLength(102);
		expect(after.processedCommentIds).toEqual(expect.arrayContaining([questionId, ...replyIds]));
		const listCalls = harness.toolCalls.filter((call) => call.name === "list_comments");
		expect(listCalls.map((call) => call.args.cursor)).toEqual([undefined, "50", "100", undefined]);
		expect(listCalls.every((call) => call.args.limit === 50 && call.args.bodyChars === 1)).toBe(
			true
		);
		expect(harness.toolCallNames()).not.toContain("update_issue");

		// Retry: the cursor is now in the resource window, so no scan runs and no reply repeats.
		const retry = await client.reconcile("retry");
		expect(retry.kind).toBe("wait");
		expect(retry.reason).toBe("awaiting_reply");
		expect(retry.evidence.scan.required).toBe(false);
		expect(retry.evidence.newCommentIds).toEqual([]);
		expect(client.exportState().work.startEvents).toHaveLength(1);
		expect(harness.toolCalls.filter((call) => call.name === "start_work")).toHaveLength(1);
		await client.closeSubscription();
	});

	it("scans history when the saved cursor comment was deleted and surfaces only unseen replies", async () => {
		const { client, harness } = makeClient(f);
		const old = await seedComment(f.issueId, f.userId, "pre-existing context", "human");
		const { commentId: questionId } = await client.askQuestion("Question after old context");
		const connected = await client.subscribe();
		expect(connected.decision.reason).toBe("awaiting_reply");
		expect(connected.decision.evidence.filtered.ownSentIds).toEqual([questionId]);
		await client.closeSubscription();

		const firstReply = await humanReply(f, "First reply");
		const firstReconnect = await client.reconnect();
		expect(firstReconnect.decision.kind).toBe("continue");
		expect(firstReconnect.decision.reason).toBe("work_started_re_evaluate");
		expect(firstReconnect.decision.evidence.newCommentIds).toEqual([firstReply]);
		const workBeforeDeletion = client.exportState().work;
		expect(workBeforeDeletion.startEvents).toHaveLength(1);
		await client.closeSubscription();

		// The saved cursor comment is deleted before the next reconnect.
		await env.DB.prepare("DELETE FROM issue_comments WHERE id = ?").bind(firstReply).run();
		const secondReply = await humanReply(f, "Second reply after cursor deletion");
		const secondReconnect = await client.reconnect();
		const decision = secondReconnect.decision;
		expect(decision.kind).toBe("continue");
		expect(decision.reason).toBe("new_comments_re_evaluate");
		expect(decision.evidence.scan).toMatchObject({
			required: true,
			status: "complete",
			pages: 1,
			total: 3,
		});
		expect(decision.evidence.newCommentIds).toEqual([secondReply]);
		expect(decision.evidence.newCommentIds).not.toContain(old.id);
		expect(decision.evidence.newCommentIds).not.toContain(questionId);
		expect(decision.evidence.newCommentIds).not.toContain(firstReply);
		expect(decision.evidence.filtered.ownSentIds).toEqual([questionId]);
		expect(decision.evidence.filtered.alreadyProcessedIds).toEqual([old.id]);
		expect(decision.evidence.ownership).toMatchObject({
			existingLeaseUsed: true,
			attempt: null,
		});
		expect(decision.evidence.lease.mine).not.toBeNull();
		const after = client.exportState();
		expect(after.lastSuccessfulCommentCursor).toBe(secondReply);
		expect(after.work.sessionId).toBe(workBeforeDeletion.sessionId);
		expect(after.work.leaseId).toBe(workBeforeDeletion.leaseId);
		expect(after.work.startEvents).toHaveLength(1);
		expect(harness.toolCalls.filter((call) => call.name === "start_work")).toHaveLength(1);
		await client.closeSubscription();
	});

	it("treats a deletion during history paging as unstable and keeps progress at the last success", async () => {
		const other = await seedOtherAgent(f);
		const { client, harness } = makeClient(f, {}, { random: () => 0.5 });
		const { commentId: questionId } = await client.askQuestion(
			"Question before concurrent deletion"
		);
		await client.subscribe();
		await client.closeSubscription();
		const replies = await seedManyReplies(f, 101, () => other.userId);
		const deletedId = replies[10];
		let deleted = false;
		harness.hooks.afterTool = async (name, args) => {
			if (deleted || name !== "list_comments" || args.cursor !== undefined) return;
			deleted = true;
			await env.DB.prepare("DELETE FROM issue_comments WHERE id = ?").bind(deletedId).run();
		};
		const before = client.exportState();
		expect(before.processedCommentIds).toEqual([questionId]);

		const unstable = (await client.reconnect()).decision;
		expect(unstable.kind).toBe("wait");
		expect(unstable.reason).toBe("history_scan_unstable");
		expect(unstable.evidence.scan).toMatchObject({
			required: true,
			status: "unstable",
			reason: "total_changed",
			pages: 2,
		});
		expect(unstable.evidence.scan.detail).toMatchObject({
			expectedTotal: 102,
			observedTotal: 101,
		});
		expect(unstable.evidence.newCommentIds).toEqual([]);
		expect(unstable.evidence.retry).toMatchObject({
			attempt: 1,
			retryAllowed: true,
			delayMs: 500,
		});
		expect(unstable.evidence.nextCheckAt).toBe(unstable.at + 500);
		const afterUnstable = client.exportState();
		expect(afterUnstable.lastSuccessfulCommentCursor).toBe(before.lastSuccessfulCommentCursor);
		expect(afterUnstable.lastSuccessfulReadAt).toBe(before.lastSuccessfulReadAt);
		expect(afterUnstable.processedCommentIds).toEqual(before.processedCommentIds);
		expect(afterUnstable.work.started).toBe(false);
		expect(afterUnstable.lastScanAttempt).toMatchObject({
			status: "unstable",
			reason: "total_changed",
			pages: 2,
			total: 102,
		});
		expect(harness.toolCallNames()).not.toContain("start_work");

		// Retry with stable history: the deleted reply is gone and the other 100 are found once.
		const retry = await client.reconcile("retry");
		expect(retry.kind).toBe("continue");
		expect(retry.reason).toBe("work_started_re_evaluate");
		expect(retry.evidence.scan).toMatchObject({ status: "complete", pages: 3, total: 101 });
		expect(retry.evidence.newCommentIds).toHaveLength(100);
		expect(new Set(retry.evidence.newCommentIds)).toEqual(
			new Set(replies.filter((id) => id !== deletedId))
		);
		expect(retry.evidence.newCommentIds).not.toContain(deletedId);
		const afterRetry = client.exportState();
		expect(afterRetry.work.startEvents).toHaveLength(1);
		expect(afterRetry.lastSuccessfulCommentCursor).toBe(replies[replies.length - 1]);
		expect(afterRetry.consecutiveFailures).toBe(0);
		await client.closeSubscription();
	});

	it("treats a truncated page without next and an interrupted page read as incomplete, keeping the last success until a stable retry", async () => {
		const other = await seedOtherAgent(f);
		const { client, harness } = makeClient(f, {}, { random: () => 0.5 });
		const { commentId: questionId } = await client.askQuestion("Question before interrupted scan");
		await client.subscribe();
		await client.closeSubscription();
		const replies = await seedManyReplies(f, 101, () => other.userId);
		const before = client.exportState();
		expect(before.processedCommentIds).toEqual([questionId]);

		let mode: "truncate" | "interrupt" | "stable" = "truncate";
		harness.hooks.transformToolResult = (name, args, result) => {
			if (mode === "truncate" && name === "list_comments" && args.cursor === undefined) {
				mode = "interrupt";
				// Simulates a response cap that dropped `next` while keeping truncated: true.
				return { items: result.items, total: result.total, truncated: true };
			}
			return undefined;
		};
		harness.hooks.beforeTool = async (name, args) => {
			if (mode === "interrupt" && name === "list_comments" && args.cursor !== undefined) {
				mode = "stable";
				throw new McpClientError("transient", "simulated interruption between history pages");
			}
		};

		const truncated = (await client.reconnect()).decision;
		expect(truncated.kind).toBe("wait");
		expect(truncated.reason).toBe("history_scan_incomplete");
		expect(truncated.evidence.scan).toMatchObject({
			status: "incomplete",
			reason: "truncated_page_without_next",
			pages: 1,
		});
		expect(truncated.evidence.newCommentIds).toEqual([]);
		expect(truncated.evidence.retry).toMatchObject({
			attempt: 1,
			retryAllowed: true,
			delayMs: 500,
		});
		expect(client.exportState().lastSuccessfulCommentCursor).toBe(
			before.lastSuccessfulCommentCursor
		);
		expect(client.exportState().lastSuccessfulReadAt).toBe(before.lastSuccessfulReadAt);
		expect(client.exportState().processedCommentIds).toEqual(before.processedCommentIds);
		expect(client.exportState().work.started).toBe(false);

		const interrupted = (await client.reconnect()).decision;
		expect(interrupted.kind).toBe("wait");
		expect(interrupted.reason).toBe("history_scan_incomplete");
		expect(interrupted.evidence.scan).toMatchObject({
			status: "incomplete",
			reason: "scan_request_failed",
			// page 1 completed; the interrupted page-2 request is not counted as a page.
			pages: 1,
		});
		expect(interrupted.evidence.scan.error).toMatchObject({ kind: "transient" });
		expect(interrupted.evidence.retry).toMatchObject({
			attempt: 2,
			retryAllowed: true,
			delayMs: 1000,
		});
		expect(client.exportState().lastSuccessfulCommentCursor).toBe(
			before.lastSuccessfulCommentCursor
		);
		expect(client.exportState().processedCommentIds).toEqual(before.processedCommentIds);
		expect(client.exportState().work.started).toBe(false);
		expect(harness.toolCallNames()).not.toContain("start_work");

		const stable = (await client.reconnect()).decision;
		expect(stable.kind).toBe("continue");
		expect(stable.reason).toBe("work_started_re_evaluate");
		expect(stable.evidence.scan).toMatchObject({ status: "complete", pages: 3, total: 102 });
		expect(stable.evidence.newCommentIds).toHaveLength(101);
		expect(new Set(stable.evidence.newCommentIds)).toEqual(new Set(replies));
		expect(stable.evidence.retry).toMatchObject({ attempt: 0, retryAllowed: true });
		expect(client.exportState().work.startEvents).toHaveLength(1);
		expect(client.exportState().consecutiveFailures).toBe(0);
		const next = await client.reconcile("retry-after-success");
		expect(next.evidence.newCommentIds).toEqual([]);
		expect(client.exportState().work.startEvents).toHaveLength(1);
		await client.closeSubscription();
	});

	it("detects reassignment when the issue updated_at timestamp is unchanged and does not start work", async () => {
		const other = await seedOtherAgent(f);
		const sameSecond = 1_700_000_000;
		await setIssueAssignees(f, [f.userId], sameSecond);
		const { client, harness } = makeClient(f);
		const { commentId: questionId } = await client.askQuestion(
			"Question before same-second reassignment"
		);
		const connected = await client.subscribe();
		expect(connected.decision.evidence.assignment).toMatchObject({
			viewerAssigned: true,
			assigneeIds: [f.userId],
			updatedAt: sameSecond,
		});
		await client.closeSubscription();

		const replyId = await humanReply(f, "Reply before same-second reassignment");
		await setIssueAssignees(f, [other.userId], sameSecond);
		const issueRow = await env.DB.prepare("SELECT updated_at FROM issues WHERE id = ?")
			.bind(f.issueId)
			.first<{ updated_at: number }>();
		expect(issueRow?.updated_at).toBe(sameSecond);

		const decision = (await client.reconnect()).decision;
		expect(decision.kind).toBe("stop");
		expect(decision.reason).toBe("not_assigned");
		expect(decision.evidence.assignment).toMatchObject({
			checked: true,
			viewerAssigned: false,
			assigneeIds: [other.userId],
			updatedAt: sameSecond,
		});
		expect(decision.evidence.newCommentIds).toEqual([replyId]);
		expect(decision.evidence.newCommentIds).not.toContain(questionId);
		expect(client.workStarted).toBe(false);
		expect(client.exportState().work.startEvents).toEqual([]);
		expect(harness.toolCallNames()).not.toContain("start_work");
		await client.closeSubscription();
	});

	it("does not start work when another agent already holds the live lease", async () => {
		const other = await seedOtherAgent(f);
		const { client, harness } = makeClient(f);
		const { commentId: questionId } = await client.askQuestion(
			"Question while another agent works"
		);
		await client.subscribe();
		await client.closeSubscription();
		const replyId = await humanReply(f, "Reply while another agent holds the lease");
		const otherWork = await startWorkAs(f, other);
		const decision = (await client.reconnect()).decision;
		expect(decision.kind).toBe("wait");
		expect(decision.reason).toBe("lease_held_by_another");
		expect(decision.evidence.assignment.viewerAssigned).toBe(true);
		expect(decision.evidence.lease).toMatchObject({
			checked: true,
			heldByAnother: true,
			mine: null,
		});
		expect(decision.evidence.lease.live[0]).toMatchObject({
			agentSessionId: otherWork.sessionId,
		});
		expect(decision.evidence.ownership.attempt).toBeNull();
		expect(decision.evidence.newCommentIds).toEqual([replyId]);
		expect(decision.evidence.retry).toMatchObject({
			retryAllowed: true,
			fallback: "wait_for_lease",
			delayMs: null,
		});
		expect(client.workStarted).toBe(false);
		expect(client.exportState().work.startEvents).toEqual([]);
		expect(client.exportState().lastSuccessfulCommentCursor).toBe(questionId);
		expect(harness.toolCallNames()).not.toContain("start_work");

		// Retry while the lease is still held surfaces the same unseen reply again.
		const retry = await client.reconcile("retry");
		expect(retry.kind).toBe("wait");
		expect(retry.reason).toBe("lease_held_by_another");
		expect(retry.evidence.newCommentIds).toEqual([replyId]);
		expect(harness.toolCallNames()).not.toContain("start_work");
		await client.closeSubscription();
	});

	it("reports a rejected ownership attempt and never starts work when another agent claims the lease mid-reconcile", async () => {
		const other = await seedOtherAgent(f);
		const { client, harness } = makeClient(f);
		const { commentId: questionId } = await client.askQuestion("Question before a claim race");
		await client.subscribe();
		await client.closeSubscription();
		const replyId = await humanReply(f, "Reply before a claim race");
		let otherWork: { sessionId: string; leaseId: string } | null = null;
		harness.hooks.beforeTool = async (name) => {
			if (name === "start_work" && otherWork === null) {
				otherWork = await startWorkAs(f, other);
			}
		};
		const decision = (await client.reconnect()).decision;
		expect(otherWork).not.toBeNull();
		expect(decision.kind).toBe("wait");
		expect(decision.reason).toBe("ownership_rejected");
		expect(decision.evidence.ownership.attempt).toMatchObject({
			tool: "start_work",
			ok: false,
		});
		expect(decision.evidence.ownership.attempt?.error).toMatchObject({ kind: "conflict" });
		expect(decision.evidence.ownership.workStartedBefore).toBe(false);
		expect(decision.evidence.ownership.workStartedAfter).toBe(false);
		expect(decision.evidence.newCommentIds).toEqual([replyId]);
		expect(decision.evidence.retry).toMatchObject({
			retryAllowed: true,
			fallback: "wait_for_lease",
			delayMs: null,
		});
		expect(client.workStarted).toBe(false);
		expect(client.exportState().work.startEvents).toEqual([]);
		expect(client.exportState().work.sessionId).toBeNull();
		expect(client.exportState().lastSuccessfulCommentCursor).toBe(questionId);
		const activeLeases = await env.DB.prepare(
			"SELECT id, agent_session_id FROM issue_leases WHERE issue_id = ? AND released_at IS NULL"
		)
			.bind(f.issueId)
			.all<{ id: string; agent_session_id: string }>();
		expect(activeLeases.results).toEqual([
			{ id: otherWork!.leaseId, agent_session_id: otherWork!.sessionId },
		]);
		const clientSessions = await env.DB.prepare(
			"SELECT id FROM agent_sessions WHERE workspace_id = ? AND name = ?"
		)
			.bind(f.workspaceId, "reference-client")
			.all<{ id: string }>();
		expect(clientSessions.results).toEqual([]);

		const startsBefore = harness.toolCalls.filter((call) => call.name === "start_work").length;
		const retry = await client.reconcile("retry");
		expect(retry.kind).toBe("wait");
		expect(retry.reason).toBe("lease_held_by_another");
		expect(retry.evidence.newCommentIds).toEqual([replyId]);
		expect(harness.toolCalls.filter((call) => call.name === "start_work").length).toBe(
			startsBefore
		);
		await client.closeSubscription();
	});

	it("does not renew its lease or heartbeat while reading, listening, or waiting", async () => {
		const { client, harness } = makeClient(f, { useRealSubscription: true });
		const { commentId: questionId } = await client.askQuestion("Question before waiting");
		await client.subscribe();
		await client.closeSubscription();
		const replyId = await humanReply(f, "Reply that starts the work session");
		const started = (await client.reconnect()).decision;
		expect(started.kind).toBe("continue");
		expect(client.workStarted).toBe(true);
		await client.closeSubscription();
		const state = client.exportState();
		const sessionId = state.work.sessionId!;
		const leaseId = state.work.leaseId!;
		const before = await readSessionAndLease(sessionId, leaseId);
		expect(before.session?.status).toBe("active");
		expect(before.lease?.released_at).toBeNull();

		// A real listen stream plus its fresh read does not touch heartbeat or lease.
		const listening = await client.reconnect();
		expect(listening.acceptedUris).toEqual([issueUri(f), commentsUri(f)]);
		expect(listening.decision.kind).toBe("wait");
		expect(listening.decision.reason).toBe("awaiting_reply");
		await client.closeSubscription();
		expect(await readSessionAndLease(sessionId, leaseId)).toEqual(before);

		// Duplicate notifications while waiting neither renew the lease nor start a second item.
		await new Promise((resolve) => setTimeout(resolve, 1100));
		client.notify(commentsUri(f));
		const duplicate = await client.reconcile("notification");
		expect(duplicate.kind).toBe("wait");
		expect(duplicate.reason).toBe("awaiting_reply");
		expect(duplicate.evidence.newCommentIds).toEqual([]);
		expect(await readSessionAndLease(sessionId, leaseId)).toEqual(before);
		const afterWait = client.exportState();
		expect(afterWait.work.startEvents).toHaveLength(1);
		expect(afterWait.processedCommentIds).toEqual(expect.arrayContaining([questionId, replyId]));
		expect(harness.toolCalls.filter((call) => call.name === "start_work")).toHaveLength(1);
		expect(harness.toolCallNames()).not.toContain("claim_issue");
		expect(harness.toolCallNames()).not.toContain("heartbeat_agent");
		expect(afterWait.work.sessionId).toBe(sessionId);
		expect(afterWait.work.leaseId).toBe(leaseId);
	});

	it("does not trust a stale lease and reclaims ownership atomically after the session expires", async () => {
		const { client, harness } = makeClient(f);
		await client.askQuestion("Question before session expiry");
		await client.subscribe();
		await client.closeSubscription();
		const firstReplyId = await humanReply(f, "Reply that starts the session that will expire");
		const first = (await client.reconnect()).decision;
		expect(first.kind).toBe("continue");
		expect(first.evidence.ownership.attempt).toMatchObject({ tool: "start_work", ok: true });
		await client.closeSubscription();
		const before = client.exportState();
		const oldSessionId = before.work.sessionId!;
		const oldLeaseId = before.work.leaseId!;
		const staleHeartbeat = Math.floor(Date.now() / 1000) - SESSION_TTL_SECONDS - 60;
		await env.DB.prepare("UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?")
			.bind(staleHeartbeat, oldSessionId)
			.run();

		// No new reply: the client notices its lease is no longer live but does not start work.
		const noReply = await client.reconcile("wait-after-expiry");
		expect(noReply.kind).toBe("wait");
		expect(noReply.reason).toBe("awaiting_reply");
		expect(noReply.evidence.lease).toMatchObject({
			checked: true,
			mine: null,
			heldByAnother: false,
		});
		expect(noReply.evidence.lease.live).toEqual([]);
		expect(client.exportState().work.startEvents).toHaveLength(1);

		// A reply arrives; live ownership is re-checked and re-acquired atomically.
		const secondReplyId = await humanReply(f, "Reply after the session expired");
		const recovered = await client.reconcile("notification");
		expect(recovered.kind).toBe("continue");
		expect(recovered.reason).toBe("ownership_reclaimed_re_evaluate");
		expect(recovered.evidence.lease.live).toEqual([]);
		expect(recovered.evidence.ownership.workStartedBefore).toBe(true);
		expect(recovered.evidence.ownership.attempt).toMatchObject({
			tool: "start_work",
			ok: true,
		});
		expect(recovered.evidence.newCommentIds).toEqual([secondReplyId]);
		const after = client.exportState();
		expect(after.work.sessionId).not.toBe(oldSessionId);
		expect(after.work.leaseId).not.toBe(oldLeaseId);
		expect(after.work.startEvents).toHaveLength(2);
		expect(after.work.startEvents[1]).toMatchObject({
			cause: "expired_session",
			tool: "start_work",
		});
		expect(after.work.resumeEvents).toHaveLength(1);
		expect(after.work.resumeEvents[0]).toMatchObject({
			kind: "reclaimed_after_ownership_lost",
			sessionId: after.work.sessionId,
			leaseId: after.work.leaseId,
		});
		expect(after.processedCommentIds).toEqual(
			expect.arrayContaining([firstReplyId, secondReplyId])
		);
		expect(after.lastSuccessfulCommentCursor).toBe(secondReplyId);
		const oldLease = await env.DB.prepare(
			"SELECT released_at, release_reason FROM issue_leases WHERE id = ?"
		)
			.bind(oldLeaseId)
			.first<{ released_at: number | null; release_reason: string | null }>();
		expect(oldLease?.released_at).not.toBeNull();
		expect(oldLease?.release_reason).toBe("expired");
		const newLease = await env.DB.prepare(
			"SELECT agent_session_id, released_at FROM issue_leases WHERE id = ?"
		)
			.bind(after.work.leaseId)
			.first<{ agent_session_id: string; released_at: number | null }>();
		expect(newLease).toEqual({
			agent_session_id: after.work.sessionId,
			released_at: null,
		});
		const newSession = await env.DB.prepare(
			"SELECT status, last_heartbeat_at FROM agent_sessions WHERE id = ?"
		)
			.bind(after.work.sessionId)
			.first<{ status: string; last_heartbeat_at: number }>();
		expect(newSession?.status).toBe("active");
		expect(newSession?.last_heartbeat_at).toBeGreaterThan(
			Math.floor(Date.now() / 1000) - SESSION_TTL_SECONDS
		);

		// The new ownership is live; a duplicate notification does not add a third start.
		client.notify(commentsUri(f));
		const duplicate = await client.reconcile("notification");
		expect(duplicate.evidence.newCommentIds).toEqual([]);
		expect(client.exportState().work.startEvents).toHaveLength(2);
		expect(client.exportState().work.resumeEvents).toHaveLength(1);
		expect(harness.toolCalls.filter((call) => call.name === "start_work")).toHaveLength(2);
		await client.closeSubscription();
	});

	it("does not continue on a stale lease after another agent takes over", async () => {
		const other = await seedOtherAgent(f);
		const { client, harness } = makeClient(f);
		await client.askQuestion("Question before takeover");
		await client.subscribe();
		await client.closeSubscription();
		const firstReplyId = await humanReply(
			f,
			"Reply that starts the session that will be taken over"
		);
		const first = (await client.reconnect()).decision;
		expect(first.kind).toBe("continue");
		await client.closeSubscription();
		const oldState = client.exportState();
		const oldSessionId = oldState.work.sessionId!;
		const oldLeaseId = oldState.work.leaseId!;
		await env.DB.prepare("UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?")
			.bind(Math.floor(Date.now() / 1000) - SESSION_TTL_SECONDS - 60, oldSessionId)
			.run();
		const otherWork = await startWorkAs(f, other);
		expect(otherWork.sessionId).not.toBe(oldSessionId);
		const secondReplyId = await humanReply(f, "Reply after another agent took over");

		const decision = (await client.reconnect()).decision;
		expect(decision.kind).toBe("wait");
		expect(decision.reason).toBe("lease_held_by_another");
		expect(decision.evidence.lease.mine).toBeNull();
		expect(decision.evidence.lease.live[0]).toMatchObject({
			agentSessionId: otherWork.sessionId,
		});
		expect(decision.evidence.ownership.attempt).toBeNull();
		expect(decision.evidence.ownership.workStartedBefore).toBe(true);
		expect(decision.evidence.newCommentIds).toEqual([secondReplyId]);
		expect(decision.evidence.newCommentIds).not.toContain(firstReplyId);
		const stateAfter = client.exportState();
		expect(stateAfter.work.sessionId).toBe(oldSessionId);
		expect(stateAfter.work.leaseId).toBe(oldLeaseId);
		expect(stateAfter.work.startEvents).toHaveLength(1);
		expect(stateAfter.work.resumeEvents).toHaveLength(0);
		expect(stateAfter.lastSuccessfulCommentCursor).toBe(firstReplyId);
		expect(harness.toolCalls.filter((call) => call.name === "start_work")).toHaveLength(1);
		const oldLease = await env.DB.prepare(
			"SELECT released_at, release_reason FROM issue_leases WHERE id = ?"
		)
			.bind(oldLeaseId)
			.first<{ released_at: number | null; release_reason: string | null }>();
		expect(oldLease?.released_at).not.toBeNull();
		expect(oldLease?.release_reason).toBe("expired");
		await client.closeSubscription();
	});

	it("restores persisted state across a restart, resumes the live lease without a second work start, and surfaces each follow-up once", async () => {
		const { client } = makeClient(f);
		const { commentId: questionId } = await client.askQuestion("Question before restart");
		await client.subscribe();
		await client.closeSubscription();
		const firstReplyId = await humanReply(f, "First reply before restart");
		const first = (await client.reconnect()).decision;
		expect(first.kind).toBe("continue");
		await client.closeSubscription();
		const saved = client.serialize();
		const parsed = deserializeReferenceClientState(saved);
		expect(parsed.pendingQuestion?.commentId).toBe(questionId);
		expect(parsed.ownSentCommentIds).toEqual([questionId]);
		expect(parsed.processedCommentIds).toEqual(expect.arrayContaining([questionId, firstReplyId]));
		expect(parsed.lastSuccessfulCommentCursor).toBe(firstReplyId);
		expect(parsed.lastSuccessfulReadAt).not.toBeNull();
		expect(parsed.work.started).toBe(true);
		const sessionId = parsed.work.sessionId!;
		const leaseId = parsed.work.leaseId!;
		expect(parsed.work.startEvents).toHaveLength(1);
		expect(parsed.acceptedUris).toEqual([issueUri(f), commentsUri(f)]);
		expect(parsed.lastDecision?.kind).toBe("continue");
		expect(() =>
			deserializeReferenceClientState(JSON.stringify({ ...JSON.parse(saved), version: 2 }))
		).toThrow(/unsupported version/);
		expect(() => deserializeReferenceClientState("not json")).toThrow(/not valid JSON/);

		// A new client instance resumes from the persisted JSON state.
		const { client: restored, harness: restoredHarness } = makeClient(f, {}, { state: saved });
		expect(restored.serialize()).toBe(saved);
		const beforeWait = await readSessionAndLease(sessionId, leaseId);
		const resumed = await restored.reconcile("restart");
		expect(resumed.kind).toBe("wait");
		expect(resumed.reason).toBe("awaiting_reply");
		expect(resumed.evidence.ownership).toMatchObject({
			workStartedBefore: true,
			existingLeaseUsed: true,
			attempt: null,
		});
		expect(resumed.evidence.lease.mine).toMatchObject({ agentSessionId: sessionId });
		expect(restored.exportState().work.resumeEvents).toHaveLength(1);
		expect(restored.exportState().work.resumeEvents[0]).toMatchObject({
			kind: "restored_live_lease",
			sessionId,
			leaseId,
		});
		expect(restored.exportState().work.startEvents).toHaveLength(1);
		expect(restoredHarness.toolCallNames()).not.toContain("start_work");
		expect(await readSessionAndLease(sessionId, leaseId)).toEqual(beforeWait);

		// A second follow-up after restart is surfaced once through the resumed lease.
		const secondReplyId = await humanReply(f, "Second reply after restart");
		const second = (await restored.reconnect()).decision;
		expect(second.kind).toBe("continue");
		expect(second.reason).toBe("new_comments_re_evaluate");
		expect(second.evidence.newCommentIds).toEqual([secondReplyId]);
		expect(second.evidence.ownership).toMatchObject({
			existingLeaseUsed: true,
			attempt: null,
		});
		expect(restored.exportState().work.startEvents).toHaveLength(1);
		expect(restored.exportState().work.resumeEvents).toHaveLength(1);
		expect(restored.exportState().lastSuccessfulCommentCursor).toBe(secondReplyId);
		expect(restoredHarness.toolCallNames()).not.toContain("start_work");
		await restored.closeSubscription();

		// Duplicate notifications after restart add neither a work start nor a resume event.
		restored.notify(commentsUri(f));
		const duplicate = await restored.reconcile("notification");
		expect(duplicate.kind).toBe("wait");
		expect(duplicate.reason).toBe("awaiting_reply");
		expect(duplicate.evidence.newCommentIds).toEqual([]);
		expect(restored.exportState().work.startEvents).toHaveLength(1);
		expect(restored.exportState().work.resumeEvents).toHaveLength(1);
		expect(restoredHarness.toolCallNames()).not.toContain("start_work");
		expect(await readSessionAndLease(sessionId, leaseId)).toEqual(beforeWait);
	});

	it("requires a fresh read after ack and falls back to a 60s polling tick with a documented read cost", async () => {
		let nowMs = 1_800_000_000_000;
		env.WORKSPACE_HUB = undefined;
		const hooks: ReferenceClientHarnessHooks = { useRealSubscription: true };
		const { client, harness } = makeClient(f, hooks, { now: () => nowMs });
		await client.askQuestion("Question before polling fallback");
		const connected = await client.subscribe();
		expect(connected.acceptedUris).toEqual([]);
		expect(connected.session).toBeNull();
		expect(client.exportState().subscriptionMode).toBe("polling");
		expect(connected.decision.kind).toBe("wait");
		expect(connected.decision.reason).toBe("awaiting_reply");
		expect(connected.decision.evidence.subscription).toMatchObject({
			mode: "polling",
			acceptedUris: [],
			freshReadAfterAck: true,
		});
		expect(connected.decision.evidence.polling).toMatchObject({
			intervalMs: 60_000,
			maxSilentLossMs: 60_000,
		});
		expect(connected.decision.evidence.polling.readCost.totalMcpCallsWithoutScan).toBe(3);
		expect(connected.decision.evidence.nextCheckAt).toBe(nowMs + 60_000);
		expect(client.pollingPolicy()).toMatchObject({
			intervalMs: 60_000,
			maxSilentLossMs: 60_000,
			nextCheckAt: nowMs + 60_000,
		});
		const subscribeIndex = harness.events.indexOf("subscribe");
		expect(harness.events.slice(subscribeIndex, subscribeIndex + 5)).toEqual([
			"subscribe",
			"ack:0",
			"close",
			`read:${issueUri(f)}`,
			`read:${commentsUri(f)}`,
		]);
		expect(harness.events[subscribeIndex + 5]).toBe("tool:list_issue_leases");

		// One empty periodic recheck costs exactly 3 MCP calls.
		nowMs += 60_000;
		const beforeEmptyTick = harness.mcpCallCount();
		const emptyTick = await client.pollTick();
		expect(emptyTick.kind).toBe("wait");
		expect(emptyTick.reason).toBe("awaiting_reply");
		expect(emptyTick.evidence.reads).toMatchObject({
			issueResource: 1,
			commentsResource: 1,
			leases: 1,
			historyScanPages: 0,
			ownershipCalls: 0,
			totalMcpCalls: 3,
		});
		expect(harness.mcpCallCount() - beforeEmptyTick).toBe(3);
		expect(emptyTick.evidence.nextCheckAt).toBe(nowMs + 60_000);

		// A reply is found by the same reconciliation on the next timer tick.
		const replyId = await humanReply(f, "Reply found by polling");
		nowMs += 60_000;
		const beforeReplyTick = harness.mcpCallCount();
		const replyTick = await client.pollTick();
		expect(replyTick.kind).toBe("continue");
		expect(replyTick.reason).toBe("work_started_re_evaluate");
		expect(replyTick.evidence.newCommentIds).toEqual([replyId]);
		expect(replyTick.evidence.ownership.attempt).toMatchObject({
			tool: "start_work",
			ok: true,
		});
		// 3 reads + start_work + the post-claim issue/lease revalidation (2 reads).
		expect(harness.mcpCallCount() - beforeReplyTick).toBe(6);
		expect(replyTick.evidence.subscription.mode).toBe("polling");
		expect(client.workStarted).toBe(true);
		await client.closeSubscription();
	});

	it("backs off with full jitter on transient failures and stops without retrying on authorization denial", async () => {
		let nowMs = 1_900_000_000_000;
		const { client, harness } = makeClient(f, {}, { random: () => 0.5, now: () => nowMs });
		await client.askQuestion("Question before transient failures");
		await client.subscribe();
		await client.closeSubscription();
		const before = client.exportState();
		let failures = 0;
		harness.hooks.failReadResource = (uri) => {
			if (uri !== commentsUri(f) || failures >= 2) return null;
			failures++;
			return new McpClientError("transient", "simulated network drop");
		};

		const firstFailure = await client.reconcile("transient-1");
		expect(firstFailure.kind).toBe("wait");
		expect(firstFailure.reason).toBe("transient_failure");
		expect(firstFailure.evidence.error).toMatchObject({ kind: "transient" });
		expect(firstFailure.evidence.retry).toMatchObject({
			attempt: 1,
			retryAllowed: true,
			delayMs: 500,
		});
		expect(firstFailure.evidence.nextCheckAt).toBe(firstFailure.at + 500);
		expect(client.exportState().lastSuccessfulReadAt).toBe(before.lastSuccessfulReadAt);
		expect(client.exportState().lastSuccessfulCommentCursor).toBe(
			before.lastSuccessfulCommentCursor
		);

		const secondFailure = await client.reconcile("transient-2");
		expect(secondFailure.evidence.retry).toMatchObject({
			attempt: 2,
			retryAllowed: true,
			delayMs: 1000,
		});
		expect(client.exportState().consecutiveFailures).toBe(2);
		expect(client.exportState().lastSuccessfulReadAt).toBe(before.lastSuccessfulReadAt);

		nowMs += 10_000;
		const recovered = await client.reconcile("recovered");
		expect(recovered.kind).toBe("wait");
		expect(recovered.reason).toBe("awaiting_reply");
		expect(recovered.evidence.retry.attempt).toBe(0);
		expect(client.exportState().consecutiveFailures).toBe(0);
		expect(client.exportState().lastSuccessfulReadAt).not.toBe(before.lastSuccessfulReadAt);

		expect(fullJitterBackoff(1, { baseMs: 1000, maxMs: 60_000 }, () => 0)).toBe(0);
		expect(fullJitterBackoff(1, { baseMs: 1000, maxMs: 60_000 }, () => 0.999)).toBeLessThan(1000);
		expect(fullJitterBackoff(20, { baseMs: 1000, maxMs: 60_000 }, () => 0.999)).toBeLessThan(
			60_000
		);

		// A read-scope-less token gets 403 and the client stops; it does not loop.
		const state = client.serialize();
		const restrictedToken = await seedToken(f.workspaceId, f.userId, { scopes: [] });
		const { client: restrictedClient, harness: restrictedHarness } = makeClient(
			f,
			{},
			{ state, token: restrictedToken }
		);
		const forbidden = await restrictedClient.reconcile("forbidden");
		expect(forbidden.kind).toBe("stop");
		expect(forbidden.reason).toBe("authorization_denied");
		expect(forbidden.evidence.error).toMatchObject({ kind: "forbidden", status: 403 });
		expect(forbidden.evidence.retry).toMatchObject({
			retryAllowed: false,
			fallback: "reauthenticate_then_stop",
			delayMs: null,
		});
		expect(forbidden.evidence.nextCheckAt).toBeNull();
		expect(restrictedHarness.toolCallNames()).not.toContain("start_work");

		// A revoked token gets 401 and also stops with no retry loop.
		await env.DB.prepare("DELETE FROM api_tokens WHERE workspace_id = ?").bind(f.workspaceId).run();
		const unauthorized = await client.reconcile("unauthorized");
		expect(unauthorized.kind).toBe("stop");
		expect(unauthorized.reason).toBe("authorization_denied");
		expect(unauthorized.evidence.error).toMatchObject({
			kind: "unauthorized",
			status: 401,
		});
		expect(unauthorized.evidence.retry).toMatchObject({
			retryAllowed: false,
			fallback: "reauthenticate_then_stop",
		});
		expect(harness.toolCallNames()).not.toContain("start_work");
	});

	it("marks a notification arriving during a read dirty and re-reads instead of losing it", async () => {
		const hooks: ReferenceClientHarnessHooks = {};
		let client!: ReferenceClient;
		let replyId: string | null = null;
		let armed = true;
		const { client: created, harness } = makeClient(f, hooks, { random: () => 0.5 });
		client = created;
		await client.askQuestion("Question before an in-flight notification");
		await client.subscribe();
		await client.closeSubscription();
		hooks.afterReadResource = async (uri) => {
			if (!armed || uri !== commentsUri(f)) return;
			armed = false;
			replyId = await humanReply(f, "Reply delivered while the read was in flight");
			client.notify(commentsUri(f));
		};
		const logBefore = client.decisionLog.length;
		const decision = await client.reconcile("manual");
		const passes = client.decisionLog.slice(logBefore);
		expect(passes).toHaveLength(2);
		expect(passes[0].evidence.reconcile).toMatchObject({ trigger: "manual", pass: 1 });
		expect(passes[0].evidence.newCommentIds).toEqual([]);
		expect(passes[1].evidence.reconcile).toMatchObject({
			trigger: "notification",
			pass: 2,
		});
		expect(passes[1].evidence.newCommentIds).toEqual([replyId]);
		expect(decision).toBe(passes[1]);
		expect(decision.kind).toBe("continue");
		expect(decision.reason).toBe("work_started_re_evaluate");
		expect(decision.evidence.reconcile.pass).toBe(2);
		expect(decision.evidence.notification.coalescedPasses).toBe(1);
		expect(client.workStarted).toBe(true);
		expect(client.exportState().work.startEvents).toHaveLength(1);
		expect(client.exportState().lastSuccessfulCommentCursor).toBe(replyId);
		client.notify(commentsUri(f));
		const duplicate = await client.reconcile("notification");
		expect(duplicate.evidence.newCommentIds).toEqual([]);
		expect(client.exportState().work.startEvents).toHaveLength(1);
		expect(harness.toolCalls.filter((call) => call.name === "start_work")).toHaveLength(1);
		await client.closeSubscription();
	});

	it("releases ownership and stops when the issue is reassigned between the read and start_work", async () => {
		const other = await seedOtherAgent(f);
		const { client, harness } = makeClient(f);
		await client.askQuestion("Question before a reassignment race");
		await client.subscribe();
		await client.closeSubscription();
		const replyId = await humanReply(f, "Reply before a reassignment race");
		let reassigned = false;
		harness.hooks.beforeTool = async (name) => {
			if (name !== "start_work" || reassigned) return;
			reassigned = true;
			await reassignAs(f, other, other.userId);
		};

		const decision = await client.reconcile("reassign-race");
		expect(reassigned).toBe(true);
		expect(decision.kind).toBe("stop");
		expect(decision.reason).toBe("not_assigned");
		expect(decision.evidence.newCommentIds).toEqual([replyId]);
		expect(decision.evidence.ownership.attempt).toMatchObject({ tool: "start_work", ok: true });
		expect(decision.evidence.ownership.revalidation).toMatchObject({
			checked: true,
			ok: false,
			reason: "not_assigned",
			expectedLeaseLive: true,
			assignment: { viewerAssigned: false, assigneeIds: [other.userId], closed: false },
		});
		expect(decision.evidence.ownership.cleanup).toMatchObject({
			reason: "not_assigned",
			released: true,
			attempts: [{ tool: "finish_work", ok: true, error: null }],
		});
		expect(decision.evidence.ownership.workStartedBefore).toBe(false);
		expect(decision.evidence.ownership.workStartedAfter).toBe(false);
		const state = client.exportState();
		expect(state.work.started).toBe(false);
		expect(state.work.sessionId).toBeNull();
		expect(state.work.leaseId).toBeNull();
		expect(state.work.startEvents).toHaveLength(1);
		expect(state.work.releaseEvents).toHaveLength(1);
		expect(state.work.releaseEvents[0]).toMatchObject({
			tool: "finish_work",
			reason: "not_assigned",
			ok: true,
		});
		// Persistent outcome: the session start_work created is ended and its lease released.
		expect(await activeLeaseRows(f)).toEqual([]);
		const sessions = await referenceSessions(f);
		expect(sessions).toHaveLength(1);
		expect(sessions[0].status).toBe("ended");
		expect(harness.toolCallNames()).toContain("finish_work");
		// B can now claim the issue.
		const bWork = await startWorkAs(f, other);
		expect(await activeLeaseRows(f)).toEqual([
			{ id: bWork.leaseId, agent_session_id: bWork.sessionId },
		]);
	});

	it("releases ownership and stops when the issue closes between the read and start_work", async () => {
		const withdrawn = await seedTaskStatus(f.workspaceId, {
			key: "withdrawn",
			name: "Withdrawn",
			category: "cancelled",
			position: 20,
		});
		const { client, harness } = makeClient(f);
		await client.askQuestion("Question before a closure race");
		await client.subscribe();
		await client.closeSubscription();
		const replyId = await humanReply(f, "Reply before a closure race");
		let closed = false;
		harness.hooks.beforeTool = async (name) => {
			if (name !== "start_work" || closed) return;
			closed = true;
			await setIssueStatus(f, withdrawn);
		};

		const decision = await client.reconcile("closed-race");
		expect(closed).toBe(true);
		expect(decision.kind).toBe("stop");
		expect(decision.reason).toBe("issue_closed");
		expect(decision.evidence.newCommentIds).toEqual([replyId]);
		expect(decision.evidence.ownership.attempt).toMatchObject({ tool: "start_work", ok: true });
		expect(decision.evidence.ownership.revalidation).toMatchObject({
			checked: true,
			ok: false,
			reason: "issue_closed",
			expectedLeaseLive: true,
			assignment: {
				viewerAssigned: true,
				status: "withdrawn",
				statusCategory: "cancelled",
				closed: true,
			},
		});
		expect(decision.evidence.ownership.cleanup).toMatchObject({
			reason: "issue_closed",
			released: true,
		});
		expect(client.exportState().work.started).toBe(false);
		expect(client.exportState().work.releaseEvents).toHaveLength(1);
		expect(await activeLeaseRows(f)).toEqual([]);
		const sessions = await referenceSessions(f);
		expect(sessions).toHaveLength(1);
		expect(sessions[0].status).toBe("ended");
	});

	it("releases its live session and lease when reassignment produces a stop decision", async () => {
		const other = await seedOtherAgent(f);
		const { client } = makeClient(f);
		await client.askQuestion("Question before work then reassignment");
		await client.subscribe();
		await client.closeSubscription();
		const replyId = await humanReply(f, "Reply that starts a lease");
		const started = await client.reconcile("start-work");
		expect(started.kind).toBe("continue");
		expect(started.evidence.newCommentIds).toEqual([replyId]);
		expect(client.workStarted).toBe(true);
		const owned = client.exportState().work;
		expect(await activeLeaseRows(f)).toEqual([
			{ id: owned.leaseId!, agent_session_id: owned.sessionId! },
		]);

		await reassignAs(f, other, other.userId);
		const stopped = await client.reconcile("reassigned");
		expect(stopped.kind).toBe("stop");
		expect(stopped.reason).toBe("not_assigned");
		expect(stopped.evidence.ownership).toMatchObject({
			workStartedBefore: true,
			workStartedAfter: false,
			existingLeaseUsed: true,
		});
		expect(stopped.evidence.ownership.cleanup).toMatchObject({
			reason: "not_assigned",
			released: true,
			sessionId: owned.sessionId,
			leaseId: owned.leaseId,
			attempts: [{ tool: "finish_work", ok: true, error: null }],
		});
		const state = client.exportState();
		expect(state.work.started).toBe(false);
		expect(state.work.sessionId).toBeNull();
		expect(state.work.releaseEvents).toHaveLength(1);
		expect(await activeLeaseRows(f)).toEqual([]);
		expect(await referenceSessions(f)).toEqual([{ id: owned.sessionId, status: "ended" }]);
		const lease = await env.DB.prepare("SELECT released_at FROM issue_leases WHERE id = ?")
			.bind(owned.leaseId!)
			.first<{ released_at: number | null }>();
		expect(lease?.released_at).not.toBeNull();
	});

	it("falls back to end_agent when finish_work cannot release the owned session", async () => {
		const other = await seedOtherAgent(f);
		const { client, harness } = makeClient(f);
		await client.askQuestion("Question before a cleanup fallback");
		await client.subscribe();
		await client.closeSubscription();
		await humanReply(f, "Reply that starts a lease before cleanup fallback");
		const started = await client.reconcile("start-work");
		expect(started.kind).toBe("continue");
		const owned = client.exportState().work;
		let finishFailed = false;
		harness.hooks.beforeTool = async (name) => {
			if (name !== "finish_work" || finishFailed) return;
			finishFailed = true;
			throw new McpClientError("transient", "simulated finish_work failure");
		};
		await reassignAs(f, other, other.userId);
		const stopped = await client.reconcile("reassigned");
		expect(stopped.kind).toBe("stop");
		expect(stopped.reason).toBe("not_assigned");
		expect(stopped.evidence.ownership.cleanup).toMatchObject({
			released: true,
			attempts: [
				{ tool: "finish_work", ok: false, error: { kind: "transient" } },
				{ tool: "end_agent", ok: true, error: null },
			],
		});
		expect(client.exportState().work.releaseEvents[0]).toMatchObject({
			tool: "end_agent",
			ok: true,
		});
		expect(await activeLeaseRows(f)).toEqual([]);
		expect(await referenceSessions(f)).toEqual([{ id: owned.sessionId, status: "ended" }]);
	});

	it("uses the server closed flag to stop on a custom done-category status without starting work", async () => {
		const shipped = await seedTaskStatus(f.workspaceId, {
			key: "shipped",
			name: "Shipped",
			category: "done",
			position: 10,
		});
		const { client, harness } = makeClient(f);
		await client.askQuestion("Question before custom done status");
		await client.subscribe();
		await client.closeSubscription();
		const replyId = await humanReply(f, "Reply before custom done status");
		await setIssueStatus(f, shipped);

		const decision = await client.reconcile("shipped");
		expect(decision.kind).toBe("stop");
		expect(decision.reason).toBe("issue_closed");
		expect(decision.evidence.assignment).toMatchObject({
			checked: true,
			viewerAssigned: true,
			status: "shipped",
			statusCategory: "done",
			closed: true,
		});
		expect(decision.evidence.newCommentIds).toEqual([replyId]);
		expect(decision.evidence.ownership.attempt).toBeNull();
		expect(client.workStarted).toBe(false);
		expect(await activeLeaseRows(f)).toEqual([]);
		expect(await referenceSessions(f)).toEqual([]);
		expect(harness.toolCallNames()).not.toContain("start_work");
	});

	it("stops on a custom cancelled-category status without starting work", async () => {
		const withdrawn = await seedTaskStatus(f.workspaceId, {
			key: "withdrawn",
			name: "Withdrawn",
			category: "cancelled",
			position: 11,
		});
		const { client, harness } = makeClient(f);
		await client.askQuestion("Question before custom cancelled status");
		await client.subscribe();
		await client.closeSubscription();
		const replyId = await humanReply(f, "Reply before custom cancelled status");
		await setIssueStatus(f, withdrawn);

		const decision = await client.reconcile("withdrawn");
		expect(decision.kind).toBe("stop");
		expect(decision.reason).toBe("issue_closed");
		expect(decision.evidence.assignment).toMatchObject({
			status: "withdrawn",
			statusCategory: "cancelled",
			closed: true,
		});
		expect(decision.evidence.newCommentIds).toEqual([replyId]);
		expect(client.workStarted).toBe(false);
		expect(await activeLeaseRows(f)).toEqual([]);
		expect(await referenceSessions(f)).toEqual([]);
		expect(harness.toolCallNames()).not.toContain("start_work");
	});

	it("continues on an open-category custom status", async () => {
		const triaged = await seedTaskStatus(f.workspaceId, {
			key: "triaged",
			name: "Triaged",
			category: "todo",
			position: 12,
		});
		const { client } = makeClient(f);
		await client.askQuestion("Question before a custom open status");
		await client.subscribe();
		await client.closeSubscription();
		const replyId = await humanReply(f, "Reply on a custom open status");
		await setIssueStatus(f, triaged);

		const decision = await client.reconcile("triaged");
		expect(decision.kind).toBe("continue");
		expect(decision.reason).toBe("work_started_re_evaluate");
		expect(decision.evidence.assignment).toMatchObject({
			status: "triaged",
			statusCategory: "todo",
			closed: false,
		});
		expect(decision.evidence.newCommentIds).toEqual([replyId]);
		expect(decision.evidence.ownership.attempt).toMatchObject({ tool: "start_work", ok: true });
		expect(await activeLeaseRows(f)).toHaveLength(1);
	});

	it("returns the reply and work start when the first read already saw the reply and a notification arrives during it", async () => {
		const hooks: ReferenceClientHarnessHooks = {};
		const { client, harness } = makeClient(f, hooks, { random: () => 0.5 });
		await client.askQuestion("Question before reply-present ordering");
		await client.subscribe();
		await client.closeSubscription();
		const replyId = await humanReply(f, "Reply already present in the first read");
		let armed = true;
		hooks.afterReadResource = async (uri) => {
			if (!armed || uri !== commentsUri(f)) return;
			armed = false;
			client.notify(commentsUri(f));
		};
		const logBefore = client.decisionLog.length;
		const decision = await client.reconcile("manual");
		const passes = client.decisionLog.slice(logBefore);
		expect(passes).toHaveLength(2);
		expect(passes[0].kind).toBe("wait");
		expect(passes[0].reason).toBe("notification_pending");
		expect(passes[0].evidence.reconcile).toMatchObject({ pass: 1, settled: false });
		expect(passes[0].evidence.newCommentIds).toEqual([replyId]);
		expect(passes[0].evidence.ownership.attempt).toBeNull();
		expect(passes[1]).toBe(decision);
		expect(decision.kind).toBe("continue");
		expect(decision.reason).toBe("work_started_re_evaluate");
		expect(decision.evidence.reconcile).toMatchObject({ pass: 2, settled: true });
		expect(decision.evidence.newCommentIds).toEqual([replyId]);
		expect(decision.evidence.ownership.attempt).toMatchObject({ tool: "start_work", ok: true });
		expect(client.workStarted).toBe(true);
		expect(client.exportState().work.startEvents).toHaveLength(1);
		expect(client.exportState().lastSuccessfulCommentCursor).toBe(replyId);
		expect(harness.toolCalls.filter((call) => call.name === "start_work")).toHaveLength(1);
		await client.closeSubscription();
	});

	it("stops and leaves no lease when reassignment is notified during the read", async () => {
		const other = await seedOtherAgent(f);
		const hooks: ReferenceClientHarnessHooks = {};
		const { client, harness } = makeClient(f, hooks, { random: () => 0.5 });
		await client.askQuestion("Question before reassignment during read");
		await client.subscribe();
		await client.closeSubscription();
		const replyId = await humanReply(f, "Reply before reassignment during read");
		let armed = true;
		hooks.afterReadResource = async (uri) => {
			if (!armed || uri !== commentsUri(f)) return;
			armed = false;
			await reassignAs(f, other, other.userId);
			client.notify(commentsUri(f));
		};
		const logBefore = client.decisionLog.length;
		const decision = await client.reconcile("manual");
		const passes = client.decisionLog.slice(logBefore);
		expect(passes).toHaveLength(2);
		expect(passes[0].evidence.ownership.attempt).toBeNull();
		expect(passes[0].evidence.newCommentIds).toEqual([replyId]);
		expect(decision.kind).toBe("stop");
		expect(decision.reason).toBe("not_assigned");
		expect(decision.evidence.reconcile).toMatchObject({ pass: 2, settled: true });
		expect(decision.evidence.assignment).toMatchObject({
			viewerAssigned: false,
			assigneeIds: [other.userId],
		});
		expect(decision.evidence.newCommentIds).toEqual([replyId]);
		expect(decision.evidence.ownership.attempt).toBeNull();
		expect(client.workStarted).toBe(false);
		expect(client.exportState().work.startEvents).toEqual([]);
		expect(harness.toolCallNames()).not.toContain("start_work");
		expect(await activeLeaseRows(f)).toEqual([]);
		expect(await referenceSessions(f)).toEqual([]);
		await client.closeSubscription();
	});

	it("does not start work at the reconcile pass limit with pending notifications and keeps progress at the last success", async () => {
		const hooks: ReferenceClientHarnessHooks = {};
		const { client, harness } = makeClient(f, hooks, {
			policy: { maxReconcilePasses: 1 },
			random: () => 0.5,
		});
		await client.askQuestion("Question before pass limit");
		await client.subscribe();
		await client.closeSubscription();
		const before = client.exportState();
		const replyId = await humanReply(f, "Reply before the pass limit");
		let armed = true;
		hooks.afterReadResource = async (uri) => {
			if (!armed || uri !== commentsUri(f)) return;
			armed = false;
			client.notify(commentsUri(f));
		};

		const decision = await client.reconcile("manual");
		expect(decision.kind).toBe("wait");
		expect(decision.reason).toBe("notification_pending");
		expect(decision.evidence.reconcile).toMatchObject({ pass: 1, settled: false });
		expect(decision.evidence.notification).toMatchObject({
			coalescedPasses: 0,
			pendingAfter: 1,
		});
		expect(decision.evidence.newCommentIds).toEqual([replyId]);
		expect(decision.evidence.ownership.attempt).toBeNull();
		expect(decision.evidence.retry).toMatchObject({
			attempt: 1,
			retryAllowed: true,
			delayMs: 500,
			fallback: "wait_for_settled_read",
		});
		expect(decision.evidence.nextCheckAt).toBe(decision.at + 500);
		expect(client.workStarted).toBe(false);
		const after = client.exportState();
		expect(after.lastSuccessfulCommentCursor).toBe(before.lastSuccessfulCommentCursor);
		expect(after.lastSuccessfulReadAt).toBe(before.lastSuccessfulReadAt);
		expect(after.processedCommentIds).toEqual(before.processedCommentIds);
		expect(after.consecutiveFailures).toBe(1);
		expect(harness.toolCallNames()).not.toContain("start_work");
		expect(await activeLeaseRows(f)).toEqual([]);
		expect(await referenceSessions(f)).toEqual([]);

		// The preserved reply is still new once a read settles.
		const retry = await client.reconcile("retry");
		expect(retry.kind).toBe("continue");
		expect(retry.reason).toBe("work_started_re_evaluate");
		expect(retry.evidence.newCommentIds).toEqual([replyId]);
		expect(client.exportState().consecutiveFailures).toBe(0);
		expect(client.exportState().lastSuccessfulCommentCursor).toBe(replyId);
	});

	it("does not count a comment written before the question as a reply and surfaces only a later reply", async () => {
		const hooks: ReferenceClientHarnessHooks = {};
		const { client, harness } = makeClient(f, hooks);
		let preQuestionId: string | null = null;
		let inserted = false;
		hooks.beforeTool = async (name) => {
			if (name !== "add_comment" || inserted) return;
			inserted = true;
			const preQuestion = await seedComment(
				f.issueId,
				f.userId,
				"same-account human comment before the question",
				"human"
			);
			preQuestionId = preQuestion.id;
		};

		const { commentId: questionId } = await client.askQuestion(
			"Question after a pre-question comment"
		);
		expect(preQuestionId).not.toBeNull();
		const afterAsk = client.exportState();
		expect(afterAsk.pendingQuestion).toMatchObject({
			commentId: questionId,
			boundaryStatus: "established",
			boundaryCommentId: preQuestionId,
		});
		expect(afterAsk.lastSuccessfulCommentCursor).toBe(preQuestionId);
		expect(afterAsk.processedCommentIds).toContain(preQuestionId);

		const connected = await client.subscribe();
		expect(connected.decision.kind).toBe("wait");
		expect(connected.decision.reason).toBe("awaiting_reply");
		expect(connected.decision.evidence.newCommentIds).toEqual([]);
		expect(connected.decision.evidence.filtered.ownSentIds).toEqual([questionId]);
		expect(await activeLeaseRows(f)).toEqual([]);
		expect(await referenceSessions(f)).toEqual([]);
		expect(harness.toolCallNames()).not.toContain("start_work");
		await client.closeSubscription();

		const replyId = await humanReply(f, "Real reply after the question");
		const decision = await client.reconcile("reply-after-question");
		expect(decision.kind).toBe("continue");
		expect(decision.reason).toBe("work_started_re_evaluate");
		expect(decision.evidence.newCommentIds).toEqual([replyId]);
		expect(decision.evidence.newCommentIds).not.toContain(preQuestionId);
		expect(decision.evidence.newCommentIds).not.toContain(questionId);
		expect(decision.evidence.ownership.attempt).toMatchObject({ tool: "start_work", ok: true });
	});

	it("waits with an ambiguous question boundary and starts no work when the question is missing", async () => {
		const hooks: ReferenceClientHarnessHooks = {};
		const { client, harness } = makeClient(f, hooks);
		let deleted = false;
		hooks.afterTool = async (name, _args, result) => {
			if (name !== "add_comment" || deleted) return;
			deleted = true;
			const questionId = result.id;
			if (typeof questionId !== "string") return;
			await env.DB.prepare("DELETE FROM issue_comments WHERE id = ?").bind(questionId).run();
		};
		const { commentId: questionId } = await client.askQuestion(
			"Question that disappears before the boundary read"
		);
		expect(client.exportState().pendingQuestion).toMatchObject({
			commentId: questionId,
			boundaryStatus: "ambiguous",
			ambiguousReason: "question_missing_from_comment_window",
		});
		await humanReply(f, "Reply after the question disappeared");
		const decision = await client.reconcile("missing-question");
		expect(decision.kind).toBe("wait");
		expect(decision.reason).toBe("question_boundary_ambiguous");
		expect(decision.evidence.pendingQuestion).toMatchObject({
			boundaryStatus: "ambiguous",
			ambiguousReason: "question_missing_from_comment_window",
		});
		expect(decision.evidence.newCommentIds).toEqual([]);
		expect(decision.evidence.retry).toMatchObject({
			retryAllowed: true,
			fallback: "wait_for_question_boundary",
			delayMs: null,
		});
		expect(client.workStarted).toBe(false);
		expect(harness.toolCallNames()).not.toContain("start_work");
		expect(await activeLeaseRows(f)).toEqual([]);
		expect(await referenceSessions(f)).toEqual([]);
		expect(client.exportState().lastSuccessfulCommentCursor).toBeNull();
	});

	it("waits with an ambiguous question boundary when a truncated window no longer contains the question", async () => {
		const hooks: ReferenceClientHarnessHooks = {};
		const { client, harness } = makeClient(f, hooks);
		let pushed = false;
		hooks.afterTool = async (name) => {
			if (name !== "add_comment" || pushed) return;
			pushed = true;
			await seedManyReplies(f, 101, () => f.userId);
		};
		const { commentId: questionId } = await client.askQuestion(
			"Question pushed out of the truncated window"
		);
		expect(client.exportState().pendingQuestion).toMatchObject({
			commentId: questionId,
			boundaryStatus: "ambiguous",
			ambiguousReason: "question_missing_from_truncated_comment_window",
		});
		const decision = await client.reconcile("truncated-question");
		expect(decision.kind).toBe("wait");
		expect(decision.reason).toBe("question_boundary_ambiguous");
		expect(decision.evidence.pendingQuestion).toMatchObject({
			boundaryStatus: "ambiguous",
			ambiguousReason: "question_missing_from_truncated_comment_window",
		});
		expect(decision.evidence.newCommentIds).toEqual([]);
		expect(client.workStarted).toBe(false);
		expect(harness.toolCallNames()).not.toContain("start_work");
		expect(await activeLeaseRows(f)).toEqual([]);
		expect(await referenceSessions(f)).toEqual([]);
	});

	it("backs off across repeated transient start_work failures (500, 1000, 2000) and resets only after ownership succeeds", async () => {
		let nowMs = 1_950_000_000_000;
		const { client, harness } = makeClient(f, {}, { random: () => 0.5, now: () => nowMs });
		const { commentId: questionId } = await client.askQuestion(
			"Question before transient ownership failures"
		);
		await client.subscribe();
		await client.closeSubscription();
		const replyId = await humanReply(f, "Reply before transient ownership failures");
		let failures = 0;
		harness.hooks.beforeTool = async (name) => {
			if (name !== "start_work" || failures >= 3) return;
			failures++;
			throw new McpClientError("transient", `simulated start_work failure ${failures}`);
		};
		const expectedDelays = [500, 1000, 2000];
		for (let attempt = 1; attempt <= 3; attempt++) {
			nowMs += 10_000;
			const decision = await client.reconcile(`start-work-failure-${attempt}`);
			expect(decision.kind).toBe("wait");
			expect(decision.reason).toBe("transient_failure");
			expect(decision.evidence.error).toMatchObject({ kind: "transient" });
			expect(decision.evidence.ownership.attempt).toMatchObject({
				tool: "start_work",
				ok: false,
				error: { kind: "transient" },
			});
			expect(decision.evidence.retry).toMatchObject({
				attempt,
				retryAllowed: true,
				delayMs: expectedDelays[attempt - 1],
			});
			expect(decision.evidence.nextCheckAt).toBe(decision.at + expectedDelays[attempt - 1]);
			const state = client.exportState();
			expect(state.consecutiveFailures).toBe(attempt);
			expect(state.lastSuccessfulCommentCursor).toBe(questionId);
			expect(state.processedCommentIds).not.toContain(replyId);
			expect(state.work.started).toBe(false);
			expect(await activeLeaseRows(f)).toEqual([]);
			expect(await referenceSessions(f)).toEqual([]);
		}
		nowMs += 10_000;
		const success = await client.reconcile("start-work-recovered");
		expect(success.kind).toBe("continue");
		expect(success.reason).toBe("work_started_re_evaluate");
		expect(success.evidence.newCommentIds).toEqual([replyId]);
		expect(success.evidence.ownership.attempt).toMatchObject({ tool: "start_work", ok: true });
		expect(client.exportState().consecutiveFailures).toBe(0);
		expect(client.exportState().lastSuccessfulCommentCursor).toBe(replyId);
		expect(await activeLeaseRows(f)).toHaveLength(1);
		expect(harness.toolCalls.filter((call) => call.name === "start_work")).toHaveLength(4);
	});

	it("host loop notices a comment written directly to D1 on its scheduled timer while a real subscription is open", async () => {
		const hooks: ReferenceClientHarnessHooks = { useRealSubscription: true };
		const { client, harness } = makeClient(f, hooks, {
			policy: { pollIntervalMs: 40, maxSilentLossMs: 40 },
		});
		await client.askQuestion("Question before silent broadcast loss");
		const loop = new ReferenceClientHostLoop(client);
		try {
			const initial = await loop.start();
			expect(initial.kind).toBe("wait");
			expect(initial.reason).toBe("awaiting_reply");
			expect(initial.evidence.subscription).toMatchObject({
				mode: "subscription",
				acceptedUris: [issueUri(f), commentsUri(f)],
			});
			const [replyId] = await seedManyReplies(f, 1, () => f.userId);
			const decision = await loop.waitForDecision(
				(candidate) => candidate.evidence.newCommentIds.includes(replyId),
				3_000
			);
			expect(decision.kind).toBe("continue");
			expect(decision.reason).toBe("work_started_re_evaluate");
			expect(decision.evidence.reconcile.trigger).toBe("timer");
			expect(decision.evidence.notification.queuedUris).toEqual([]);
			expect(decision.evidence.newCommentIds).toEqual([replyId]);
			expect(decision.evidence.ownership.attempt).toMatchObject({ tool: "start_work", ok: true });
			expect(harness.subscriptionCalls).toHaveLength(1);
		} finally {
			await loop.stop();
			await client.closeSubscription();
		}
	});

	it("host loop still checks an unaccepted URI after partial subscription acceptance", async () => {
		const clock = manualScheduler(1_000_000);
		const hooks: ReferenceClientHarnessHooks = {
			fakeAcceptedUris: (uris) => uris.filter((uri) => uri === issueUri(f)),
		};
		const { client, harness } = makeClient(f, hooks, {
			now: () => clock.now(),
			policy: { pollIntervalMs: 1_000 },
		});
		await client.askQuestion("Question before partial acceptance");
		const loop = new ReferenceClientHostLoop(client, { scheduler: clock.scheduler });
		try {
			const initial = await loop.start();
			expect(initial.kind).toBe("wait");
			expect(initial.evidence.subscription).toMatchObject({
				mode: "subscription",
				acceptedUris: [issueUri(f)],
			});
			const [replyId] = await seedManyReplies(f, 1, () => f.userId);
			clock.advance(1_000);
			const decision = await loop.waitForDecision(
				(candidate) => candidate.evidence.newCommentIds.includes(replyId),
				3_000
			);
			expect(decision.kind).toBe("continue");
			expect(decision.evidence.reconcile.trigger).toBe("timer");
			expect(decision.evidence.subscription.acceptedUris).toEqual([issueUri(f)]);
			expect(decision.evidence.newCommentIds).toEqual([replyId]);
			expect(harness.subscriptionCalls).toEqual([[issueUri(f), commentsUri(f)]]);
		} finally {
			await loop.stop();
			await client.closeSubscription();
		}
	});

	it("host loop keeps polling on its timer when the hub is unavailable", async () => {
		const clock = manualScheduler(2_000_000);
		env.WORKSPACE_HUB = undefined;
		const hooks: ReferenceClientHarnessHooks = { useRealSubscription: true };
		const { client } = makeClient(f, hooks, {
			now: () => clock.now(),
			policy: { pollIntervalMs: 1_000 },
		});
		await client.askQuestion("Question before hub unavailable loop");
		const loop = new ReferenceClientHostLoop(client, { scheduler: clock.scheduler });
		try {
			const initial = await loop.start();
			expect(initial.kind).toBe("wait");
			expect(initial.evidence.subscription).toMatchObject({
				mode: "polling",
				acceptedUris: [],
			});
			expect(client.pollingPolicy().nextCheckAt).toBe(clock.now() + 1_000);
			const [replyId] = await seedManyReplies(f, 1, () => f.userId);
			clock.advance(1_000);
			const decision = await loop.waitForDecision(
				(candidate) => candidate.evidence.newCommentIds.includes(replyId),
				3_000
			);
			expect(decision.kind).toBe("continue");
			expect(decision.evidence.reconcile.trigger).toBe("timer");
			expect(decision.evidence.subscription.mode).toBe("polling");
			expect(decision.evidence.newCommentIds).toEqual([replyId]);
		} finally {
			await loop.stop();
		}
	});

	it("host loop runs one reconciliation when a notification and the timer race", async () => {
		const clock = manualScheduler(3_000_000);
		const hooks: ReferenceClientHarnessHooks = {};
		const { client, harness } = makeClient(f, hooks, {
			now: () => clock.now(),
			policy: { pollIntervalMs: 1_000 },
		});
		await client.askQuestion("Question before timer-notification race");
		const loop = new ReferenceClientHostLoop(client, { scheduler: clock.scheduler });
		try {
			const initial = await loop.start();
			expect(initial.kind).toBe("wait");
			const fake = harness.fakeSubscriptions[harness.fakeSubscriptions.length - 1]!;
			expect(fake).toBeDefined();
			let entered!: () => void;
			const enteredPromise = new Promise<void>((resolve) => {
				entered = resolve;
			});
			let release!: () => void;
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			let armed = true;
			hooks.beforeReadResource = async (uri) => {
				if (!armed || uri !== issueUri(f)) return;
				armed = false;
				entered();
				await gate;
			};
			const logBefore = client.decisionLog.length;
			const reconcileBefore = loop.reconcileCount;
			clock.advance(1_000);
			await enteredPromise;
			fake.pushUpdated(commentsUri(f));
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(client.pendingNotificationCount).toBe(1);
			release();
			const decision = await loop.waitForDecision(
				(candidate) =>
					candidate.kind === "wait" &&
					candidate.reason === "awaiting_reply" &&
					candidate.evidence.reconcile.trigger === "notification",
				3_000
			);
			expect(loop.reconcileCount - reconcileBefore).toBe(1);
			const passes = client.decisionLog.slice(logBefore);
			expect(passes).toHaveLength(2);
			expect(passes[0].evidence.reconcile).toMatchObject({
				trigger: "timer",
				pass: 1,
				settled: false,
			});
			expect(passes[1].evidence.reconcile).toMatchObject({
				trigger: "notification",
				pass: 2,
				settled: true,
			});
			expect(decision).toBe(passes[1]);
			expect(decision.evidence.notification).toMatchObject({
				coalescedPasses: 1,
				pendingAfter: 0,
			});
		} finally {
			await loop.stop();
			await client.closeSubscription();
		}
	});

	it("host loop stops on a stop decision, clears its timer and subscription, and resumes safely", async () => {
		const clock = manualScheduler(4_000_000);
		const other = await seedOtherAgent(f);
		const { client, harness } = makeClient(
			f,
			{},
			{
				now: () => clock.now(),
				policy: { pollIntervalMs: 1_000 },
			}
		);
		await client.askQuestion("Question before loop stop");
		const loop = new ReferenceClientHostLoop(client, { scheduler: clock.scheduler });
		try {
			const initial = await loop.start();
			expect(initial.kind).toBe("wait");
			const fake = harness.fakeSubscriptions[harness.fakeSubscriptions.length - 1]!;
			expect(fake.closed).toBe(false);
			expect(clock.pendingCount()).toBe(1);
			await setIssueAssignees(f, [other.userId]);
			clock.advance(1_000);
			const stopped = await loop.waitForDecision((decision) => decision.kind === "stop", 3_000);
			expect(stopped.reason).toBe("not_assigned");
			await loop.waitForStop();
			expect(loop.isRunning).toBe(false);
			expect(fake.closed).toBe(true);
			expect(clock.pendingCount()).toBe(0);
			expect(loop.reconcileCount).toBe(1);
			expect(harness.toolCallNames()).not.toContain("start_work");
			// A stopped loop ignores stale timers and notifications.
			clock.advance(10_000);
			fake.pushUpdated(commentsUri(f));
			await new Promise((resolve) => setTimeout(resolve, 10));
			expect(loop.reconcileCount).toBe(1);
			expect(loop.decisions.filter((decision) => decision.kind === "stop")).toHaveLength(1);
			// start() resumes from the same persisted state and still sees the reassignment.
			const resumed = await loop.start();
			expect(resumed.kind).toBe("stop");
			expect(resumed.reason).toBe("not_assigned");
			await loop.waitForStop();
			expect(loop.isRunning).toBe(false);
			expect(harness.toolCallNames()).not.toContain("start_work");
		} finally {
			await loop.stop();
			await client.closeSubscription();
		}
	});
});
