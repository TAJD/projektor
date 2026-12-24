import { env, SELF } from "cloudflare:test";
import type { RealtimeEvent } from "@projektor/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createListenResponse, type ListenResponseOptions } from "../mcp/subscriptions";
import { MAX_MCP_SUBSCRIPTIONS_PER_CREDENTIAL } from "../realtime/workspace-hub";
import type { ServiceCtx } from "../services/types";
import {
	authHeaders,
	type JsonRpcError,
	seedGroupGrant,
	seedIssue,
	seedIssueFixture,
	seedProject,
} from "./helpers";

// Transport-level tests for the `subscriptions/listen` bridge. They replace the
// WorkspaceHub with a controllable fake so handshake ordering, hub failures,
// buffering/coalescing and socket cleanup can be observed directly.

const MODERN_VERSION = "2026-07-28";
const LISTEN_ID = 21;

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

class SseReader {
	private reader: ReadableStreamDefaultReader<Uint8Array>;
	private buffer = "";
	private queue: Record<string, unknown>[] = [];
	private decoder = new TextDecoder();
	private done = false;
	private error: unknown = null;
	private waiters: Array<() => void> = [];

	constructor(response: Response) {
		if (!response.body) throw new Error("SSE response has no body");
		this.reader = response.body.getReader();
		void this.pump();
	}

	private async pump(): Promise<void> {
		try {
			while (true) {
				const result = await this.reader.read();
				if (result.done) {
					this.done = true;
					this.notify();
					return;
				}
				this.buffer += this.decoder.decode(result.value, { stream: true });
				this.drain();
				this.notify();
			}
		} catch (err) {
			this.error = err;
			this.done = true;
			this.notify();
		}
	}

