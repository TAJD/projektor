import type { RealtimeEvent } from "@projektor/types";
import { isPublicCaller } from "../auth/public-viewer";
import { MAX_MCP_SUBSCRIPTIONS_PER_CREDENTIAL } from "../realtime/workspace-hub";
import type { ServiceCtx } from "../services/types";
import { type ResourceRef, visibleResources } from "./resources";

// MCP 2026-07-28 `subscriptions/listen`: a long-lived POST whose SSE response carries the
// notifications a client asked for. The subscription lives in the request itself (no
// session state); resource updates are bridged from the opt-in WorkspaceHub Durable
// Object, which already enforces project visibility, credential expiry and revocation.

const SSE_HEADERS = {
	"Content-Type": "text/event-stream",
	"Cache-Control": "no-cache, no-transform",
	"X-Accel-Buffering": "no",
};

const INTERNAL_USER_ID_HEADER = "X-Internal-User-Id";
const INTERNAL_WORKSPACE_ID_HEADER = "X-Internal-Workspace-Id";
const INTERNAL_TOKEN_ID_HEADER = "X-Internal-Token-Id";

const SUBSCRIPTION_ID_META = "io.modelcontextprotocol/subscriptionId";
const SERVER_INFO_META = "io.modelcontextprotocol/serverInfo";

// Bound the work one listen request can make the server do, and how long a single SSE
// stream may stay open. Clients reconnect from their saved cursor when a stream ends.
export const MAX_RESOURCE_SUBSCRIPTIONS = 50;
export const MAX_RESOURCE_URI_LENGTH = 512;
export const MAX_LISTEN_DURATION_MS = 30 * 60 * 1000;
// How long the bridge waits for the hub's `subscribed` reply before failing the
// handshake. A hub that cannot validate filters must not yield a success ack.
export const DEFAULT_HUB_REPLY_TIMEOUT_MS = 5000;
// A consumer that is not pulling while hints are pending is ended with a completion
// after this long, so a stalled client cannot hold the hub bridge slot forever.
export const DEFAULT_STALL_TIMEOUT_MS = 60_000;

const EVENT_TYPES_BY_KIND: Record<ResourceRef["kind"], string[]> = {
	comments: ["comment.*"],
	issue: ["issue.*", "lease.*"],
};

export interface ListenParams {
	notifications: Record<string, unknown>;
	resourceSubscriptions: string[];
}

export type ListenParamsResult =
	| { ok: true; params: ListenParams }
	| { ok: false; message: string };

function isPlainObject(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function parseListenParams(params: unknown): ListenParamsResult {
	if (params !== undefined && !isPlainObject(params)) {
		return { ok: false, message: "params must be an object" };
	}
	const notifications =
		isPlainObject(params) && params.notifications !== undefined ? params.notifications : {};
	if (!isPlainObject(notifications)) {
		return { ok: false, message: "params.notifications must be an object" };
	}
	const raw = notifications.resourceSubscriptions;
	if (raw !== undefined) {
		if (!Array.isArray(raw) || raw.some((uri) => typeof uri !== "string")) {
			return {
				ok: false,
				message: "params.notifications.resourceSubscriptions must be an array of strings",
			};
		}
		if (raw.length > MAX_RESOURCE_SUBSCRIPTIONS) {
			return {
				ok: false,
				message: `params.notifications.resourceSubscriptions supports at most ${MAX_RESOURCE_SUBSCRIPTIONS} URIs`,
			};
		}
		if (raw.some((uri) => uri.length > MAX_RESOURCE_URI_LENGTH)) {
			return {
				ok: false,
				message: `each resource URI must be at most ${MAX_RESOURCE_URI_LENGTH} characters`,
			};
		}
	}
	for (const flag of ["toolsListChanged", "promptsListChanged", "resourcesListChanged"]) {
		const value = notifications[flag];
		if (value !== undefined && typeof value !== "boolean") {
			return { ok: false, message: `params.notifications.${flag} must be a boolean` };
		}
	}
	const requested =
		raw === undefined ? [] : raw.filter((uri): uri is string => typeof uri === "string");
	return {
		ok: true,
		params: {
			notifications,
			resourceSubscriptions: [...new Set(requested)],
		},
	};
}

function sseChunk(message: unknown): Uint8Array {
	return new TextEncoder().encode(`data: ${JSON.stringify(message)}\n\n`);
}

function jsonResponse(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function sseResponseFromMessages(messages: unknown[]): Response {
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const message of messages) controller.enqueue(sseChunk(message));
			controller.close();
		},
	});
	return new Response(stream, { status: 200, headers: SSE_HEADERS });
}

