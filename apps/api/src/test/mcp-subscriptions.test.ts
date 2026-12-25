import { env, SELF } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createListenResponse, MAX_RESOURCE_SUBSCRIPTIONS } from "../mcp/subscriptions";
import { MAX_MCP_SUBSCRIPTIONS_PER_CREDENTIAL, WorkspaceHub } from "../realtime/workspace-hub";
import type { ServiceCtx } from "../services/types";
import {
	authHeaders,
	hashToken,
	type JsonRpcError,
	type JsonRpcResult,
	seedGroupGrant,
	seedIssue,
	seedIssueFixture,
	seedMember,
	seedProject,
	seedToken,
	seedUser,
} from "./helpers";

const MODERN_VERSION = "2026-07-28";
const LISTEN_ID = 9;

function testHub(): DurableObjectNamespace {
	const hub = (env as unknown as { TEST_WORKSPACE_HUB?: DurableObjectNamespace })
		.TEST_WORKSPACE_HUB;
	if (!hub) throw new Error("TEST_WORKSPACE_HUB binding is not configured");
	return hub;
}

function hubStub(workspaceId: string) {
	const hub = testHub();
	return hub.get(hub.idFromName(workspaceId));
}

async function broadcastEvent(workspaceId: string, event: Record<string, unknown>) {
	const res = await hubStub(workspaceId).fetch("http://do/broadcast", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			workspaceId,
			timestamp: Math.floor(Date.now() / 1000),
			...event,
		}),
	});
	expect(res.status).toBe(200);
}

async function revalidateHub(workspaceId: string) {
	const res = await hubStub(workspaceId).fetch("http://do/revalidate", { method: "POST" });
	expect(res.status).toBe(204);
}

class SseReader {
	private reader: ReadableStreamDefaultReader<Uint8Array>;
	private buffer = "";
	private queue: unknown[] = [];
	private decoder = new TextDecoder();

	constructor(
		response: Response,
		private readonly cancelUpstream?: () => void
	) {
		if (!response.body) throw new Error("SSE response has no body");
		this.reader = response.body.getReader();
	}

	private drain(): void {
		let index = this.buffer.indexOf("\n\n");
		while (index !== -1) {
			const block = this.buffer.slice(0, index);
			this.buffer = this.buffer.slice(index + 2);
			const data = block
				.split("\n")
				.filter((line) => line.startsWith("data:"))
				.map((line) => line.slice("data:".length).trimStart())
				.join("\n");
			if (data.length > 0) this.queue.push(JSON.parse(data));
			index = this.buffer.indexOf("\n\n");
		}
	}

	private readWithTimeout(timeoutMs: number): Promise<ReadableStreamReadResult<Uint8Array>> {
		return new Promise((resolve, reject) => {
			const timer = setTimeout(
				() => reject(new Error("timed out waiting for the SSE stream")),
				timeoutMs
			);
			this.reader.read().then(
				(result) => {
					clearTimeout(timer);
					resolve(result);
				},
				(err) => {
					clearTimeout(timer);
					reject(err);
				}
			);
		});
	}

	async next(timeoutMs = 4000): Promise<Record<string, unknown>> {
		this.drain();
		if (this.queue.length > 0) return this.queue.shift() as Record<string, unknown>;
		const deadline = Date.now() + timeoutMs;
		while (true) {
			const result = await this.readWithTimeout(Math.max(1, deadline - Date.now()));
			if (result.done) throw new Error("SSE stream ended before the expected message");
			this.buffer += this.decoder.decode(result.value, { stream: true });
			this.drain();
			if (this.queue.length > 0) return this.queue.shift() as Record<string, unknown>;
		}
	}

	async expectEnd(timeoutMs = 4000): Promise<void> {
		this.drain();
		if (this.queue.length > 0) {
			throw new Error(`unexpected SSE message before end: ${JSON.stringify(this.queue[0])}`);
		}
		const deadline = Date.now() + timeoutMs;
		while (true) {
			const result = await this.readWithTimeout(Math.max(1, deadline - Date.now()));
			if (result.done) return;
			this.buffer += this.decoder.decode(result.value, { stream: true });
			this.drain();
			if (this.queue.length > 0) {
				throw new Error(`unexpected SSE message before end: ${JSON.stringify(this.queue[0])}`);
			}
		}
	}