	private notify(): void {
		for (const waiter of this.waiters.splice(0)) waiter();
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

	private async waitForChange(deadline: number): Promise<void> {
		while (!this.done && !this.error && this.queue.length === 0) {
			const remaining = deadline - Date.now();
			if (remaining <= 0) throw new Error("SSE_READ_TIMEOUT");
			let waiter: (() => void) | null = null;
			await new Promise<void>((resolve) => {
				const timer = setTimeout(() => {
					if (waiter) this.waiters = this.waiters.filter((entry) => entry !== waiter);
					resolve();
				}, remaining);
				waiter = () => {
					clearTimeout(timer);
					resolve();
				};
				this.waiters.push(waiter);
			});
		}
	}

	async next(timeoutMs = 4000): Promise<Record<string, unknown>> {
		const deadline = Date.now() + timeoutMs;
		while (true) {
			this.drain();
			if (this.queue.length > 0) return this.queue.shift() as Record<string, unknown>;
			if (this.error) throw this.error;
			if (this.done) throw new Error("SSE stream ended before the expected message");
			await this.waitForChange(deadline);
		}
	}

	async expectEnd(timeoutMs = 4000): Promise<void> {
		const deadline = Date.now() + timeoutMs;
		while (true) {
			this.drain();
			if (this.queue.length > 0) {
				throw new Error(`unexpected SSE message before end: ${JSON.stringify(this.queue[0])}`);
			}
			if (this.error) throw this.error;
			if (this.done) return;
			await this.waitForChange(deadline);
		}
	}

	async expectNoMessage(timeoutMs = 200): Promise<void> {
		this.drain();
		if (this.queue.length > 0) {
			throw new Error(`unexpected SSE message: ${JSON.stringify(this.queue[0])}`);
		}
		const deadline = Date.now() + timeoutMs;
		try {
			await this.waitForChange(deadline);
		} catch (err) {
			if (err instanceof Error && err.message === "SSE_READ_TIMEOUT") return;
			throw err;
		}
		if (this.error) throw this.error;
		if (this.done) throw new Error("SSE stream ended while expecting silence");
		if (this.queue.length > 0) {
			throw new Error(`unexpected SSE message: ${JSON.stringify(this.queue[0])}`);
		}
	}

	async cancel(): Promise<void> {
		try {
			await this.reader.cancel();
		} catch {
			// The server may already have ended the stream.
		}
	}
}

async function waitFor(
	condition: () => boolean,
	description: string,
	timeoutMs = 2000
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

type FakeListener = EventListenerOrEventListenerObject;

// Wraps the bridge side of a WebSocketPair so a test can observe every message the
// bridge receives and every close() the bridge calls, without changing the bridge.
class TrackedClientSocket {
	readonly closeCalls: Array<{ code: number | undefined; reason: string | undefined }> = [];
	readonly receivedMessages: string[] = [];
	private closeRecorded = false;
	private trackingAdded = false;

	constructor(
		private readonly inner: WebSocket,
		private readonly options: { failSend?: boolean; onClose?: () => void } = {}
	) {}

	accept(): void {
		this.inner.accept();
	}

	send(data: string): void {
		if (this.options.failSend) throw new Error("simulated subscribe send failure");
		this.inner.send(data);
	}

	close(code?: number, reason?: string): void {
		this.closeCalls.push({ code, reason });
		if (!this.closeRecorded) {
			this.closeRecorded = true;
			this.options.onClose?.();
		}
		try {
			this.inner.close(code, reason);
		} catch {
			// Already closed.
		}
	}

	addEventListener(
		type: string,
		listener: FakeListener | null,
		options?: boolean | AddEventListenerOptions
	): void {
		if (!listener) return;
		if (type === "message" && !this.trackingAdded) {
			this.trackingAdded = true;
			this.inner.addEventListener("message", (event: MessageEvent) => {
				if (typeof event.data === "string") this.receivedMessages.push(event.data);
			});
		}
		const inner = this.inner as unknown as {
			addEventListener(
				type: string,
				listener: EventListener,
				options?: boolean | AddEventListenerOptions
			): void;
		};
		inner.addEventListener(type, listener as EventListener, options);
	}

	removeEventListener(
		type: string,
		listener: FakeListener | null,
		options?: boolean | EventListenerOptions
	): void {
		if (!listener) return;
		const inner = this.inner as unknown as {
			removeEventListener(
				type: string,
				listener: EventListener,
				options?: boolean | EventListenerOptions
			): void;
		};
		inner.removeEventListener(type, listener as EventListener, options);
	}
}

interface SubscribeMessage {
	action: "subscribe";
	projects?: string[];
	eventTypes?: string[];
}

interface FakeConnection {
	index: number;
	server: WebSocket;
	socket: TrackedClientSocket;
	subscription: SubscribeMessage | null;
	subscribed: Promise<SubscribeMessage>;
	serverClosed: Promise<{ code: number; reason: string }>;
	timings: { subscribeReceivedAt?: number; subscribedSentAt?: number };
	send(message: unknown): void;
	sendEvent(event: RealtimeEvent): void;
	sendSubscribed(filters: unknown): void;
	closeFromServer(code: number, reason: string): void;
}

interface FakeHubOptions {
	upgrade?: (request: Request) => Response | Promise<Response>;
	respond?: (conn: FakeConnection, subscribe: SubscribeMessage) => void;
	cap?: number;
	failSend?: boolean;
}

class FakeHub {
	readonly connections: FakeConnection[] = [];
	readonly requests: Request[] = [];
	private readonly connectionWaiters: Array<() => void> = [];
	private openCount = 0;

	constructor(private readonly options: FakeHubOptions = {}) {}

	namespace(): DurableObjectNamespace {
		return {
			idFromName: (name: string) => name,
			get: () => ({ fetch: (request: Request) => this.fetch(request) }),
		} as unknown as DurableObjectNamespace;
	}

	async waitForConnection(index = 0): Promise<FakeConnection> {
		while (this.connections.length <= index) {
			await new Promise<void>((resolve) => this.connectionWaiters.push(resolve));
		}
		return this.connections[index];
	}

	closeAll(): void {
		for (const conn of this.connections) {
			try {
				conn.closeFromServer(1000, "Test cleanup");
			} catch {
				// Already closed.
			}
		}
	}

	async fetch(request: Request): Promise<Response> {
		this.requests.push(request);
		if (this.options.upgrade) return await this.options.upgrade(request);
		if (this.options.cap !== undefined && this.openCount >= this.options.cap) {
			return new Response("Too many active subscriptions", { status: 429 });
		}

		const pair = new WebSocketPair();
		const [client, server] = Object.values(pair);
		server.accept();
		this.openCount += 1;

		let released = false;
		const release = () => {
			if (released) return;
			released = true;
			this.openCount -= 1;
		};
		const socket = new TrackedClientSocket(client, {
			failSend: this.options.failSend,
			onClose: release,
		});

		let resolveSubscribed!: (message: SubscribeMessage) => void;
		const subscribed = new Promise<SubscribeMessage>((resolve) => {
			resolveSubscribed = resolve;
		});
		let resolveServerClosed!: (info: { code: number; reason: string }) => void;
		const serverClosed = new Promise<{ code: number; reason: string }>((resolve) => {
			resolveServerClosed = resolve;
		});

		const conn: FakeConnection = {
			index: this.connections.length,
			server,
			socket,
			subscription: null,
			subscribed,
			serverClosed,
			timings: {},
			send: (message: unknown) => server.send(JSON.stringify(message)),
			sendEvent: (event: RealtimeEvent) => server.send(JSON.stringify(event)),
			sendSubscribed: (filters: unknown) => {
				conn.timings.subscribedSentAt ??= performance.now();
				server.send(
					JSON.stringify({
						type: "subscribed",
						filters,
						timestamp: Math.floor(Date.now() / 1000),
					})
				);
			},
			closeFromServer: (code: number, reason: string) => server.close(code, reason),
		};

		server.addEventListener("close", (event: CloseEvent) => {
			release();
			resolveServerClosed({ code: event.code, reason: event.reason });
		});
		server.addEventListener("error", () => {
			release();
		});
		server.addEventListener("message", (event: MessageEvent) => {
			if (typeof event.data !== "string") return;
			let parsed: unknown;
			try {
				parsed = JSON.parse(event.data);
			} catch {
				return;
			}
			if (!isRecord(parsed) || parsed.action !== "subscribe") return;
			const subscribe = parsed as unknown as SubscribeMessage;
			conn.subscription = subscribe;
			conn.timings.subscribeReceivedAt ??= performance.now();
			resolveSubscribed(subscribe);
			if (this.options.respond) {
				this.options.respond(conn, subscribe);
			} else {
				conn.sendSubscribed({
					projects: subscribe.projects ?? [],
					eventTypes: subscribe.eventTypes ?? [],
				});
			}
		});

		this.connections.push(conn);
		for (const notify of this.connectionWaiters.splice(0)) notify();
		// A minimal response-shaped object: the bridge only reads status and webSocket.
		return { status: 101, webSocket: socket } as unknown as Response;
	}
}

const originalHub = env.WORKSPACE_HUB;
const activeHubs: FakeHub[] = [];
const activeReaders: SseReader[] = [];

function createFakeHub(options: FakeHubOptions = {}): FakeHub {
	const hub = new FakeHub(options);
	activeHubs.push(hub);
	return hub;
}

function trackReader(reader: SseReader): SseReader {
	activeReaders.push(reader);
	return reader;
}

function humanCtx(fixture: { workspaceId: string; slug: string; userId: string }): ServiceCtx {
	return {
		db: env.DB,
		kv: env.KV,
		r2: env.R2,
		workspaceId: fixture.workspaceId,
		workspaceSlug: fixture.slug,
		userId: fixture.userId,
		role: "member",
		authKind: "human",
		auth: { kind: "human", method: "access" },
	} as unknown as ServiceCtx;
}

function openListen(
	ctx: ServiceCtx,
	hub: DurableObjectNamespace | undefined,
	uris: string[],
	overrides: Partial<Omit<ListenResponseOptions, "ctx" | "params" | "hub">> = {}
): Promise<Response> {
	return createListenResponse({
		ctx,
		subscriptionId: LISTEN_ID,
		params: { notifications: { resourceSubscriptions: uris } },
		hub,
		serverVersion: "test",
		...overrides,
	});
}

async function expectJsonRpcError(
	response: Response,
	expected: {
		status: number;
		code: number;
		reason?: string;
		retryable?: boolean;
		messageContains?: string;
	}
): Promise<JsonRpcError> {
	const contentType = response.headers.get("content-type") ?? "";
	if (!contentType.includes("application/json")) {
		try {
			await response.body?.cancel();
		} catch {
			// Best-effort cleanup for the pre-fix run.
		}
		throw new Error(
			`expected a JSON error, received status ${response.status} (${contentType || "no content-type"})`
		);
	}
	expect(response.status).toBe(expected.status);
	const body = (await response.json()) as JsonRpcError;
	expect(body.jsonrpc).toBe("2.0");
	expect(body.error.code).toBe(expected.code);
	if (expected.messageContains !== undefined) {
		expect(body.error.message).toContain(expected.messageContains);
	}
	const data = body.error.data as { reason?: string; retryable?: boolean } | undefined;
	if (expected.reason !== undefined) expect(data?.reason).toBe(expected.reason);
	if (expected.retryable !== undefined) expect(data?.retryable).toBe(expected.retryable);
	return body;
}

function commentEvent(
	workspaceId: string,
	projectId: string,
	issueId: string,
	authorId: string
): RealtimeEvent {
	return {
		type: "comment.created",
		workspaceId,
		projectId,
		data: { id: crypto.randomUUID(), issueId, authorId },
		timestamp: Math.floor(Date.now() / 1000),
	};
}

function issueUpdatedEvent(workspaceId: string, projectId: string, issueId: string): RealtimeEvent {
	return {
		type: "issue.updated",
		workspaceId,
		projectId,
		data: { id: issueId },
		timestamp: Math.floor(Date.now() / 1000),
	};
}

async function readResource(
	workspaceId: string,
	token: string,
	slug: string,
	uri: string
): Promise<Record<string, unknown>> {
	const response = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers: {
			...authHeaders(token, slug),
			"MCP-Protocol-Version": MODERN_VERSION,
			"Mcp-Method": "resources/read",
			"Mcp-Name": uri,
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "resources/read",
			params: { uri, _meta: modernMeta() },
		}),
	});
	expect(response.status).toBe(200);
	const body = (await response.json()) as { result?: unknown; error?: unknown };
	expect(body.error).toBeUndefined();
	return body as Record<string, unknown>;
}