function acknowledgedNotification(
	subscriptionId: string | number,
	notifications: Record<string, unknown>,
	accepted: string[]
): Record<string, unknown> {
	const acknowledged: Record<string, unknown> = {};
	if (notifications.resourceSubscriptions !== undefined) {
		acknowledged.resourceSubscriptions = accepted;
	}
	return {
		jsonrpc: "2.0",
		method: "notifications/subscriptions/acknowledged",
		params: {
			_meta: { [SUBSCRIPTION_ID_META]: subscriptionId },
			notifications: acknowledged,
		},
	};
}

function completionResult(
	subscriptionId: string | number,
	serverVersion: string
): Record<string, unknown> {
	return {
		jsonrpc: "2.0",
		id: subscriptionId,
		result: {
			resultType: "complete",
			_meta: {
				[SUBSCRIPTION_ID_META]: subscriptionId,
				[SERVER_INFO_META]: { name: "projektor", version: serverVersion },
			},
		},
	};
}

function updatedNotification(
	subscriptionId: string | number,
	uri: string
): Record<string, unknown> {
	return {
		jsonrpc: "2.0",
		method: "notifications/resources/updated",
		params: {
			_meta: { [SUBSCRIPTION_ID_META]: subscriptionId },
			uri,
		},
	};
}

type HubFailureReason =
	| "hub_unavailable"
	| "hub_forbidden"
	| "hub_closed"
	| "hub_access_revoked"
	| "subscribe_send_failed"
	| "hub_reply_timeout"
	| "invalid_hub_reply";

interface HubFailure {
	status: number;
	code: number;
	message: string;
	reason: HubFailureReason;
	retryable?: boolean;
}

// Pre-SSE handshake failures. None of them acknowledges a resource: a client that sees
// one retries with backoff or falls back to polling. The hub socket is closed first so
// the bridge quota is released.
const FAILURE_HUB_UNAVAILABLE: HubFailure = {
	status: 503,
	code: -32000,
	message: "Subscription bridge unavailable; retry with backoff or use polling.",
	reason: "hub_unavailable",
	retryable: true,
};
const FAILURE_HUB_FORBIDDEN: HubFailure = {
	status: 403,
	code: -32003,
	message: "Subscription access denied; use polling.",
	reason: "hub_forbidden",
};
const FAILURE_HUB_CLOSED: HubFailure = {
	status: 503,
	code: -32000,
	message: "Subscription bridge closed before acknowledging; retry with backoff or use polling.",
	reason: "hub_closed",
	retryable: true,
};
const FAILURE_HUB_ACCESS_REVOKED: HubFailure = {
	status: 403,
	code: -32003,
	message: "Subscription access denied; use polling.",
	reason: "hub_access_revoked",
};
const FAILURE_SUBSCRIBE_SEND: HubFailure = {
	status: 503,
	code: -32000,
	message:
		"Subscription bridge could not send the subscribe request; retry with backoff or use polling.",
	reason: "subscribe_send_failed",
	retryable: true,
};
const FAILURE_HUB_REPLY_TIMEOUT: HubFailure = {
	status: 503,
	code: -32000,
	message: "Subscription bridge did not acknowledge in time; retry with backoff or use polling.",
	reason: "hub_reply_timeout",
	retryable: true,
};
const FAILURE_INVALID_HUB_REPLY: HubFailure = {
	status: 503,
	code: -32000,
	message:
		"Subscription bridge returned an invalid acknowledgement; retry with backoff or use polling.",
	reason: "invalid_hub_reply",
	retryable: true,
};

