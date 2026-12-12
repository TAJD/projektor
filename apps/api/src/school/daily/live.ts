// The Worker's side of the daily's live room (fork-only): who may join, and notices after saves.
import type { ServiceCtx } from "../../services/types";
import { reserveVoice, SCRIBE_PARAMS, voiceConfigured } from "./voice";

interface LiveNamespace {
	idFromName(name: string): unknown;
	get(id: unknown): { fetch(request: Request): Promise<Response> };
}
export interface LiveEnv {
	SCHOOL_DAILY_LIVE?: LiveNamespace;
}
const VERIFIED = "x-verified-user-id";

/** Hand a checked WebSocket request to the workspace's room, naming who it is. */
export async function openLive(
	env: LiveEnv,
	workspaceId: string,
	user: string,
	request: Request
): Promise<Response> {
	const ns = env.SCHOOL_DAILY_LIVE;
	if (!ns) return Response.json({ error: "not_found" }, { status: 404 });
	const headers = new Headers(request.headers);
	headers.set(VERIFIED, user);
	return ns.get(ns.idFromName(workspaceId)).fetch(new Request(request.url, { headers }));
}

/** Tell the screens open on that date that the record changed (they read it again). */
export async function notifyLive(
	env: LiveEnv,
	workspaceId: string,
	date: string,
	payload: Record<string, unknown>
): Promise<void> {
	const ns = env.SCHOOL_DAILY_LIVE;
	if (!ns) return;
	try {
		await ns.get(ns.idFromName(workspaceId)).fetch(
			new Request("https://live/notify", {
				method: "POST",
				body: JSON.stringify({ date, payload }),
			})
		);
	} catch {
		// A missed notice only means the other screens refresh on their next read.
	}
}

/** Same origin only: a page elsewhere must not open the room with a member's cookie. */
export function sameOrigin(request: Request): boolean {
	const origin = request.headers.get("Origin");
	return !origin || origin === new URL(request.url).origin;
}

/** A single-use realtime token for the classroom mic (as on the current board), counted as one connection. */
export async function micVoiceToken(
	ctx: ServiceCtx,
	env: { ELEVENLABS_API_KEY?: string },
	fetcher: typeof fetch = fetch
): Promise<Response> {
	if (!voiceConfigured(env))
		return Response.json({ ok: false, error: "voice_not_configured" }, { status: 404 });
	try {
		await reserveVoice(ctx);
	} catch {
		return Response.json({ ok: false, error: "voice_daily_limit" }, { status: 429 });
	}
	let r: Response;
	try {
		r = await fetcher("https://api.elevenlabs.io/v1/single-use-token/realtime_scribe", {
			method: "POST",
			headers: { "xi-api-key": env.ELEVENLABS_API_KEY as string },
			signal: AbortSignal.timeout(15_000),
		});
	} catch {
		return Response.json({ ok: false, error: "voice_unavailable" }, { status: 502 });
	}
	if (!r.ok) return Response.json({ ok: false, error: "voice_unavailable" }, { status: 502 });
	const data = (await r.json().catch(() => null)) as { token?: unknown } | null;
	if (typeof data?.token !== "string" || !data.token || data.token.length > 4000)
		return Response.json({ ok: false, error: "voice_unavailable" }, { status: 502 });
	return Response.json({ ok: true, token: data.token, params: SCRIBE_PARAMS });
}