describe("MCP subscription transport handshake and delivery", () => {
	let fixture: Awaited<ReturnType<typeof seedIssueFixture>>;
	let ctx: ServiceCtx;
	let comments: string;
	let issue: string;

	beforeEach(async () => {
		fixture = await seedIssueFixture({ role: "member" });
		ctx = humanCtx(fixture);
		comments = commentsUri(fixture.projectId, fixture.issueId);
		issue = issueUri(fixture.projectId, fixture.issueId);
		env.WORKSPACE_HUB = originalHub;
	});

	afterEach(async () => {
		for (const reader of activeReaders.splice(0)) await reader.cancel();
		for (const hub of activeHubs.splice(0)) hub.closeAll();
		env.WORKSPACE_HUB = originalHub;
	});

	it("acknowledges only after the hub applies and validates the filters", async () => {
		const hub = createFakeHub({ respond: () => {} });
		let resolved = false;
		const responsePromise = openListen(ctx, hub.namespace(), [comments]).then((response) => {
			resolved = true;
			return response;
		});

		const conn = await hub.waitForConnection();
		const subscription = await conn.subscribed;
		expect(subscription).toMatchObject({
			action: "subscribe",
			projects: [fixture.projectId],
			eventTypes: ["comment.*"],
		});
		await new Promise((resolve) => setTimeout(resolve, 25));
		const resolvedBeforeReply = resolved;
		conn.sendSubscribed({ projects: [fixture.projectId], eventTypes: ["comment.*"] });
		const response = await responsePromise;

		expect(resolvedBeforeReply).toBe(false);
		expect(resolved).toBe(true);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/event-stream");
		const sse = trackReader(new SseReader(response));
		const ack = await sse.next();
		expect(ack.method).toBe("notifications/subscriptions/acknowledged");
		const ackParams = ack.params as {
			_meta: Record<string, unknown>;
			notifications: { resourceSubscriptions: string[] };
		};
		expect(ackParams._meta["io.modelcontextprotocol/subscriptionId"]).toBe(LISTEN_ID);
		expect(ackParams.notifications.resourceSubscriptions).toEqual([comments]);
		await sse.cancel();
	});

	it("accepts a project-filtered subset and ignores events for unaccepted URIs", async () => {
		const projectB = await seedProject(fixture.workspaceId, "B");
		const issueB = await seedIssue(fixture.workspaceId, projectB.id, fixture.userId, {
			title: "Second project issue",
		});
		await seedGroupGrant(fixture.workspaceId, fixture.userId, projectB.id, "member");
		const commentsB = commentsUri(projectB.id, issueB.id);

		const hub = createFakeHub({
			respond: (conn) => {
				// Effective filters keep only project A and only comment events.
				conn.sendSubscribed({
					projects: [fixture.projectId],
					eventTypes: ["comment.*"],
				});
			},
		});
		const response = await openListen(ctx, hub.namespace(), [comments, commentsB, issue]);
		expect(response.status).toBe(200);
		const conn = await hub.waitForConnection();
		await conn.subscribed;
		expect(conn.subscription).toMatchObject({
			projects: [fixture.projectId, projectB.id],
			eventTypes: ["comment.*", "issue.*", "lease.*"],
		});

		const sse = trackReader(new SseReader(response));
		const ack = await sse.next();
		const ackParams = ack.params as { notifications: { resourceSubscriptions: string[] } };
		expect(ackParams.notifications.resourceSubscriptions).toEqual([comments]);

		// Filtered-out project, then an uncovered kind (issue URI needs lease.* too),
		// then the accepted URI. Only the accepted URI may be notified.
		conn.sendEvent(commentEvent(fixture.workspaceId, projectB.id, issueB.id, fixture.userId));
		conn.sendEvent(issueUpdatedEvent(fixture.workspaceId, fixture.projectId, fixture.issueId));
		conn.sendEvent(
			commentEvent(fixture.workspaceId, fixture.projectId, fixture.issueId, fixture.userId)
		);
		const note = await sse.next();
		const noteParams = note.params as { uri: string };
		expect(noteParams.uri).toBe(comments);
		await sse.expectNoMessage(150);
		await sse.cancel();
	});

	it("acknowledges nothing and releases the bridge when effective filters exclude every URI", async () => {
		const cases: Array<{ label: string; uris: string[]; filters: unknown }> = [
			{
				label: "empty project filter",
				uris: [comments],
				filters: { projects: [], eventTypes: ["comment.*"] },
			},
			{
				label: "partial event-type filter",
				uris: [comments, issue],
				// An issue URI needs both issue.* and lease.*; comments needs comment.*.
				filters: { projects: [fixture.projectId], eventTypes: ["issue.*"] },
			},
		];
		for (const entry of cases) {
			const hub = createFakeHub({
				respond: (conn) => conn.sendSubscribed(entry.filters),
			});
			const response = await openListen(ctx, hub.namespace(), entry.uris);
			expect(response.status, entry.label).toBe(200);
			expect(response.headers.get("content-type"), entry.label).toContain("text/event-stream");
			const sse = trackReader(new SseReader(response));
			const ack = await sse.next();
			const ackParams = ack.params as { notifications: { resourceSubscriptions: string[] } };
			expect(ackParams.notifications.resourceSubscriptions, entry.label).toEqual([]);
			const completion = await sse.next();
			expect(completion.id, entry.label).toBe(LISTEN_ID);
			expect((completion.result as { resultType: string }).resultType, entry.label).toBe(
				"complete"
			);
			await sse.expectEnd();
			const conn = await hub.waitForConnection();
			expect(conn.socket.closeCalls, entry.label).toContainEqual({
				code: 1000,
				reason: "No accepted subscriptions",
			});
		}
	});

	it("returns distinct pre-SSE errors for hub upgrade refusals and quota", async () => {
		const hubCases: Array<{
			label: string;
			hub: (factory: (options: FakeHubOptions) => FakeHub) => FakeHub;
			expected: Parameters<typeof expectJsonRpcError>[1];
		}> = [
			{
				label: "connection error",
				hub: (factory) =>
					factory({
						upgrade: () => {
							throw new Error("hub connection failed");
						},
					}),
				expected: {
					status: 503,
					code: -32000,
					reason: "hub_unavailable",
					retryable: true,
				},
			},
			{
				label: "refused upgrade",
				hub: (factory) => factory({ upgrade: () => new Response("Unavailable", { status: 503 }) }),
				expected: {
					status: 503,
					code: -32000,
					reason: "hub_unavailable",
					retryable: true,
				},
			},
			{
				label: "hub forbidden",
				hub: (factory) => factory({ upgrade: () => new Response("Forbidden", { status: 403 }) }),
				expected: {
					status: 403,
					code: -32003,
					reason: "hub_forbidden",
				},
			},
		];
		for (const entry of hubCases) {
			const response = await openListen(ctx, entry.hub(createFakeHub).namespace(), [comments]);
			await expectJsonRpcError(response, entry.expected);
		}

		const quotaHub = createFakeHub({
			upgrade: () => new Response("Too many active subscriptions", { status: 429 }),
		});
		const quotaResponse = await openListen(ctx, quotaHub.namespace(), [comments]);
		const quotaBody = await expectJsonRpcError(quotaResponse, {
			status: 429,
			code: -32000,
			messageContains: "Too many active subscriptions",
		});
		// The 429 body keeps its existing shape (limit alongside error).
		expect((quotaBody as unknown as { data: { limit: number } }).data.limit).toBe(
			MAX_MCP_SUBSCRIPTIONS_PER_CREDENTIAL
		);
	});

	it("returns a pre-SSE error and releases the hub socket when subscribe sending fails", async () => {
		const hub = createFakeHub({ failSend: true });
		const response = await openListen(ctx, hub.namespace(), [comments]);
		await expectJsonRpcError(response, {
			status: 503,
			code: -32000,
			reason: "subscribe_send_failed",
			retryable: true,
		});
		expect(hub.connections).toHaveLength(1);
		const conn = await hub.waitForConnection();
		expect(conn.subscription).toBeNull();
		expect(conn.socket.closeCalls).toContainEqual({
			code: 1000,
			reason: "Subscribe send failed",
		});
	});

	it("returns a pre-SSE error when the hub does not acknowledge in time", async () => {
		const hub = createFakeHub({ respond: () => {} });
		let resolved = false;
		const responsePromise = openListen(ctx, hub.namespace(), [comments], {
			hubReplyTimeoutMs: 30,
		}).then((response) => {
			resolved = true;
			return response;
		});
		const conn = await hub.waitForConnection();
		await conn.subscribed;
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(resolved).toBe(false);

		const response = await responsePromise;
		await expectJsonRpcError(response, {
			status: 503,
			code: -32000,
			reason: "hub_reply_timeout",
			retryable: true,
		});
		expect(conn.socket.closeCalls).toContainEqual({
			code: 1000,
			reason: "Subscribe reply timed out",
		});
	});

	it("rejects absent or malformed hub filters without acknowledging anything", async () => {
		const malformed: Array<{ label: string; filters: unknown }> = [
			{ label: "absent", filters: undefined },
			{ label: "null", filters: null },
			{ label: "array", filters: [] },
			{ label: "missing projects", filters: { eventTypes: ["comment.*"] } },
			{ label: "missing event types", filters: { projects: [fixture.projectId] } },
			{ label: "wrong projects", filters: { projects: "all", eventTypes: ["comment.*"] } },
			{
				label: "wrong event types",
				filters: { projects: [fixture.projectId], eventTypes: "comment.*" },
			},
			{
				label: "non-string project",
				filters: { projects: [fixture.projectId, 7], eventTypes: ["comment.*"] },
			},
		];
		for (const entry of malformed) {
			const hub = createFakeHub({
				respond: (conn) => conn.sendSubscribed(entry.filters),
			});
			const response = await openListen(ctx, hub.namespace(), [comments], {
				hubReplyTimeoutMs: 500,
			});
			await expectJsonRpcError(response, {
				status: 503,
				code: -32000,
				reason: "invalid_hub_reply",
				retryable: true,
			});
			const conn = await hub.waitForConnection();
			expect(conn.socket.closeCalls, entry.label).toContainEqual({
				code: 1000,
				reason: "Subscribe reply invalid",
			});
		}
	});

	it("returns a pre-SSE error when the hub closes before acknowledging", async () => {
		const deniedHub = createFakeHub({
			respond: (conn) => conn.closeFromServer(1008, "Access revoked"),
		});
		const denied = await openListen(ctx, deniedHub.namespace(), [comments]);
		await expectJsonRpcError(denied, {
			status: 403,
			code: -32003,
			reason: "hub_access_revoked",
		});

		const closedHub = createFakeHub({
			respond: (conn) => conn.closeFromServer(1000, "Closed"),
		});
		const closed = await openListen(ctx, closedHub.namespace(), [comments]);
		await expectJsonRpcError(closed, {
			status: 503,
			code: -32000,
			reason: "hub_closed",
			retryable: true,
		});
	});

	it("buffers handshake events and drops those outside the acknowledged filters", async () => {
		const hub = createFakeHub({
			respond: (conn) => {
				// The issue event matches a requested URI but the hub's effective event
				// filter later excludes the issue kind; the comment event is accepted.
				conn.sendEvent(issueUpdatedEvent(fixture.workspaceId, fixture.projectId, fixture.issueId));
				conn.sendEvent(
					commentEvent(fixture.workspaceId, fixture.projectId, fixture.issueId, fixture.userId)
				);
				setTimeout(
					() =>
						conn.sendSubscribed({
							projects: [fixture.projectId],
							eventTypes: ["comment.*"],
						}),
					15
				);
			},
		});
		const response = await openListen(ctx, hub.namespace(), [comments, issue]);
		expect(response.status).toBe(200);
		const sse = trackReader(new SseReader(response));
		const ack = await sse.next();
		expect(ack.method).toBe("notifications/subscriptions/acknowledged");
		const ackParams = ack.params as { notifications: { resourceSubscriptions: string[] } };
		expect(ackParams.notifications.resourceSubscriptions).toEqual([comments]);
		const note = await sse.next();
		const noteParams = note.params as { uri: string };
		expect(note.method).toBe("notifications/resources/updated");
		expect(noteParams.uri).toBe(comments);
		await sse.expectNoMessage(150);
		await sse.cancel();
	});

	it("delivers events that arrive while the client is reading a resource", async () => {
		const hub = createFakeHub();
		const response = await openListen(ctx, hub.namespace(), [comments]);
		const conn = await hub.waitForConnection();
		await conn.subscribed;
		const sse = trackReader(new SseReader(response));
		await sse.next();

		const readPromise = readResource(fixture.workspaceId, fixture.token, fixture.slug, comments);
		conn.sendEvent(
			commentEvent(fixture.workspaceId, fixture.projectId, fixture.issueId, fixture.userId)
		);
		await readPromise;
		const note = await sse.next();
		const noteParams = note.params as { uri: string };
		expect(note.method).toBe("notifications/resources/updated");
		expect(noteParams.uri).toBe(comments);
		await sse.cancel();
	});

	it("coalesces a busy-project burst and keeps the bridge bounded", async () => {
		const otherIssue = await seedIssue(fixture.workspaceId, fixture.projectId, fixture.userId, {
			title: "Another issue in the same project",
		});
		const hub = createFakeHub();
		const response = await openListen(ctx, hub.namespace(), [issue, comments]);
		const conn = await hub.waitForConnection();
		await conn.subscribed;
		const subscribedReceivedAt = conn.timings.subscribeReceivedAt ?? Number.NaN;
		const subscribedSentAt = conn.timings.subscribedSentAt ?? Number.NaN;
		const responseReturnedAt = performance.now();

		// 200 hub events for another issue in the same project, then 10 for the watched
		// issue (5 comment events and 5 issue events). The fake hub filters by project
		// only, so every one of these 210 messages reaches the bridge.
		const others: RealtimeEvent[] = [];
		for (let index = 0; index < 200; index += 1) {
			others.push(
				index % 2 === 0
					? commentEvent(fixture.workspaceId, fixture.projectId, otherIssue.id, fixture.userId)
					: issueUpdatedEvent(fixture.workspaceId, fixture.projectId, otherIssue.id)
			);
		}
		const watched: RealtimeEvent[] = [];
		for (let index = 0; index < 5; index += 1) {
			watched.push(
				commentEvent(fixture.workspaceId, fixture.projectId, fixture.issueId, fixture.userId)
			);
		}
		for (let index = 0; index < 5; index += 1) {
			watched.push(issueUpdatedEvent(fixture.workspaceId, fixture.projectId, fixture.issueId));
		}
		for (const event of [...others, ...watched]) conn.sendEvent(event);

		await waitFor(
			() => conn.socket.receivedMessages.length >= 1 + 210,
			"all 210 hub events to reach the bridge"
		);
		const eventMessages = conn.socket.receivedMessages.filter((raw) => {
			const parsed = JSON.parse(raw) as { type?: string };
			return parsed.type !== "subscribed";
		});
		expect(eventMessages).toHaveLength(210);

		const sse = trackReader(new SseReader(response));
		const ack = await sse.next();
		expect(ack.method).toBe("notifications/subscriptions/acknowledged");
		const ackReadAt = performance.now();
		const ackParams = ack.params as { notifications: { resourceSubscriptions: string[] } };
		expect(ackParams.notifications.resourceSubscriptions).toEqual([issue, comments]);

		const first = await sse.next();
		const second = await sse.next();
		const firstUri = (first.params as { uri: string }).uri;
		const secondUri = (second.params as { uri: string }).uri;
		expect([firstUri, secondUri]).toEqual([comments, issue]);
		await sse.expectNoMessage(150);

		console.log(
			"SUB_TRANSPORT_MEASUREMENT " +
				JSON.stringify({
					watchedUris: 2,
					otherIssueHubEvents: 200,
					watchedIssueHubEvents: 10,
					hubMessagesDeliveredToBridge: 210,
					hubMessagesIncludingSubscribedReply: 211,
					sseNotificationsForWatchedUris: 2,
					firstAckOrder: {
						subscribeReceivedAt: subscribedReceivedAt,
						subscribedSentAt,
						responseReturnedAt,
						ackReadAt,
						subscribeToResponseMs: responseReturnedAt - subscribedReceivedAt,
						responseToAckReadMs: ackReadAt - responseReturnedAt,
					},
				})
		);
		expect(subscribedReceivedAt).toBeLessThanOrEqual(subscribedSentAt);
		expect(subscribedSentAt).toBeLessThanOrEqual(responseReturnedAt);
		expect(responseReturnedAt).toBeLessThanOrEqual(ackReadAt);
		await sse.cancel();
	});

	it("ends a stalled consumer with a completion and releases the hub socket", async () => {
		const hub = createFakeHub();
		const response = await openListen(ctx, hub.namespace(), [issue, comments], {
			stallTimeoutMs: 40,
			maxDurationMs: 5000,
		});
		const conn = await hub.waitForConnection();
		await conn.subscribed;

		// Do not read the SSE stream at all. Instead of growing an unbounded queue, the
		// bridge coalesces the hints to one per accepted URI and then closes the stream
		// with a completion after the stall timeout.
		for (let index = 0; index < 50; index += 1) {
			conn.sendEvent(
				commentEvent(fixture.workspaceId, fixture.projectId, fixture.issueId, fixture.userId)
			);
			conn.sendEvent(issueUpdatedEvent(fixture.workspaceId, fixture.projectId, fixture.issueId));
		}
		await waitFor(
			() => conn.socket.closeCalls.length > 0,
			"the stalled bridge to close its hub socket",
			2000
		);
		expect(conn.socket.closeCalls).toContainEqual({
			code: 1000,
			reason: "Subscription consumer stalled",
		});

		const sse = trackReader(new SseReader(response));
		const ack = await sse.next();
		expect(ack.method).toBe("notifications/subscriptions/acknowledged");
		const completion = await sse.next();
		expect(completion.id).toBe(LISTEN_ID);
		expect((completion.result as { resultType: string }).resultType).toBe("complete");
		await sse.expectEnd();
	});

	it("releases the hub bridge after a failed handshake and after cancellation", async () => {
		const hub = createFakeHub({
			cap: 1,
			respond: (conn, subscribe) => {
				if (conn.index === 0) return; // never acknowledges: handshake timeout
				conn.sendSubscribed({
					projects: subscribe.projects ?? [],
					eventTypes: subscribe.eventTypes ?? [],
				});
			},
		});
		const namespace = hub.namespace();

		const timedOut = await openListen(ctx, namespace, [comments], { hubReplyTimeoutMs: 25 });
		await expectJsonRpcError(timedOut, {
			status: 503,
			code: -32000,
			reason: "hub_reply_timeout",
			retryable: true,
		});
		expect(hub.connections[0]?.socket.closeCalls).toContainEqual({
			code: 1000,
			reason: "Subscribe reply timed out",
		});

		// The failed handshake released its slot, so a new listen fits in the cap.
		const first = await openListen(ctx, namespace, [comments]);
		expect(first.status).toBe(200);
		const firstSse = trackReader(new SseReader(first));
		await firstSse.next();

		// The fake hub cap is now full: the next listen receives its 429 unchanged.
		const atCap = await openListen(ctx, namespace, [comments]);
		const atCapBody = await expectJsonRpcError(atCap, {
			status: 429,
			code: -32000,
			messageContains: "Too many active subscriptions",
		});
		expect((atCapBody as unknown as { data: { limit: number } }).data.limit).toBe(
			MAX_MCP_SUBSCRIPTIONS_PER_CREDENTIAL
		);

		await firstSse.cancel();
		const cancelledConn = hub.connections[1];
		expect(cancelledConn?.socket.closeCalls).toContainEqual({
			code: 1000,
			reason: "Subscription cancelled",
		});

		// Cancelling released the slot: a new listen succeeds.
		const second = await openListen(ctx, namespace, [comments]);
		expect(second.status).toBe(200);
		const secondSse = trackReader(new SseReader(second));
		await secondSse.next();
		await secondSse.cancel();
	});

	it("completes the stream with a clean hub close or lifetime end", async () => {
		const hub = createFakeHub();
		const first = await openListen(ctx, hub.namespace(), [comments]);
		const firstConn = await hub.waitForConnection();
		await firstConn.subscribed;
		const firstSse = trackReader(new SseReader(first));
		await firstSse.next();
		firstConn.closeFromServer(1008, "Access revoked");
		const completion = await firstSse.next();
		expect(completion.id).toBe(LISTEN_ID);
		expect((completion.result as { resultType: string }).resultType).toBe("complete");
		await firstSse.expectEnd();

		const lifetimeHub = createFakeHub();
		const second = await openListen(ctx, lifetimeHub.namespace(), [comments], {
			maxDurationMs: 30,
			hubReplyTimeoutMs: 500,
		});
		const secondConn = await lifetimeHub.waitForConnection();
		await secondConn.subscribed;
		const secondSse = trackReader(new SseReader(second));
		const ack = await secondSse.next();
		expect(ack.method).toBe("notifications/subscriptions/acknowledged");
		const lifetimeCompletion = await secondSse.next();
		expect((lifetimeCompletion.result as { resultType: string }).resultType).toBe("complete");
		await secondSse.expectEnd();
		expect(secondConn.socket.closeCalls).toContainEqual({
			code: 1000,
			reason: "Subscription lifetime reached",
		});
	});

	it("keeps multiple subscription streams independent", async () => {
		const hub = createFakeHub();
		const namespace = hub.namespace();
		// Open sequentially so each response is paired with the connection created for it.
		const firstResponse = await openListen(ctx, namespace, [comments]);
		const firstConn = await hub.waitForConnection(0);
		await firstConn.subscribed;
		const secondResponse = await openListen(ctx, namespace, [comments]);
		const secondConn = await hub.waitForConnection(1);
		await secondConn.subscribed;
		const firstSse = trackReader(new SseReader(firstResponse));
		const secondSse = trackReader(new SseReader(secondResponse));
		await Promise.all([firstSse.next(), secondSse.next()]);

		firstConn.sendEvent(
			commentEvent(fixture.workspaceId, fixture.projectId, fixture.issueId, fixture.userId)
		);
		const firstNote = await firstSse.next();
		expect((firstNote.params as { uri: string }).uri).toBe(comments);
		await secondSse.expectNoMessage(150);

		secondConn.sendEvent(
			commentEvent(fixture.workspaceId, fixture.projectId, fixture.issueId, fixture.userId)
		);
		const secondNote = await secondSse.next();
		expect((secondNote.params as { uri: string }).uri).toBe(comments);
		await firstSse.expectNoMessage(150);
		await firstSse.cancel();
		await secondSse.cancel();
	});
});