	async cancel(): Promise<void> {
		this.cancelUpstream?.();
		try {
			await this.reader.cancel();
		} catch {
			// The server may already have ended the stream.
		}
	}
}

function issueUri(projectId: string, issueId: string) {
	return `projektor://projects/${projectId}/issues/${issueId}`;
}

function commentsUri(projectId: string, issueId: string) {
	return `${issueUri(projectId, issueId)}/comments`;
}

function modernMeta() {
	return {
		"io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
		"io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
		"io.modelcontextprotocol/clientCapabilities": {},
	};
}

function modernHeaders(
	token: string,
	slug: string,
	method: string,
	name?: string
): Record<string, string> {
	return {
		...authHeaders(token, slug),
		"MCP-Protocol-Version": MODERN_VERSION,
		"Mcp-Method": method,
		...(name === undefined ? {} : { "Mcp-Name": name }),
	};
}

async function openListen(
	workspaceId: string,
	token: string,
	slug: string,
	uris: string[],
	id: number = LISTEN_ID,
	signal?: AbortSignal
): Promise<Response> {
	return SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers: modernHeaders(token, slug, "subscriptions/listen"),
		signal,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method: "subscriptions/listen",
			params: {
				_meta: modernMeta(),
				notifications: { resourceSubscriptions: uris },
			},
		}),
	});
}

async function readResourceJson<T>(
	workspaceId: string,
	token: string,
	slug: string,
	uri: string
): Promise<T> {
	const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers: modernHeaders(token, slug, "resources/read", uri),
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "resources/read",
			params: { uri, _meta: modernMeta() },
		}),
	});
	const body = (await res.json()) as JsonRpcResult<{
		contents: Array<{ text: string }>;
	}>;
	return JSON.parse(body.result.contents[0].text) as T;
}

async function readResourceError(
	workspaceId: string,
	token: string,
	slug: string,
	uri: string
): Promise<JsonRpcError> {
	const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers: modernHeaders(token, slug, "resources/read", uri),
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "resources/read",
			params: { uri, _meta: modernMeta() },
		}),
	});
	return (await res.json()) as JsonRpcError;
}

async function callTool(
	workspaceId: string,
	token: string,
	slug: string,
	name: string,
	args: Record<string, unknown>
): Promise<Record<string, unknown>> {
	const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers: authHeaders(token, slug),
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name, arguments: args },
		}),
	});
	const body = (await res.json()) as JsonRpcResult<{
		content: Array<{ text: string }>;
		isError?: boolean;
	}>;
	if (body.result?.isError) throw new Error(`tool ${name} failed: ${body.result.content[0].text}`);
	return JSON.parse(body.result.content[0].text) as Record<string, unknown>;
}

interface CommentsPayload {
	uri: string;
	viewer: string;
	cursor: string | null;
	comments: Array<{
		id: string;
		authorId: string;
		authorKind: string | null;
		body: string;
	}>;
}

function commentsAfter(payload: CommentsPayload, cursor: string | null) {
	if (cursor === null) return payload.comments;
	const index = payload.comments.findIndex((comment) => comment.id === cursor);
	if (index === -1) return payload.comments;
	return payload.comments.slice(index + 1);
}

// Only comment ids the client itself sent (for the pending work) or already processed
// may be filtered. authorId is never a filter: a reply from the same account through a
// different session is new work and must be delivered.
function newComments(
	payload: CommentsPayload,
	cursor: string | null,
	processedIds: Set<string>,
	ownSentIds?: Set<string>
) {
	return commentsAfter(payload, cursor).filter(
		(comment) => !processedIds.has(comment.id) && !ownSentIds?.has(comment.id)
	);
}

