// Live project views over the optional WorkspaceHub WebSocket (RFC #613).
//
// One socket per tab carries event *hints* to whichever view is on screen. A hint
// never carries renderable content: it only tells the view to reread the
// authoritative REST state, so an event is never treated as permission to see
// something. The hub is optional — when the cached brand response reports realtime
// disabled (or the config cannot be read) no socket is opened and every view keeps
// its existing refresh behaviour.
//
// The server contract lives in apps/api/src/realtime/workspace-hub.ts:
//   client -> { action: "subscribe", projects, eventTypes }
//             { action: "ping" }
//   server -> { type: "subscribed", filters, ... } / { type: "pong" } / RealtimeEvent
// Visibility already intersects requested `projects` with what the caller can see; this
// module only narrows further for the current view.

import { getFeatureConfig } from "../utils/brand";

export interface LiveEvent<T = unknown> {
	type: string;
	workspaceId?: string;
	projectId?: string | null;
	data: T;
	timestamp?: number;
}

export interface LiveFilter {
	/** Project ids this view cares about. Empty/omitted: every project the hub sends. */
	projects?: readonly string[];
	/** Event type patterns, exact or "prefix.*". Empty/omitted: every event. */
	eventTypes?: readonly string[];
}

export interface LiveSubscriber extends LiveFilter {
	onEvent: (event: LiveEvent) => void;
	/**
	 * The hub acknowledged a subscribe (initial connect, reconnect, or a filter change).
	 * Reread the authoritative REST state here — hints are not replayed.
	 */
	onResync?: () => void;
}

export type LiveStatus = "idle" | "connecting" | "open" | "reconnecting" | "stopped";

const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
// A hub that never acknowledges the subscribe is treated as unreachable and retried.
const SUBSCRIBE_TIMEOUT_MS = 10_000;
// Only armed by the visibility ping, to notice a half-open connection (sleep/network).
const PONG_TIMEOUT_MS = 8_000;
// How long an own-write echo suppressor waits for its event before expiring.
const ECHO_TTL_MS = 5_000;
// When the last view leaves, keep the socket briefly so an in-app navigation or a
// filter change (old subscriber unmounts, new one mounts in the same swap) reuses the
// tab's one connection.
const IDLE_CLOSE_MS = 1_000;
// 1008 is the hub's close code for revoked access ("Access revoked") and an expired
// credential ("Credential expired"). 4401/4403 would mean the same if a future server
// used application codes. Reconnecting cannot fix either, so the tab stops for good.
const ACCESS_CLOSE_CODES = new Set([1008, 4401, 4403]);
// Browsers report auth/403/429/501 upgrade refusals as 1006, so a misconfigured or
// revoked client would otherwise retry forever. Stop after this many consecutive
// connection attempts that never reach the subscribe acknowledgement.
const MAX_FAILED_CONNECTS = 5;
const SOCKET_OPEN = 1;

interface EchoSuppressor {
	predicate: (event: LiveEvent) => boolean;
	expiresAt: number;
}

let subscribers = new Set<LiveSubscriber>();
let status: LiveStatus = "idle";
let socket: WebSocket | null = null;
let featurePromise: Promise<boolean> | null = null;
let enabled = false;
let stopped = false;
let attempt = 0;
let failedConnects = 0;
let subscribed = false;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let subscribeTimer: ReturnType<typeof setTimeout> | null = null;
let pongTimer: ReturnType<typeof setTimeout> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let workspaceSlug = "";
let sentFilterKey = "";
let echoSuppressors: EchoSuppressor[] = [];
let visibilityBound = false;

function clearTimer(handle: ReturnType<typeof setTimeout> | null): null {
	if (handle !== null) clearTimeout(handle);
	return null;
}

function featureEnabled(): Promise<boolean> {
	if (!featurePromise) {
		featurePromise = getFeatureConfig()
			.then((config) => config.realtime.enabled === true)
			.catch(() => false);
	}
	return featurePromise;
}

/** Backoff with full-ish jitter: the ceiling doubles per attempt, the delay is 50–100% of it. */
export function reconnectDelayMs(attemptNumber: number, random: number = Math.random()): number {
	const exponent = Math.min(Math.max(attemptNumber - 1, 0), 10);
	const ceiling = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** exponent);
	return Math.round(ceiling * (0.5 + 0.5 * random));
}

