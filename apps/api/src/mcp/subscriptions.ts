import type { RealtimeEvent } from "@projektor/types";
import type { ServiceCtx } from "../services/types";
import { type ResourceRef, visibleResource } from "./resources";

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
	return new Request("http://do/realtime", { headers });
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
}

/**
 * Build the HTTP response for `subscriptions/listen`. Accepted URIs are readable ones;
 * unreadable or malformed URIs are omitted from the acknowledgement rather than
 * rejected, so the stream never confirms the existence of a resource the caller cannot
 * read. Without WORKSPACE_HUB (or with no accepted URI) the stream acknowledges an
 * empty subscription and closes gracefully so clients fall back to polling.
 */
export async function createListenResponse(options: ListenResponseOptions): Promise<Response> {
	const { ctx, subscriptionId, params, hub, serverVersion } = options;
	const parsed = parseListenParams(params);
	if (!parsed.ok) {
		return jsonResponse(400, {
			jsonrpc: "2.0",
			id: subscriptionId,
			error: { code: -32602, message: `Invalid params: ${parsed.message}` },
		});
	}

	const accepted: string[] = [];
	const refs = new Map<string, ResourceRef>();
	if (hub) {
		for (const uri of parsed.params.resourceSubscriptions) {
			const ref = await visibleResource(ctx, uri);
			if (ref) {
				accepted.push(uri);
				refs.set(uri, ref);
			}
		}
	}

	const acknowledged = acknowledgedNotification(
		subscriptionId,
		parsed.params.notifications,
		accepted
	);
	const complete = completionResult(subscriptionId, serverVersion);

	if (!hub || accepted.length === 0) {
		return sseResponseFromMessages([acknowledged, complete]);
	}

	let ws: WebSocket | null = null;
	try {
		const stub = hub.get(hub.idFromName(ctx.workspaceId));
		const hubResponse = await stub.fetch(buildHubRequest(ctx));
		ws = (hubResponse as Response).webSocket ?? null;
	} catch {
		ws = null;
	}
	if (!ws) {
		// The hub refused or failed the upgrade. Do not acknowledge subscriptions we
		// cannot deliver: tell the client the stream accepted nothing and end it.
		return sseResponseFromMessages([
			acknowledgedNotification(subscriptionId, parsed.params.notifications, []),
			complete,
		]);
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

	const projects = [...new Set([...refs.values()].map((ref) => ref.projectId))];
	const eventTypes = [
		...new Set([...refs.values()].flatMap((ref) => EVENT_TYPES_BY_KIND[ref.kind])),
	];
	let closed = false;
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const send = (message: unknown) => {
				if (closed) return;
				try {
					controller.enqueue(sseChunk(message));
				} catch {
					closed = true;
				}
			};
			const end = () => {
				if (closed) return;
				closed = true;
				try {
					controller.close();
				} catch {
					// Already closed by the runtime
				}
			};

			send(acknowledged);

			socket.addEventListener("message", (event: MessageEvent) => {
				if (typeof event.data !== "string") return;
				let parsedEvent: RealtimeEvent;
				try {
					const value = JSON.parse(event.data) as RealtimeEvent;
					if (!value || typeof value.type !== "string" || value.type === "subscribed") return;
					if (value.type === "pong") return;
					parsedEvent = value;
				} catch {
					return;
				}
				for (const uri of resourceUrisForEvent(parsedEvent, refs)) {
					send(updatedNotification(subscriptionId, uri));
				}
			});
			socket.addEventListener("close", () => {
				if (closed) return;
				send(complete);
				end();
			});
			socket.addEventListener("error", () => {
				end();
			});

			try {
				socket.send(
					JSON.stringify({
						action: "subscribe",
						projects,
						eventTypes,
					})
				);
			} catch {
				send(complete);
				end();
			}
		},
		cancel() {
			closed = true;
			try {
				socket.close();
			} catch {
				// Already closed
			}
		},
	});

	return new Response(stream, { status: 200, headers: SSE_HEADERS });
}
