// Voice for the daily (fork-only): the screen streams microphone audio to this Worker over
// a same-origin WebSocket, and the Worker relays it to ElevenLabs' realtime speech-to-text
// with the server-side key. The key never reaches the browser, the page's CSP stays
// `connect-src 'self'`, and audio and transcripts pass through without being stored or logged.
import { ForbiddenError, NotFoundError, ValidationError } from "../../services/errors";
import type { ServiceCtx } from "../../services/types";
import { jstDate } from "./calendar";

export const SCRIBE_PARAMS = {
	model_id: "scribe_v2_realtime",
	language_code: "ja",
	audio_format: "pcm_16000",
	commit_strategy: "vad",
} as const;
/** Connections per workspace per JST day (a daily reconnects a few times at most). */
export const VOICE_DAILY_LIMIT = 40;
/** One connection's length; the screen reconnects after this. */
export const VOICE_MAX_MS = 30 * 60_000;
export const KEYTERMS_MAX = 30;
export const KEYTERM_MAX = 40;
const MESSAGE_MAX = 64 * 1024;

export function voiceConfigured(env: { ELEVENLABS_API_KEY?: string }): boolean {
	return typeof env.ELEVENLABS_API_KEY === "string" && env.ELEVENLABS_API_KEY.length >= 20;
}

export function cleanKeyterms(values: string[]): string[] {
	const out: string[] = [];
	for (const v of values) {
		// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
		const t = v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
		if (!t || [...t].length > KEYTERM_MAX || out.includes(t)) continue;
		out.push(t);
		if (out.length >= KEYTERMS_MAX) break;
	}
	return out;
}

/** Count one connection against the workspace's daily limit. Throws once the day is used up. */
export async function reserveVoice(ctx: ServiceCtx, now = Date.now()): Promise<void> {
	if (ctx.role === undefined || ctx.role === "viewer")
		throw new ForbiddenError("Insufficient permissions");
	const key = `school-daily:voice:${ctx.workspaceId}:${jstDate(now)}`;
	const used = Number((await ctx.kv.get(key)) ?? "0");
	if (used >= VOICE_DAILY_LIMIT)
		throw new ValidationError({ formErrors: ["voice_daily_limit"], fieldErrors: {} });
	await ctx.kv.put(key, String(used + 1), { expirationTtl: 2 * 86_400 });
}

export function scribeUrl(keyterms: string[]): string {
	const params = new URLSearchParams(SCRIBE_PARAMS);
	for (const t of keyterms) params.append("keyterms", t);
	return `https://api.elevenlabs.io/v1/speech-to-text/realtime?${params}`;
}

/** The parts of a WebSocket the relay uses (tests pass fakes). */
export interface RelaySocket {
	send(data: string): void;
	close(code?: number, reason?: string): void;
	addEventListener(type: "message", fn: (e: { data: unknown }) => void): void;
	addEventListener(type: "close" | "error", fn: () => void): void;
}

/**
 * Pass audio chunks from the screen up, and transcripts down. Only `input_audio_chunk`
 * messages go up, so the screen can't change the session's settings. Either side closing
 * closes the other; so does the time limit.
 */
export function relay(
	screen: RelaySocket,
	scribe: RelaySocket,
	{
		maxMs = VOICE_MAX_MS,
		setTimer = setTimeout,
	}: { maxMs?: number; setTimer?: typeof setTimeout } = {}
): void {
	let closed = false;
	const closeBoth = (code = 1000, reason = "") => {
		if (closed) return;
		closed = true;
		for (const s of [screen, scribe]) {
			try {
				s.close(code, reason);
			} catch {
				// already closed
			}
		}
	};
	screen.addEventListener("message", (e) => {
		if (closed || typeof e.data !== "string" || e.data.length > MESSAGE_MAX) return;
		let m: unknown;
		try {
			m = JSON.parse(e.data);
		} catch {
			return;
		}
		if (
			!m ||
			typeof m !== "object" ||
			(m as { message_type?: unknown }).message_type !== "input_audio_chunk"
		)
			return;
		scribe.send(e.data);
	});
	scribe.addEventListener("message", (e) => {
		if (!closed && typeof e.data === "string") screen.send(e.data);
	});
	for (const s of [screen, scribe]) {
		s.addEventListener("close", () => closeBoth());
		s.addEventListener("error", () => closeBoth(1011, "relay_error"));
	}
	setTimer(() => closeBoth(1000, "time_limit"), maxMs);
}

/** Open the upstream session and hand the screen its end of a relayed WebSocket. */
export async function openVoice(
	ctx: ServiceCtx,
	env: { ELEVENLABS_API_KEY?: string },
	keyterms: string[],
	fetcher: typeof fetch = fetch
): Promise<Response> {
	if (!voiceConfigured(env)) throw new NotFoundError("Voice is not configured");
	await reserveVoice(ctx);
	const upstream = await fetcher(scribeUrl(cleanKeyterms(keyterms)), {
		headers: { Upgrade: "websocket", "xi-api-key": env.ELEVENLABS_API_KEY as string },
	});
	const scribe = upstream.webSocket;
	if (!scribe) return new Response(JSON.stringify({ error: "voice_unavailable" }), { status: 502 });
	scribe.accept();
	const pair = new WebSocketPair();
	const [client, server] = Object.values(pair);
	server.accept();
	relay(server as unknown as RelaySocket, scribe as unknown as RelaySocket);
	return new Response(null, { status: 101, webSocket: client });
}