/** Mirrors the hub's event-type filter so one tab can serve several view filters. */
export function matchesEventType(pattern: string, type: string): boolean {
	if (pattern.endsWith(".*")) {
		const prefix = pattern.slice(0, -2);
		return type.startsWith(`${prefix}.`) || type === prefix;
	}
	return pattern === type;
}

/**
 * True when an issue event carries exactly the patch this client just sent — the echo of
 * a local write that the view has already applied, so a reread would only be redundant.
 */
export function matchesIssueUpdate(
	event: LiveEvent,
	issueId: string,
	expected: Record<string, unknown>
): boolean {
	if (event.type !== "issue.updated" && event.type !== "issue.status_changed") return false;
	const data = event.data as { id?: unknown; updates?: Record<string, unknown> } | null;
	if (!data || data.id !== issueId || !data.updates) return false;
	return Object.entries(expected).every(
		([key, value]) => JSON.stringify(data.updates?.[key]) === JSON.stringify(value)
	);
}

/** Drop the next event matching `predicate` as the echo of a write this tab just made. */
export function suppressLiveEcho(
	predicate: (event: LiveEvent) => boolean,
	ttlMs: number = ECHO_TTL_MS
): () => void {
	// Prune here as well as at dispatch: with the hub absent no event runs the dispatch
	// pruner, and a long session of writes must not grow the list forever.
	const now = Date.now();
	echoSuppressors = echoSuppressors.filter((entry) => entry.expiresAt > now);
	const entry: EchoSuppressor = { predicate, expiresAt: Date.now() + ttlMs };
	echoSuppressors.push(entry);
	return () => {
		echoSuppressors = echoSuppressors.filter((item) => item !== entry);
	};
}

function consumeOwnEcho(event: LiveEvent): boolean {
	const now = Date.now();
	echoSuppressors = echoSuppressors.filter((entry) => entry.expiresAt > now);
	const index = echoSuppressors.findIndex((entry) => {
		try {
			return entry.predicate(event);
		} catch {
			return false;
		}
	});
	if (index === -1) return false;
	echoSuppressors.splice(index, 1);
	return true;
}

function matchesFilter(subscriber: LiveFilter, event: LiveEvent): boolean {
	if (subscriber.projects && subscriber.projects.length > 0) {
		if (typeof event.projectId !== "string" || !subscriber.projects.includes(event.projectId)) {
			return false;
		}
	}
	if (subscriber.eventTypes && subscriber.eventTypes.length > 0) {
		if (!subscriber.eventTypes.some((pattern) => matchesEventType(pattern, event.type))) {
			return false;
		}
	}
	return true;
}

function aggregateFilters(): { projects: string[]; eventTypes: string[] } {
	// A subscriber with no project/type filter needs everything, so the shared
	// subscription cannot be narrowed for the others; each subscriber still filters
	// client-side before its handler runs.
	let allProjects = false;
	let allEvents = false;
	const projects = new Set<string>();
	const eventTypes = new Set<string>();
	for (const subscriber of subscribers) {
		if (subscriber.projects && subscriber.projects.length > 0) {
			for (const projectId of subscriber.projects) projects.add(projectId);
		} else {
			allProjects = true;
		}
		if (subscriber.eventTypes && subscriber.eventTypes.length > 0) {
			for (const type of subscriber.eventTypes) eventTypes.add(type);
		} else {
			allEvents = true;
		}
	}
	return {
		projects: allProjects ? [] : [...projects].sort(),
		eventTypes: allEvents ? [] : [...eventTypes].sort(),
	};
}

function filterKey(filters: { projects: string[]; eventTypes: string[] }): string {
	return JSON.stringify(filters);
}

function liveUrl(): string {
	const protocol = location.protocol === "https:" ? "wss:" : "ws:";
	const query = workspaceSlug ? `?workspace=${encodeURIComponent(workspaceSlug)}` : "";
	return `${protocol}//${location.host}/api/realtime${query}`;
}

function clearSubscribeTimer(): void {
	subscribeTimer = clearTimer(subscribeTimer);
}

function clearReconnectTimer(): void {
	reconnectTimer = clearTimer(reconnectTimer);
}

function clearPongTimer(): void {
	pongTimer = clearTimer(pongTimer);
}

function cancelIdleClose(): void {
	idleTimer = clearTimer(idleTimer);
}

function scheduleIdleClose(): void {
	cancelIdleClose();
	idleTimer = setTimeout(() => {
		idleTimer = null;
		if (subscribers.size > 0) return;
		clearReconnectTimer();
		closeSocket();
		if (!stopped) status = "idle";
		unbindVisibility();
	}, IDLE_CLOSE_MS);
}