describe("MCP subscriptions (2026-07-28 subscriptions/listen)", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let userId: string;
	let projectId: string;
	let issueId: string;
	let otherUserId: string;
	let otherToken: string;

	const originalHub = env.WORKSPACE_HUB;
	const originalPublicReadOnly = env.PUBLIC_READ_ONLY;
	const originalDefaultWorkspaceSlug = env.DEFAULT_WORKSPACE_SLUG;
	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId, issueId } = await seedIssueFixture({
			role: "member",
		}));
		const other = await seedUser(`other-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, other.id, "member");
		await seedGroupGrant(workspaceId, other.id, projectId, "member");
		otherUserId = other.id;
		otherToken = await seedToken(workspaceId, other.id);
		env.WORKSPACE_HUB = testHub();
	});
	afterEach(() => {
		env.WORKSPACE_HUB = originalHub;
		env.PUBLIC_READ_ONLY = originalPublicReadOnly;
		env.DEFAULT_WORKSPACE_SLUG = originalDefaultWorkspaceSlug;
	});

	it("acknowledges a resource, delivers its update over SSE and ignores other issues", async () => {
		const comments = commentsUri(projectId, issueId);
		const abort = new AbortController();
		const res = await openListen(workspaceId, token, slug, [comments], LISTEN_ID, abort.signal);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/event-stream");
		const sse = new SseReader(res, () => abort.abort());

		const ack = await sse.next();
		expect(ack.method).toBe("notifications/subscriptions/acknowledged");
		const ackParams = ack.params as {
			_meta: Record<string, unknown>;
			notifications: { resourceSubscriptions: string[] };
		};
		expect(ackParams._meta["io.modelcontextprotocol/subscriptionId"]).toBe(LISTEN_ID);
		expect(ackParams.notifications.resourceSubscriptions).toEqual([comments]);

		const otherIssue = await seedIssue(workspaceId, projectId, userId, { title: "Other issue" });
		await callTool(workspaceId, otherToken, slug, "add_comment", {
			issueId: otherIssue.id,
			body: "unrelated",
		});
		const reply = await callTool(workspaceId, otherToken, slug, "add_comment", {
			issueId,
			body: "Hello from the reviewer",
		});

		const note = await sse.next();
		expect(note.method).toBe("notifications/resources/updated");
		const noteParams = note.params as { uri: string; _meta: Record<string, unknown> };
		expect(noteParams.uri).toBe(comments);
		expect(noteParams._meta["io.modelcontextprotocol/subscriptionId"]).toBe(LISTEN_ID);
		// Notifications carry no issue or comment bodies.
		expect(JSON.stringify(note)).not.toContain("Hello from the reviewer");

		const payload = await readResourceJson<CommentsPayload>(workspaceId, token, slug, comments);
		expect(payload.comments.map((comment) => comment.id)).toContain(reply.id as string);
		await sse.cancel();
	});

	it("filters only tracked own-sent and processed comment ids, not authorId", async () => {
		const comments = commentsUri(projectId, issueId);
		// A second token for the same user keeps this test's many reads under the
		// per-token test rate limit without changing what the caller can see.
		const readToken = await seedToken(workspaceId, userId);
		const initial = await readResourceJson<CommentsPayload>(workspaceId, readToken, slug, comments);
		let cursor = initial.cursor;
		const ownSentCommentIds = new Set<string>();
		const processedCommentIds = new Set<string>(initial.comments.map((comment) => comment.id));
		const trackNew = (payload: CommentsPayload) => {
			for (const comment of commentsAfter(payload, cursor)) {
				processedCommentIds.add(comment.id);
			}
			cursor = payload.cursor;
		};
		const newWork = (payload: CommentsPayload) =>
			newComments(payload, cursor, processedCommentIds, ownSentCommentIds);

		const abort = new AbortController();
		const res = await openListen(workspaceId, token, slug, [comments], LISTEN_ID, abort.signal);
		const sse = new SseReader(res, () => abort.abort());
		await sse.next();

		const own = await callTool(workspaceId, token, slug, "add_comment", {
			issueId,
			body: "My own question",
		});
		ownSentCommentIds.add(own.id as string);
		await sse.next();
		const afterOwn = await readResourceJson<CommentsPayload>(
			workspaceId,
			readToken,
			slug,
			comments
		);
		expect(afterOwn.viewer).toBe(userId);
		// The own comment is present and authored by the viewer; it is excluded only
		// because its exact id is in ownSentCommentIds.
		expect(afterOwn.comments.find((comment) => comment.id === own.id)?.authorId).toBe(userId);
		expect(newWork(afterOwn)).toEqual([]);
		trackNew(afterOwn);
		expect(cursor).toBe(own.id as string);

		// The same account replies through a different session (a second token stands in
		// for the web UI). authorId equals viewer, but the id is not one this client sent,
		// so it is new work.
		const sameAccountToken = await seedToken(workspaceId, userId);
		const sameAccountReply = await callTool(workspaceId, sameAccountToken, slug, "add_comment", {
			issueId,
			body: "Reply from the same account in another session",
		});
		await sse.next();
		const afterSameAccount = await readResourceJson<CommentsPayload>(
			workspaceId,
			readToken,
			slug,
			comments
		);
		const newFromSameAccount = newWork(afterSameAccount);
		expect(newFromSameAccount.map((comment) => comment.id)).toEqual([sameAccountReply.id]);
		expect(newFromSameAccount).toHaveLength(1);
		expect(newFromSameAccount[0]?.authorId).toBe(userId);
		trackNew(afterSameAccount);

		const reply = await callTool(workspaceId, otherToken, slug, "add_comment", {
			issueId,
			body: "A person replied",
		});
		await sse.next();
		const afterReply = await readResourceJson<CommentsPayload>(
			workspaceId,
			readToken,
			slug,
			comments
		);
		const newAfterReply = newWork(afterReply);
		expect(newAfterReply.map((comment) => comment.id)).toEqual([reply.id]);
		expect(newAfterReply).toHaveLength(1);
		trackNew(afterReply);

		// Deliver the same event again through the hub: a second notification is just
		// another hint, and the tracked-id/cursor rules still yield no new comment.
		await broadcastEvent(workspaceId, {
			type: "comment.created",
			projectId,
			data: { id: reply.id, issueId, authorId: otherUserId },
		});
		await sse.next();
		const afterDuplicate = await readResourceJson<CommentsPayload>(
			workspaceId,
			readToken,
			slug,
			comments
		);
		expect(newWork(afterDuplicate)).toEqual([]);
		await sse.cancel();
	});

	it("reconciles a missed reply from the saved cursor after a disconnect", async () => {
		const comments = commentsUri(projectId, issueId);
		const initial = await readResourceJson<CommentsPayload>(workspaceId, token, slug, comments);
		const processedCommentIds = new Set<string>(initial.comments.map((comment) => comment.id));

		const firstAbort = new AbortController();
		const first = await openListen(
			workspaceId,
			token,
			slug,
			[comments],
			LISTEN_ID,
			firstAbort.signal
		);
		const firstSse = new SseReader(first, () => firstAbort.abort());
		await firstSse.next();
		await firstSse.cancel();
		await new Promise((resolve) => setTimeout(resolve, 50));

		// The reply arrives while the client is disconnected.
		const missed = await callTool(workspaceId, otherToken, slug, "add_comment", {
			issueId,
			body: "Reply while disconnected",
		});

		const secondAbort = new AbortController();
		const second = await openListen(
			workspaceId,
			token,
			slug,
			[comments],
			LISTEN_ID,
			secondAbort.signal
		);
		const secondSse = new SseReader(second, () => secondAbort.abort());
		await secondSse.next();
		const afterReconnect = await readResourceJson<CommentsPayload>(
			workspaceId,
			token,
			slug,
			comments
		);
		const missedNew = newComments(afterReconnect, initial.cursor, processedCommentIds);
		expect(missedNew.map((comment) => comment.id)).toEqual([missed.id]);
		expect(missedNew).toHaveLength(1);
		processedCommentIds.add(missed.id as string);

		// Reading again with the updated cursor does not replay the same reply.
		const again = await readResourceJson<CommentsPayload>(workspaceId, token, slug, comments);
		expect(newComments(again, afterReconnect.cursor, processedCommentIds)).toEqual([]);
		await secondSse.cancel();
	});

	it("stops delivering to a revoked project and hides its resource", async () => {
		const projectB = await seedProject(workspaceId, "B");
		const issueB = await seedIssue(workspaceId, projectB.id, userId, { title: "Second project" });
		await seedGroupGrant(workspaceId, userId, projectB.id, "member");

		const commentsA = commentsUri(projectId, issueId);
		const commentsB = commentsUri(projectB.id, issueB.id);
		const abort = new AbortController();
		const res = await openListen(
			workspaceId,
			token,
			slug,
			[commentsA, commentsB],
			LISTEN_ID,
			abort.signal
		);
		const sse = new SseReader(res, () => abort.abort());
		const ack = await sse.next();
		expect(
			(ack.params as { notifications: { resourceSubscriptions: string[] } }).notifications
				.resourceSubscriptions
		).toEqual([commentsA, commentsB]);

		// Revoke the project A grant and let the hub re-read project visibility.
		await env.DB.prepare("DELETE FROM group_project_grants WHERE project_id = ?")
			.bind(projectId)
			.run();
		await revalidateHub(workspaceId);

		await broadcastEvent(workspaceId, {
			type: "comment.created",
			projectId,
			data: { id: crypto.randomUUID(), issueId, authorId: otherUserId },
		});
		await broadcastEvent(workspaceId, {
			type: "comment.created",
			projectId: projectB.id,
			data: { id: crypto.randomUUID(), issueId: issueB.id, authorId: otherUserId },
		});

		const note = await sse.next();
		const noteParams = note.params as { uri: string };
		expect(noteParams.uri).toBe(commentsB);

		const readRevoked = await readResourceError(workspaceId, token, slug, commentsA);
		expect(readRevoked.error.code).toBe(-32602);
		expect(readRevoked.error.message).toBe("Resource not found");
		const readGranted = await readResourceJson<CommentsPayload>(
			workspaceId,
			token,
			slug,
			commentsB
		);
		expect(readGranted.uri).toBe(commentsB);
		await sse.cancel();
	});

	it("closes the stream when the credential is revoked", async () => {
		const comments = commentsUri(projectId, issueId);
		const abort = new AbortController();
		const res = await openListen(workspaceId, token, slug, [comments], LISTEN_ID, abort.signal);
		const sse = new SseReader(res, () => abort.abort());
		await sse.next();

		// Revoking the token row is what a token revoke does; the hub notices on revalidate
		// and closes the socket, which ends the subscription stream.
		await env.DB.prepare("DELETE FROM api_tokens WHERE workspace_id = ?").bind(workspaceId).run();
		await revalidateHub(workspaceId);

		const completion = await sse.next();
		expect(completion.id).toBe(LISTEN_ID);
		expect((completion.result as { resultType: string }).resultType).toBe("complete");
		await sse.expectEnd();
	});

	it("acknowledges only readable URIs and opens no stream for unknown resources", async () => {
		const comments = commentsUri(projectId, issueId);
		const otherProject = await seedProject(workspaceId, "OTHER");
		const unreadable = commentsUri(otherProject.id, issueId);

		const abort = new AbortController();
		const res = await openListen(
			workspaceId,
			token,
			slug,
			[comments, unreadable],
			LISTEN_ID,
			abort.signal
		);
		const sse = new SseReader(res, () => abort.abort());
		const ack = await sse.next();
		const ackParams = ack.params as {
			notifications: { resourceSubscriptions: string[] };
		};
		expect(ackParams.notifications.resourceSubscriptions).toEqual([comments]);
		await sse.cancel();

		const none = await openListen(
			workspaceId,
			token,
			slug,
			[unreadable, "projektor://projects/not-a-uuid/issues/nope"],
			11
		);
		const noneSse = new SseReader(none);
		const noneAck = await noneSse.next();
		const noneParams = noneAck.params as {
			notifications: { resourceSubscriptions: string[] };
		};
		expect(noneParams.notifications.resourceSubscriptions).toEqual([]);
		await noneSse.next();
		await noneSse.expectEnd();
	});

	it("without the realtime hub still reads resources and ends an empty listen stream", async () => {
		env.WORKSPACE_HUB = undefined;
		const comments = commentsUri(projectId, issueId);
		const payload = await readResourceJson<CommentsPayload>(workspaceId, token, slug, comments);
		expect(payload.uri).toBe(comments);

		const res = await openListen(workspaceId, token, slug, [comments], 12);
		const sse = new SseReader(res);
		const ack = await sse.next();
		const ackParams = ack.params as {
			notifications: { resourceSubscriptions: string[] };
		};
		expect(ackParams.notifications.resourceSubscriptions).toEqual([]);
		const completion = await sse.next();
		expect(completion.id).toBe(12);
		await sse.expectEnd();
	});

	it("does not renew an agent's lease or heartbeat while waiting", async () => {
		const started = await callTool(workspaceId, token, slug, "start_work", {
			issue: issueId,
			name: "waiter",
		});
		const sessionId = started.sessionId as string;
		const leaseId = started.leaseId as string;
		const sessionBefore = await env.DB.prepare(
			"SELECT status, last_heartbeat_at FROM agent_sessions WHERE id = ?"
		)
			.bind(sessionId)
			.first<{ status: string; last_heartbeat_at: number }>();
		const leaseBefore = await env.DB.prepare(
			"SELECT claimed_at, released_at FROM issue_leases WHERE id = ?"
		)
			.bind(leaseId)
			.first<{ claimed_at: number; released_at: number | null }>();
		expect(sessionBefore?.status).toBe("active");
		expect(leaseBefore?.released_at).toBeNull();

		const abort = new AbortController();
		const res = await openListen(
			workspaceId,
			token,
			slug,
			[commentsUri(projectId, issueId), issueUri(projectId, issueId)],
			LISTEN_ID,
			abort.signal
		);
		const sse = new SseReader(res, () => abort.abort());
		await sse.next();
		await readResourceJson<CommentsPayload>(
			workspaceId,
			token,
			slug,
			commentsUri(projectId, issueId)
		);
		await new Promise((resolve) => setTimeout(resolve, 1100));
		await sse.cancel();

		const sessionAfter = await env.DB.prepare(
			"SELECT status, last_heartbeat_at FROM agent_sessions WHERE id = ?"
		)
			.bind(sessionId)
			.first<{ status: string; last_heartbeat_at: number }>();
		const leaseAfter = await env.DB.prepare(
			"SELECT claimed_at, released_at FROM issue_leases WHERE id = ?"
		)
			.bind(leaseId)
			.first<{ claimed_at: number; released_at: number | null }>();
		expect(sessionAfter).toEqual(sessionBefore);
		expect(leaseAfter).toEqual(leaseBefore);
	});

	it("rejects too many resource URIs or an overlong URI", async () => {
		const comments = commentsUri(projectId, issueId);
		const tooMany = await openListen(
			workspaceId,
			token,
			slug,
			Array.from({ length: MAX_RESOURCE_SUBSCRIPTIONS + 1 }, () => comments)
		);
		expect(tooMany.status).toBe(400);
		const tooManyBody = (await tooMany.json()) as JsonRpcError;
		expect(tooManyBody.error.code).toBe(-32602);
		expect(tooManyBody.error.message).toContain("at most");

		const tooLong = await openListen(workspaceId, token, slug, [`${comments}?${"x".repeat(600)}`]);
		expect(tooLong.status).toBe(400);
		const tooLongBody = (await tooLong.json()) as JsonRpcError;
		expect(tooLongBody.error.code).toBe(-32602);
		expect(tooLongBody.error.message).toContain("512");
	});

	it("refuses anonymous public viewers for listen and hides subscribe in discover", async () => {
		const comments = commentsUri(projectId, issueId);
		env.PUBLIC_READ_ONLY = "true";
		env.DEFAULT_WORKSPACE_SLUG = slug;

		const listen = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"MCP-Protocol-Version": MODERN_VERSION,
				"Mcp-Method": "subscriptions/listen",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "subscriptions/listen",
				params: {
					_meta: modernMeta(),
					notifications: { resourceSubscriptions: [comments] },
				},
			}),
		});
		expect(listen.status).toBe(403);
		expect(((await listen.json()) as JsonRpcError).error.code).toBe(-32003);

		const discover = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"MCP-Protocol-Version": MODERN_VERSION,
				"Mcp-Method": "server/discover",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "server/discover",
				params: { _meta: modernMeta() },
			}),
		});
		expect(discover.status).toBe(200);
		const discoverBody = (await discover.json()) as JsonRpcResult<{
			capabilities: { resources?: { subscribe?: boolean } };
		}>;
		expect(discoverBody.result.capabilities.resources?.subscribe).toBeUndefined();
	});

	it("ends a subscription when its maximum lifetime is reached", async () => {
		const comments = commentsUri(projectId, issueId);
		const ctx = {
			db: env.DB,
			kv: env.KV,
			r2: env.R2,
			workspaceId,
			workspaceSlug: slug,
			userId,
			role: "member",
			authKind: "human",
			auth: { kind: "human", method: "access" },
		} as unknown as ServiceCtx;
		const res = await createListenResponse({
			ctx,
			subscriptionId: 77,
			params: { notifications: { resourceSubscriptions: [comments] } },
			hub: testHub(),
			serverVersion: "test",
			maxDurationMs: 50,
		});
		expect(res.status).toBe(200);
		const sse = new SseReader(res);
		const ack = await sse.next();
		expect(ack.method).toBe("notifications/subscriptions/acknowledged");
		const completion = await sse.next();
		expect(completion.id).toBe(77);
		expect((completion.result as { resultType: string }).resultType).toBe("complete");
		await sse.expectEnd();
	});

	it("caps concurrent MCP subscription bridges per credential", async () => {
		const tokenRow = await env.DB.prepare("SELECT id FROM api_tokens WHERE token_hash = ?")
			.bind(await hashToken(token))
			.first<{ id: string }>();
		expect(tokenRow).not.toBeNull();
		const tokenId = tokenRow?.id as string;
		const makeSockets = (count: number) =>
			Array.from({ length: count }, () => ({
				deserializeAttachment: () => ({
					userId,
					workspaceId,
					role: "member",
					visibleProjectIds: [projectId],
					subscribedAt: 0,
					snapshotAt: Math.floor(Date.now() / 1000),
					credential: { tokenId, expiresAt: null },
					client: "mcp",
				}),
			}));
		const makeRequest = () =>
			new Request("http://localhost/mcp-subscribe", {
				headers: {
					Upgrade: "websocket",
					"X-Internal-User-Id": userId,
					"X-Internal-Workspace-Id": workspaceId,
					"X-Internal-Token-Id": tokenId,
				},
			});

		const belowState = {
			acceptWebSocket: vi.fn(),
			getWebSockets: () => makeSockets(MAX_MCP_SUBSCRIPTIONS_PER_CREDENTIAL - 1),
		};
		const below = await new WorkspaceHub(
			belowState as unknown as DurableObjectState,
			env as unknown as Env
		).fetch(makeRequest());
		expect(below.status).toBe(101);

		const atCapState = {
			acceptWebSocket: vi.fn(),
			getWebSockets: () => makeSockets(MAX_MCP_SUBSCRIPTIONS_PER_CREDENTIAL),
		};
		const atCap = await new WorkspaceHub(
			atCapState as unknown as DurableObjectState,
			env as unknown as Env
		).fetch(makeRequest());
		expect(atCap.status).toBe(429);
		expect(atCapState.acceptWebSocket).not.toHaveBeenCalled();
	});
});
