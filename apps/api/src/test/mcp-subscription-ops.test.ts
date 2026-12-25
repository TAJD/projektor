import { createExecutionContext, env, SELF, waitOnExecutionContext } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../index";
import { type SocketAttachment, WorkspaceHub } from "../realtime/workspace-hub";
import { removeGroupGrant } from "../services/groups";
import type { ServiceCtx } from "../services/types";
import {
	authHeaders,
	type JsonRpcError,
	type JsonRpcResult,
	seedGroupGrant,
	seedIssue,
	seedProject,
	seedToken,
	seedWorkspaceRoles,
} from "./helpers";

// Operational guarantees around subscriptions: a normal admin revocation, and what the
// hub does with a stale MCP bridge when it cannot re-read access. The tests deliberately
// never call the hub's /revalidate endpoint themselves; the admin operation triggers it.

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

interface CommentsPayload {
	uri: string;
	viewer: string;
	cursor: string | null;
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

/**
 * Run an admin REST operation through the real app with an execution context, then wait
 * for its `waitUntil` hub revalidation to finish. This is the normal admin endpoint, not
 * the hub refresh endpoint.
 */
async function adminDelete(path: string, token: string, slug: string): Promise<Response> {
	const ctx = createExecutionContext();
	const res = await app.fetch(
		new Request(`http://localhost${path}`, {
			method: "DELETE",
			headers: authHeaders(token, slug),
		}),
		env,
		ctx
	);
	await waitOnExecutionContext(ctx);
	return res;
}

class SseReader {
	private reader: ReadableStreamDefaultReader<Uint8Array>;
	private buffer = "";
	private queue: Record<string, unknown>[] = [];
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
			if (data.length > 0) this.queue.push(JSON.parse(data) as Record<string, unknown>);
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