function sendSubscribe(): void {
	const target = socket;
	if (!target || target.readyState !== SOCKET_OPEN || subscribers.size === 0) return;
	const filters = aggregateFilters();
	try {
		target.send(
			JSON.stringify({
				action: "subscribe",
				projects: filters.projects,
				eventTypes: filters.eventTypes,
			})
		);
	} catch {
		return;
	}
	sentFilterKey = filterKey(filters);
	clearSubscribeTimer();
	const current = target;
	subscribeTimer = setTimeout(() => {
		subscribeTimer = null;
		if (socket === current) {
			// No acknowledgement: drop this connection and let the close path back off.
			closeSocket();
			failConnectionAttempt();
		}
	}, SUBSCRIBE_TIMEOUT_MS);
}

function syncFilters(): void {
	if (status !== "open" || !socket || socket.readyState !== SOCKET_OPEN) return;
	if (subscribers.size === 0) return;
	if (filterKey(aggregateFilters()) === sentFilterKey) return;
	sendSubscribe();
}

function handleMessage(raw: unknown): void {
	if (typeof raw !== "string") return;
	let message: unknown;
	try {
		message = JSON.parse(raw);
	} catch {
		return;
	}
	if (!message || typeof message !== "object") return;
	// Any server traffic proves the socket is alive.
	clearPongTimer();
	const control = message as { type?: unknown };
	if (typeof control.type !== "string") return;

	if (control.type === "subscribed") {
		clearSubscribeTimer();
		attempt = 0;
		subscribed = true;
		failedConnects = 0;
		// Subscription is live: reread the authoritative state instead of replaying hints.
		for (const subscriber of [...subscribers]) {
			try {
				subscriber.onResync?.();
			} catch {
				// A view's refresh failure must not break the shared connection.
			}
		}
		return;
	}
	if (control.type === "pong") return;
	if (!("data" in control)) return;

	const event = control as unknown as LiveEvent;
	if (consumeOwnEcho(event)) return;
	for (const subscriber of [...subscribers]) {
		if (!matchesFilter(subscriber, event)) continue;
		try {
			subscriber.onEvent(event);
		} catch {
			// Isolate view handler failures from the shared connection.
		}
	}
}

function scheduleReconnect(): void {
	if (stopped || subscribers.size === 0) return;
	clearReconnectTimer();
	attempt += 1;
	status = "reconnecting";
	const delay = reconnectDelayMs(attempt);
	reconnectTimer = setTimeout(() => {
		reconnectTimer = null;
		if (stopped || subscribers.size === 0) return;
		openSocket();
	}, delay);
}

function handleClose(code: number): void {
	socket = null;
	const wasSubscribed = subscribed;
	subscribed = false;
	clearSubscribeTimer();
	clearPongTimer();
	sentFilterKey = "";
	if (stopped) return;
	if (ACCESS_CLOSE_CODES.has(code)) {
		// Access or credential is gone. Reconnecting would loop against the same refusal;
		// re-authentication is a page reload, so stay stopped for this page load.
		stopped = true;
		status = "stopped";
		clearReconnectTimer();
		return;
	}
	if (subscribers.size === 0) {
		status = "idle";
		return;
	}
	if (!wasSubscribed && noteConnectFailure()) return;
	scheduleReconnect();
}

/**
 * Records a connection attempt that ended before the hub acknowledged the subscribe.
 * Returns true when the cap was reached and the tab stops retrying for this page load.
 */
function noteConnectFailure(): boolean {
	failedConnects += 1;
	if (failedConnects >= MAX_FAILED_CONNECTS) {
		stopped = true;
		status = "stopped";
		clearReconnectTimer();
		clearSubscribeTimer();
		clearPongTimer();
		return true;
	}
	return false;
}

function failConnectionAttempt(): void {
	if (stopped || subscribers.size === 0) return;
	if (noteConnectFailure()) return;
	scheduleReconnect();
}

function closeSocket(): void {
	clearSubscribeTimer();
	clearPongTimer();
	const current = socket;
	socket = null;
	subscribed = false;
	sentFilterKey = "";
	if (!current) return;
	// Detach first so the closing socket's own close/error events cannot schedule a
	// reconnect for a connection we deliberately dropped.
	current.onopen = null;
	current.onmessage = null;
	current.onclose = null;
	current.onerror = null;
	try {
		current.close();
	} catch {
		// Already closed or a stub without close().
	}
}