function handshakeCloseReason(failure: HubFailure): string {
	switch (failure.reason) {
		case "subscribe_send_failed":
			return "Subscribe send failed";
		case "hub_reply_timeout":
			return "Subscribe reply timed out";
		case "invalid_hub_reply":
			return "Subscribe reply invalid";
		case "hub_access_revoked":
			return "Subscribe access revoked";
		case "hub_closed":
			return "Subscribe handshake closed";
		case "hub_unavailable":
			return "Subscription bridge unavailable";
		case "hub_forbidden":
			return "Subscription bridge forbidden";
	}
}

function hubFailureResponse(subscriptionId: string | number, failure: HubFailure): Response {
	return jsonResponse(failure.status, {
		jsonrpc: "2.0",
		id: subscriptionId,
		error: {
			code: failure.code,
			message: failure.message,
			data: {
				reason: failure.reason,
				...(failure.retryable ? { retryable: true } : {}),
			},
		},
	});
}

interface HubFilters {
	projects: string[];
	eventTypes: string[];
}

type HandshakeOutcome = { ok: true; filters: HubFilters } | { ok: false; failure: HubFailure };

function stringArray(value: unknown): string[] | null {
	if (!Array.isArray(value)) return null;
	if (value.some((item) => typeof item !== "string")) return null;
	return [...new Set(value as string[])];
}

/**
 * The hub's `subscribed` reply is the only authority for what was applied. Absent or
 * malformed filters are rejected rather than interpreted as "accept everything".
 */
function parseHubFilters(value: Record<string, unknown>): HubFilters | null {
	if (!isPlainObject(value.filters)) return null;
	const projects = stringArray(value.filters.projects);
	const eventTypes = stringArray(value.filters.eventTypes);
	if (!projects || !eventTypes) return null;
	return { projects, eventTypes };
}

// Mirrors the hub's event-type matching: exact names or a `prefix.*` wildcard.
function eventPatternCovers(effective: string, required: string): boolean {
	if (effective === required) return true;
	if (!effective.endsWith(".*")) return false;
	const prefix = effective.slice(0, -2);
	return required === prefix || required.startsWith(`${prefix}.`);
}

function kindCoveredByFilters(kind: ResourceRef["kind"], eventTypes: string[]): boolean {
	return EVENT_TYPES_BY_KIND[kind].every((required) =>
		eventTypes.some((effective) => eventPatternCovers(effective, required))
	);
}

function buildHubRequest(ctx: ServiceCtx): Request {
	const headers = new Headers();
	headers.set("Upgrade", "websocket");
	headers.set(INTERNAL_USER_ID_HEADER, ctx.userId);
	headers.set(INTERNAL_WORKSPACE_ID_HEADER, ctx.workspaceId);
	// Same rule as the public realtime route: an agent credential with no token row behind
	// it is refused by the hub. Browser sessions have no token header.
	if (ctx.auth?.kind === "agent") {
		headers.set(INTERNAL_TOKEN_ID_HEADER, ctx.auth.credentialId ?? "unknown");
	}
	// The /mcp-subscribe path marks this hub connection as an MCP subscription bridge, so
	// the hub can bound them separately from browser realtime sockets.
	return new Request("http://do/mcp-subscribe", { headers });
}

/**
 * Which subscribed resource URIs an event changes. Comment events affect the comments
 * resource of their issue, issue and lease events affect the issue resource. Events
 * without a project id are ignored here (the hub already filters by visibility).
 */
export function resourceUrisForEvent(
	event: Pick<RealtimeEvent, "type" | "projectId" | "data">,
	subscriptions: Map<string, ResourceRef>
): string[] {
	if (typeof event.projectId !== "string") return [];
	const data = isPlainObject(event.data) ? event.data : {};
	let kind: ResourceRef["kind"] | null = null;
	let issueId: unknown;
	if (event.type.startsWith("comment.")) {
		kind = "comments";
		issueId = data.issueId;
	} else if (event.type.startsWith("issue.")) {
		kind = "issue";
		issueId = data.id;
	} else if (event.type.startsWith("lease.")) {
		kind = "issue";
		issueId = data.issueId;
	}
	if (!kind || typeof issueId !== "string") return [];
	const matches: string[] = [];
	for (const [uri, ref] of subscriptions) {
		if (ref.kind === kind && ref.issueId === issueId && ref.projectId === event.projectId) {
			matches.push(uri);
		}
	}
	return matches;
}

