// The screen's side of the daily's live room (fork-only): one WebSocket to /api/school/daily/live that
// reconnects on its own. The screen that starts the daily runs it (its turn and captions go to the other
// open screens); when the classroom mic is in the room, the start uses it and its words come back here.

export type LiveMessage = { t: string } & Record<string, unknown>;
export interface LiveDeps {
	WebSocketImpl?: typeof WebSocket;
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (t: unknown) => void;
	origin?: string;
}
export const LIVE_RETRY_MS = [1000, 2000, 5000, 10_000, 20_000];
export const BEAT_MS = 10_000;

export function liveUrl(origin: string, workspaceSlug: string | undefined, date: string): string {
	const u = new URL("/api/school/daily/live", origin.replace(/^http/, "ws"));
	u.searchParams.set("date", date);
	if (workspaceSlug) u.searchParams.set("workspace", workspaceSlug);
	return u.toString();
}

/** A turn's key on the wire: the room takes letters, digits, "-" and ":" (login members are "gh:<login>"). */
export const PHASE_ON_WIRE = /^[A-Za-z0-9][A-Za-z0-9:-]{0,60}$/;

/** A random tab id (the room lets the same tab take its seat back after a reconnect). */
export function tabId(random: () => number = Math.random): string {
	let s = "";
	while (s.length < 16) s += Math.floor(random() * 36).toString(36);
	return s;
}

export function connectLive(opts: {
	workspaceSlug?: string;
	date: string;
	onMessage: (m: LiveMessage) => void;
	onOpen?: () => void;
	deps?: LiveDeps;
}) {
	const deps = opts.deps ?? {};
	const WS = deps.WebSocketImpl ?? WebSocket;
	const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
	const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
	const origin = deps.origin ?? window.location.origin;
	let ws: WebSocket | null = null;
	let tries = 0;
	let timer: unknown = null;
	let stopped = false;
	const open = () => {
		if (stopped) return;
		const sock = new WS(liveUrl(origin, opts.workspaceSlug, opts.date));
		ws = sock;
		sock.onopen = () => {
			tries = 0;
			opts.onOpen?.();
		};
		sock.onmessage = (e) => {
			try {
				const m = JSON.parse(String(e.data)) as LiveMessage;
				if (m && typeof m.t === "string") opts.onMessage(m);
			} catch {}
		};
		sock.onclose = () => {
			if (ws !== sock || stopped) return;
			ws = null;
			timer = setTimer(open, LIVE_RETRY_MS[Math.min(tries++, LIVE_RETRY_MS.length - 1)]);
		};
	};
	open();
	return {
		send(m: LiveMessage) {
			if (ws && ws.readyState === 1) ws.send(JSON.stringify(m));
		},
		close() {
			stopped = true;
			clearTimer(timer);
			ws?.close();
			ws = null;
		},
	};
}