function openSocket(): void {
	if (stopped || subscribers.size === 0) return;
	if (typeof WebSocket === "undefined" || typeof location === "undefined") {
		status = "idle";
		return;
	}
	let current: WebSocket;
	try {
		current = new WebSocket(liveUrl());
	} catch {
		failConnectionAttempt();
		return;
	}
	socket = current;
	subscribed = false;
	status = "connecting";
	sentFilterKey = "";
	current.onopen = () => {
		if (socket !== current) return;
		status = "open";
		sendSubscribe();
	};
	current.onmessage = (event: MessageEvent) => {
		if (socket !== current) return;
		handleMessage(event.data);
	};
	current.onclose = (event: CloseEvent) => {
		if (socket !== current) return;
		handleClose(typeof event.code === "number" ? event.code : 1006);
	};
	current.onerror = () => {
		// Browsers follow a socket error with a close event, which owns the retry.
	};
}

async function ensureConnected(): Promise<void> {
	if (stopped || subscribers.size === 0) return;
	if (socket || status === "connecting" || status === "reconnecting") return;
	status = "connecting";
	enabled = await featureEnabled();
	if (!enabled || stopped || subscribers.size === 0) {
		if (status === "connecting") status = "idle";
		return;
	}
	openSocket();
}

function onVisibilityChange(): void {
	if (typeof document === "undefined" || document.visibilityState !== "visible") return;
	if (stopped || subscribers.size === 0) return;
	if (socket && socket.readyState === SOCKET_OPEN) {
		// A hidden/suspended tab can wake up with a socket that looks open but is dead.
		// Ask for a pong and reconnect if it never arrives.
		try {
			socket.send(JSON.stringify({ action: "ping" }));
		} catch {
			return;
		}
		clearPongTimer();
		const checked = socket;
		pongTimer = setTimeout(() => {
			pongTimer = null;
			if (socket !== checked) return;
			closeSocket();
			scheduleReconnect();
		}, PONG_TIMEOUT_MS);
		return;
	}
	if (status === "reconnecting") {
		// Coming back into view is a natural moment to retry immediately instead of
		// waiting out the backoff.
		clearReconnectTimer();
		status = "idle";
		void ensureConnected();
		return;
	}
	if (status === "idle") void ensureConnected();
}

function bindVisibility(): void {
	if (visibilityBound || typeof document === "undefined") return;
	document.addEventListener("visibilitychange", onVisibilityChange);
	visibilityBound = true;
}

function unbindVisibility(): void {
	if (!visibilityBound || typeof document === "undefined") return;
	document.removeEventListener("visibilitychange", onVisibilityChange);
	visibilityBound = false;
}

/**
 * Register a view's interest in events. Returns the unsubscribe function. The shared
 * socket opens on the first subscriber and closes when the last one leaves.
 */
export function subscribeLive(subscriber: LiveSubscriber, slug?: string): () => void {
	if (slug) workspaceSlug = slug;
	cancelIdleClose();
	subscribers.add(subscriber);
	bindVisibility();
	if (socket && status === "open") syncFilters();
	if (!stopped) void ensureConnected();
	return () => {
		if (!subscribers.delete(subscriber)) return;
		if (subscribers.size === 0) {
			clearReconnectTimer();
			// No socket (still waiting for config or in backoff): becoming idle now keeps a
			// subscriber arriving inside the grace window able to connect immediately.
			if (!socket && !stopped) status = "idle";
			scheduleIdleClose();
			return;
		}
		// The aggregate filter may have narrowed; re-subscribe if the socket is live.
		syncFilters();
	};
}

/** Current connection status; used by tests and diagnostics. */
export function getLiveStatus(): LiveStatus {
	return status;
}

/** Test-only: reset every module-level piece of connection state. */
export function __resetLiveForTests(): void {
	clearReconnectTimer();
	clearSubscribeTimer();
	clearPongTimer();
	cancelIdleClose();
	subscribers = new Set();
	echoSuppressors = [];
	workspaceSlug = "";
	sentFilterKey = "";
	attempt = 0;
	failedConnects = 0;
	subscribed = false;
	enabled = false;
	featurePromise = null;
	stopped = false;
	status = "idle";
	const current = socket;
	socket = null;
	if (current) {
		current.onopen = null;
		current.onmessage = null;
		current.onclose = null;
		current.onerror = null;
		try {
			current.close();
		} catch {
			// Stub or already closed.
		}
	}
	unbindVisibility();
}