export interface ListenResponseOptions {
	ctx: ServiceCtx;
	subscriptionId: string | number;
	params: unknown;
	hub: DurableObjectNamespace | undefined;
	serverVersion: string;
	maxDurationMs?: number;
	/** Override for the hub `subscribed` reply timeout (tests use a small value). */
	hubReplyTimeoutMs?: number;
	/** Override for how long a backpressured stream waits for consumer progress. */
	stallTimeoutMs?: number;
}

interface SubscriptionStreamOptions {
	subscriptionId: string | number;
	acknowledged: Record<string, unknown>;
	complete: Record<string, unknown>;
	socket: WebSocket;
	pending: Set<string>;
	acceptedRefs: Map<string, ResourceRef>;
	maxDurationMs: number;
	stallTimeoutMs: number;
	onEnd: () => void;
}

interface SubscriptionStreamControl {
	pushUris(uris: string[]): void;
	hubClosed(): void;
	hubError(): void;
}

/**
 * SSE delivery for one validated subscription. Notifications are hints and are coalesced
 * to at most one pending entry per accepted URI; they are enqueued only when the stream
 * can accept data (desiredSize > 0), so the pending set is bounded by the accepted URI
 * count (<= 50) and the stream's own queue never grows unbounded. A consumer that does
 * not pull while hints are pending is ended with a completion after stallTimeoutMs.
 */
function createSubscriptionStream(options: SubscriptionStreamOptions): {
	response: Response;
	control: SubscriptionStreamControl;
} {
	const {
		subscriptionId,
		acknowledged,
		complete,
		socket,
		pending,
		acceptedRefs,
		maxDurationMs,
		stallTimeoutMs,
		onEnd,
	} = options;

	let closed = false;
	let ended = false;
	let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
	let lifetimeTimer: ReturnType<typeof setTimeout> | undefined;
	let stallTimer: ReturnType<typeof setTimeout> | undefined;

	const clearLifetimeTimer = () => {
		if (lifetimeTimer !== undefined) {
			clearTimeout(lifetimeTimer);
			lifetimeTimer = undefined;
		}
	};
	const clearStallTimer = () => {
		if (stallTimer !== undefined) {
			clearTimeout(stallTimer);
			stallTimer = undefined;
		}
	};
	const closeSocket = (reason: string) => {
		try {
			socket.close(1000, reason);
		} catch {
			// Already closed.
		}
	};
	const cleanup = (closeReason?: string) => {
		if (ended) return;
		ended = true;
		closed = true;
		clearLifetimeTimer();
		clearStallTimer();
		try {
			controllerRef?.close();
		} catch {
			// Already closed by the runtime.
		}
		if (closeReason !== undefined) closeSocket(closeReason);
		onEnd();
	};
	const enqueue = (message: unknown): boolean => {
		if (closed || !controllerRef) return false;
		try {
			controllerRef.enqueue(sseChunk(message));
			return true;
		} catch {
			cleanup("Subscription stream closed");
			return false;
		}
	};
	const endWithCompletion = (closeReason?: string) => {
		if (closed) return;
		// Completion is terminal: enqueue it even while backpressured so the consumer can
		// observe a clean end, then close the stream and release the hub bridge.
		enqueue(complete);
		cleanup(closeReason);
	};
	const pump = (resetStall: boolean) => {
		if (closed || !controllerRef) return;
		if (resetStall) clearStallTimer();
		while (
			pending.size > 0 &&
			controllerRef.desiredSize !== null &&
			controllerRef.desiredSize > 0
		) {
			const next = pending.values().next();
			if (next.done) break;
			pending.delete(next.value);
			if (!acceptedRefs.has(next.value)) continue;
			if (!enqueue(updatedNotification(subscriptionId, next.value))) return;
		}
		if (pending.size === 0) {
			clearStallTimer();
			return;
		}
		// The consumer is not pulling. Pending hints stay coalesced and a stalled consumer
		// is ended after stallTimeoutMs so neither memory nor the hub slot is held forever.
		if (stallTimer === undefined) {
			stallTimer = setTimeout(() => {
				stallTimer = undefined;
				if (closed) return;
				endWithCompletion("Subscription consumer stalled");
			}, stallTimeoutMs);
		}
	};

	const stream = new ReadableStream<Uint8Array>(
		{
			start(controller) {
				controllerRef = controller;
				// The acknowledgement is the first SSE message; buffered hub hints are only
				// flushed by pull() after it, so ordering and backpressure hold.
				enqueue(acknowledged);
				pump(false);
				lifetimeTimer = setTimeout(() => {
					lifetimeTimer = undefined;
					if (closed) return;
					endWithCompletion("Subscription lifetime reached");
				}, maxDurationMs);
			},
			pull() {
				pump(true);
			},
			cancel() {
				// Client disconnect/cancellation: release the hub bridge slot immediately.
				cleanup("Subscription cancelled");
			},
		},
		{ highWaterMark: 1 }
	);

	const control: SubscriptionStreamControl = {
		pushUris(uris) {
			if (closed) return;
			for (const uri of uris) {
				if (acceptedRefs.has(uri)) pending.add(uri);
			}
			pump(false);
		},
		hubClosed() {
			endWithCompletion(undefined);
		},
		hubError() {
			endWithCompletion("Subscription bridge error");
		},
	};

	return { response: new Response(stream, { status: 200, headers: SSE_HEADERS }), control };
}