	async cancel(): Promise<void> {
		this.cancelUpstream?.();
		try {
			await this.reader.cancel();
		} catch {
			// The server may already have ended the stream.
		}
	}
}

interface BridgeSocket {
	closedWith: number | undefined;
	received: string[];
	attachment: () => SocketAttachment;
	serializeAttachment: (next: SocketAttachment) => void;
	deserializeAttachment: () => SocketAttachment;
	send: (message: string) => void;
	close: (code: number, reason?: string) => void;
}

function bridgeSocket(
	overrides: Partial<SocketAttachment> & Pick<SocketAttachment, "userId" | "workspaceId">
): BridgeSocket {
	let stored: SocketAttachment = {
		role: "member",
		visibleProjectIds: [],
		subscribedAt: Math.floor(Date.now() / 1000),
		snapshotAt: Math.floor(Date.now() / 1000),
		credential: null,
		client: "mcp",
		...overrides,
	};
	const received: string[] = [];
	const ws: BridgeSocket = {
		closedWith: undefined,
		received,
		attachment: () => structuredClone(stored),
		serializeAttachment: (next) => {
			stored = structuredClone(next);
		},
		deserializeAttachment: () => structuredClone(stored),
		send: (message) => {
			if (ws.closedWith !== undefined) throw new Error("closed");
			const parsed = JSON.parse(message) as { data?: { id?: string }; type?: string };
			received.push(parsed.data?.id ?? parsed.type ?? "unknown");
		},
		close: (code) => {
			ws.closedWith = code;
		},
	};
	return ws;
}

/** env.DB, with statements throwing while `shouldFail()` is true. */
function toggleableDb(shouldFail: () => boolean): D1Database {
	const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
		new Proxy(statement, {
			get(target, property) {
				const value = Reflect.get(target, property);
				if (typeof value !== "function") return value;
				if (property === "bind") return (...args: unknown[]) => wrap(value.apply(target, args));
				return async (...args: unknown[]) => {
					const result = await value.apply(target, args);
					if (shouldFail()) throw new Error("D1 unavailable");
					return result;
				};
			},
		});
	return { prepare: (sql: string) => wrap(env.DB.prepare(sql)) } as unknown as D1Database;
}

function hubNamespace(hub: WorkspaceHub): DurableObjectNamespace {
	return {
		idFromName: () => "hub",
		get: () => ({
			fetch: (url: string, init?: RequestInit) => hub.fetch(new Request(url, init)),
		}),
	} as unknown as DurableObjectNamespace;
}

describe("MCP subscription operations", () => {
	const originalHub = env.WORKSPACE_HUB;
	afterEach(() => {
		env.WORKSPACE_HUB = originalHub;
	});

	it("stops delivering after an admin removes the project grant through the group API", async () => {
		const roles = await seedWorkspaceRoles();
		const workspaceId = roles.workspace.id;
		const slug = roles.workspace.slug;
		const memberId = roles.member.user.id;
		const projectA = await seedProject(workspaceId, "REVA");
		const projectB = await seedProject(workspaceId, "KEEPB");
		const groupA = await seedGroupGrant(workspaceId, memberId, projectA.id, "member");
		await seedGroupGrant(workspaceId, memberId, projectB.id, "member");
		const issueA = await seedIssue(workspaceId, projectA.id, memberId, {
			title: "Revoked project issue",
		});
		const issueB = await seedIssue(workspaceId, projectB.id, memberId, {
			title: "Remaining project issue",
		});
		const commentsA = commentsUri(projectA.id, issueA.id);
		const commentsB = commentsUri(projectB.id, issueB.id);

		env.WORKSPACE_HUB = testHub();

		// A non-admin member reaches project A only through groupA's grant. A second token
		// keeps this test's reads under the per-token test rate limit.
		const readToken = await seedToken(workspaceId, memberId);
		expect(
			(await readResourceJson<CommentsPayload>(workspaceId, readToken, slug, commentsA)).uri
		).toBe(commentsA);
		expect(
			(await readResourceJson<CommentsPayload>(workspaceId, readToken, slug, commentsB)).uri
		).toBe(commentsB);

		const abort = new AbortController();
		const res = await openListen(
			workspaceId,
			roles.member.token,
			slug,
			[commentsA, commentsB],
			LISTEN_ID,
			abort.signal
		);
		expect(res.status).toBe(200);
		const sse = new SseReader(res, () => abort.abort());
		const ack = await sse.next();
		expect(ack.method).toBe("notifications/subscriptions/acknowledged");
		expect(
			(ack.params as { notifications: { resourceSubscriptions: string[] } }).notifications
				.resourceSubscriptions
		).toEqual([commentsA, commentsB]);

		// The owner removes groupA's grant on project A through the normal groups REST API.
		// The service revalidates the workspace hub; this test never calls /revalidate.
		const admin = await adminDelete(
			`/api/workspaces/${slug}/groups/${groupA.groupId}/grants/${projectA.id}`,
			roles.owner.token,
			slug
		);
		expect(admin.status).toBe(200);
		expect(await admin.json()).toEqual({ ok: true });

		// Reads recheck project access per request, so the revoked resource is already gone.
		const revoked = await readResourceError(workspaceId, readToken, slug, commentsA);
		expect(revoked.error.code).toBe(-32602);
		expect(revoked.error.message).toBe("Resource not found");
		expect(
			(await readResourceJson<CommentsPayload>(workspaceId, readToken, slug, commentsB)).uri
		).toBe(commentsB);

		// Removing the grant does not close a bridge that still has one visible project:
		// the hub narrows the socket's filter. Events for A are broadcast first; if they
		// were still delivered they would precede the two B hints on the same bridge.
		const eventA = crypto.randomUUID();
		const eventB1 = crypto.randomUUID();
		const eventB2 = crypto.randomUUID();
		await broadcastEvent(workspaceId, {
			type: "comment.created",
			projectId: projectA.id,
			data: { id: eventA, issueId: issueA.id, authorId: memberId },
		});
		await broadcastEvent(workspaceId, {
			type: "comment.created",
			projectId: projectB.id,
			data: { id: eventB1, issueId: issueB.id, authorId: memberId },
		});
		await broadcastEvent(workspaceId, {
			type: "comment.created",
			projectId: projectB.id,
			data: { id: eventB2, issueId: issueB.id, authorId: memberId },
		});

		const first = await sse.next();
		const second = await sse.next();
		expect(first.method).toBe("notifications/resources/updated");
		expect(second.method).toBe("notifications/resources/updated");
		expect((first.params as { uri: string }).uri).toBe(commentsB);
		expect((second.params as { uri: string }).uri).toBe(commentsB);
		// The stream is still open (two hints arrived, no completion): grant removal only
		// narrows the hub filter, while the live stream stays usable for project B.
		await sse.cancel();
	});

	it("skips a stale MCP bridge when refresh fails, then applies revocation on recovery", async () => {
		const roles = await seedWorkspaceRoles();
		const workspaceId = roles.workspace.id;
		const memberId = roles.member.user.id;
		const projectA = await seedProject(workspaceId, "STALEA");
		const projectB = await seedProject(workspaceId, "STALEB");
		const groupA = await seedGroupGrant(workspaceId, memberId, projectA.id, "member");
		await seedGroupGrant(workspaceId, memberId, projectB.id, "member");
		const issueA = await seedIssue(workspaceId, projectA.id, memberId);
		const issueB = await seedIssue(workspaceId, projectB.id, memberId);
		const now = Math.floor(Date.now() / 1000);
		const shared = {
			userId: memberId,
			workspaceId,
			visibleProjectIds: [projectA.id, projectB.id],
			filters: { projects: [projectA.id, projectB.id], eventTypes: ["comment.*"] },
			credential: null,
		};
		// 301 seconds old: just past SNAPSHOT_TTL_SECONDS=300.
		const stale = bridgeSocket({ ...shared, snapshotAt: now - 301 });
		const fresh = bridgeSocket({ ...shared, snapshotAt: now });
		let failRefresh = true;
		const state = { acceptWebSocket: vi.fn(), getWebSockets: () => [stale, fresh] };
		const hub = new WorkspaceHub(
			state as unknown as DurableObjectState,
			{ ...env, DB: toggleableDb(() => failRefresh) } as unknown as Env
		);

		// The stale socket needs a refresh before any delivery. The refresh fails, so it is
		// skipped (fail-closed) while the fresh socket is still within the 300s window and
		// continues to receive using its last snapshot.
		const during = crypto.randomUUID();
		const duringResult = await hub.broadcast({
			type: "comment.created",
			workspaceId,
			projectId: projectA.id,
			data: { id: during, issueId: issueA.id, authorId: memberId },
			timestamp: now,
		});
		expect(duringResult.recipientCount).toBe(1);
		expect(stale.received).toEqual([]);
		expect(stale.closedWith).toBeUndefined();
		expect(fresh.received).toEqual([during]);
		expect(stale.attachment().visibleProjectIds).toEqual([projectA.id, projectB.id]);

		// Once the database is readable again, the normal admin service removes project A.
		// Its revalidation refreshes both snapshots; neither socket is closed because the
		// member can still see project B.
		failRefresh = false;
		const ownerCtx: ServiceCtx = {
			db: env.DB,
			kv: env.KV,
			r2: env.R2,
			workspaceId,
			userId: roles.owner.user.id,
			role: "owner",
			workspaceHub: hubNamespace(hub),
		};
		await removeGroupGrant(ownerCtx, groupA.groupId, projectA.id);
		expect(stale.attachment().visibleProjectIds).toEqual([projectB.id]);
		expect(stale.attachment().filters?.projects).toEqual([projectB.id]);
		expect(stale.closedWith).toBeUndefined();

		const afterB = crypto.randomUUID();
		const afterA = crypto.randomUUID();
		const bResult = await hub.broadcast({
			type: "comment.created",
			workspaceId,
			projectId: projectB.id,
			data: { id: afterB, issueId: issueB.id, authorId: memberId },
			timestamp: now,
		});
		const aResult = await hub.broadcast({
			type: "comment.created",
			workspaceId,
			projectId: projectA.id,
			data: { id: afterA, issueId: issueA.id, authorId: memberId },
			timestamp: now,
		});
		expect(bResult.recipientCount).toBe(2);
		expect(aResult.recipientCount).toBe(0);
		expect(stale.received).toEqual([afterB]);
		expect(fresh.received).toEqual([during, afterB]);
	});
});