/**
 * Build the HTTP response for `subscriptions/listen`.
 *
 * Handshake: the hub's `subscribed` reply is awaited before any SSE response is
 * returned, so an acknowledgment is only emitted after the hub has applied and
 * validated the filters. Requested URIs are acknowledged only when their project is in
 * the effective project filter and their kind is still covered by the effective event
 * types; the rest are omitted (partial acceptance) and never notified. Events that
 * arrive while the handshake or a client read is in progress are buffered and flushed
 * after the acknowledgment, so a notification cannot be lost in that window.
 *
 * No hub binding: acknowledge an empty subscription and end gracefully so clients fall
 * back to polling. Hub quota (429) is preserved. A refused/closed hub or a bad
 * handshake returns a JSON-RPC error before SSE instead of a false success ack, and the
 * hub socket is closed so the bridge quota is released.
 *
 * Delivery: notifications are hints (URI only) and are coalesced to at most one pending
 * hint per accepted URI. They are written only when the stream can accept them
 * (desiredSize > 0), so queue growth is bounded by the accepted URI count. A consumer
 * that makes no read progress while hints are pending is ended with a completion after
 * stallTimeoutMs and its hub socket is released.
 */
export async function createListenResponse(options: ListenResponseOptions): Promise<Response> {
	const {
		ctx,
		subscriptionId,
		params,
		hub,
		serverVersion,
		maxDurationMs = MAX_LISTEN_DURATION_MS,
		hubReplyTimeoutMs = DEFAULT_HUB_REPLY_TIMEOUT_MS,
		stallTimeoutMs = DEFAULT_STALL_TIMEOUT_MS,
	} = options;
	if (isPublicCaller(ctx)) {
		return jsonResponse(403, {
			jsonrpc: "2.0",
			id: subscriptionId,
			error: {
				code: -32003,
				message: "Subscriptions are not available to anonymous visitors; use polling.",
			},
		});
	}
	const parsed = parseListenParams(params);
	if (!parsed.ok) {
		return jsonResponse(400, {
			jsonrpc: "2.0",
			id: subscriptionId,
			error: { code: -32602, message: `Invalid params: ${parsed.message}` },
		});
	}

	// Resolve the readable requested URIs first. Unreadable or malformed URIs are
	// omitted from the acknowledgement rather than rejected, so the stream never
	// confirms the existence of a resource the caller cannot read.
	const candidateRefs = new Map<string, ResourceRef>();
	if (hub) {
		// One batched visibility query for the whole request; each distinct issue is
		// validated once, in requested order (see resources.ts). Unreadable URIs are
		// dropped before the hub is contacted, so the ack cannot disclose them.
		for (const ref of await visibleResources(ctx, parsed.params.resourceSubscriptions)) {
			candidateRefs.set(ref.uri, ref);
		}
	}

	const acceptedNotification = (accepted: string[]) =>
		acknowledgedNotification(subscriptionId, parsed.params.notifications, accepted);
	const complete = completionResult(subscriptionId, serverVersion);

	if (!hub || candidateRefs.size === 0) {
		return sseResponseFromMessages([acceptedNotification([]), complete]);
	}

	let hubResponse: Response | null = null;
	try {
		const stub = hub.get(hub.idFromName(ctx.workspaceId));
		hubResponse = await stub.fetch(buildHubRequest(ctx));
	} catch {
		return hubFailureResponse(subscriptionId, FAILURE_HUB_UNAVAILABLE);
	}
	if (hubResponse?.status === 429) {
		return jsonResponse(429, {
			jsonrpc: "2.0",
			id: subscriptionId,
			error: {
				code: -32000,
				message: "Too many active subscriptions for this credential",
				data: { limit: MAX_MCP_SUBSCRIPTIONS_PER_CREDENTIAL },
			},
		});
	}
	const ws = (hubResponse as Response | null)?.webSocket ?? null;
	if (!ws) {
		if (hubResponse?.status === 401 || hubResponse?.status === 403) {
			return hubFailureResponse(subscriptionId, FAILURE_HUB_FORBIDDEN);
		}
		// The hub refused or failed the upgrade. Do not open an SSE stream with a false
		// success acknowledgement: let the client retry/fall back to polling.
		return hubFailureResponse(subscriptionId, FAILURE_HUB_UNAVAILABLE);
	}

	const socket = ws;
	const accept = (socket as unknown as { accept?: () => void }).accept;
	if (typeof accept === "function") {
		try {
			accept.call(socket);
		} catch {
			// Some WebSocket implementations are already accepted by the runtime.
		}
	}

	const requestedProjects = [...new Set([...candidateRefs.values()].map((ref) => ref.projectId))];
	const requestedProjectSet = new Set(requestedProjects);
	const requestedEventTypes = [
		...new Set([...candidateRefs.values()].flatMap((ref) => EVENT_TYPES_BY_KIND[ref.kind])),
	];

	// Hints are buffered in this set before the stream exists (handshake/read window) and
	// afterwards while the stream is backpressured. It is keyed by URI, so its size is
	// bounded by the number of requested/previously readable URIs (<= 50).
	const pending = new Set<string>();
	let activeRefs = candidateRefs;
	let streamControl: SubscriptionStreamControl | null = null;
	let streamEnded = false;
	let handshakeSettled = false;
	let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
	let socketClosed = false;
	let settleHandshake!: (outcome: HandshakeOutcome) => void;
	const handshake = new Promise<HandshakeOutcome>((resolve) => {
		settleHandshake = resolve;
	});
	const clearHandshakeTimer = () => {
		if (handshakeTimer !== undefined) {
			clearTimeout(handshakeTimer);
			handshakeTimer = undefined;
		}
	};
	const finishHandshake = (outcome: HandshakeOutcome) => {
		if (handshakeSettled) return;
		handshakeSettled = true;
		clearHandshakeTimer();
		settleHandshake(outcome);
	};

	const onMessage = (event: MessageEvent) => {
		if (typeof event.data !== "string") return;
		let value: unknown;
		try {
			value = JSON.parse(event.data);
		} catch {
			return;
		}
		if (!isPlainObject(value) || typeof value.type !== "string") return;
		if (value.type === "subscribed") {
			if (handshakeSettled) return;
			const filters = parseHubFilters(value);
			if (!filters) {
				finishHandshake({ ok: false, failure: FAILURE_INVALID_HUB_REPLY });
			} else {
				finishHandshake({ ok: true, filters });
			}
			return;
		}
		if (value.type === "pong") return;
		if (streamEnded) return;
		const matches = resourceUrisForEvent(value as unknown as RealtimeEvent, activeRefs);
		if (matches.length === 0) return;
		if (streamControl) {
			streamControl.pushUris(matches);
		} else {
			// Handshake/read window: keep the hint until the acknowledgement is ready.
			for (const uri of matches) pending.add(uri);
		}
	};
	const onClose = (event: CloseEvent) => {
		socketClosed = true;
		if (!handshakeSettled) {
			finishHandshake({
				ok: false,
				failure: event.code === 1008 ? FAILURE_HUB_ACCESS_REVOKED : FAILURE_HUB_CLOSED,
			});
			return;
		}
		streamControl?.hubClosed();
	};
	const onError = () => {
		if (!handshakeSettled) {
			finishHandshake({ ok: false, failure: FAILURE_HUB_CLOSED });
			return;
		}
		streamControl?.hubError();
	};
	socket.addEventListener("message", onMessage);
	socket.addEventListener("close", onClose);
	socket.addEventListener("error", onError);
	const detachListeners = () => {
		socket.removeEventListener("message", onMessage);
		socket.removeEventListener("close", onClose);
		socket.removeEventListener("error", onError);
	};

	handshakeTimer = setTimeout(
		() => {
			handshakeTimer = undefined;
			finishHandshake({ ok: false, failure: FAILURE_HUB_REPLY_TIMEOUT });
		},
		Math.max(1, hubReplyTimeoutMs)
	);
	try {
		socket.send(
			JSON.stringify({
				action: "subscribe",
				projects: requestedProjects,
				eventTypes: requestedEventTypes,
			})
		);
	} catch {
		finishHandshake({ ok: false, failure: FAILURE_SUBSCRIBE_SEND });
	}

	const outcome = await handshake;
	if (!outcome.ok) {
		detachListeners();
		// Release the hub bridge slot even though no SSE stream is created.
		if (!socketClosed) {
			try {
				socket.close(1000, handshakeCloseReason(outcome.failure));
			} catch {
				// Already closed.
			}
		}
		return hubFailureResponse(subscriptionId, outcome.failure);
	}

	// Honour the hub's effective filters: only requested projects that survived the
	// hub's visibility intersection count, and a resource kind only stays accepted while
	// every event type it needs is covered by the effective event types.
	const effectiveProjects = new Set(
		outcome.filters.projects.filter((projectId) => requestedProjectSet.has(projectId))
	);
	const acceptedRefs = new Map<string, ResourceRef>();
	const acceptedUris: string[] = [];
	for (const uri of parsed.params.resourceSubscriptions) {
		const ref = candidateRefs.get(uri);
		if (!ref) continue;
		if (!effectiveProjects.has(ref.projectId)) continue;
		if (!kindCoveredByFilters(ref.kind, outcome.filters.eventTypes)) continue;
		acceptedRefs.set(uri, ref);
		acceptedUris.push(uri);
	}
	for (const uri of [...pending]) {
		if (!acceptedRefs.has(uri)) pending.delete(uri);
	}
	activeRefs = acceptedRefs;

	if (acceptedUris.length === 0) {
		detachListeners();
		if (!socketClosed) {
			try {
				socket.close(1000, "No accepted subscriptions");
			} catch {
				// Already closed.
			}
		}
		return sseResponseFromMessages([acceptedNotification([]), complete]);
	}

	const { response, control } = createSubscriptionStream({
		subscriptionId,
		acknowledged: acceptedNotification(acceptedUris),
		complete,
		socket,
		pending,
		acceptedRefs,
		maxDurationMs,
		stallTimeoutMs,
		onEnd: () => {
			streamEnded = true;
			streamControl = null;
			pending.clear();
			detachListeners();
		},
	});
	streamControl = control;
	if (socketClosed) control.hubClosed();
	return response;
}
