// REST routes for the school daily scrum (fork-only), mounted at /api/school/daily by
// mountSchoolDaily (one call in src/index.ts). The daily is a screen, not an agent tool,
// so it has no MCP surface; all logic is in ./service.ts.
//
// These routes live in their own small Hono app with its own auth and workspace
// middleware, and the main app hands it every /api/school/daily request with one
// catch-all. That keeps them out of upstream's REST registry (operations, OpenAPI and its
// allowlist test), which governs the REST/MCP parity of upstream's own API.
import type { HonoEnv } from "@projektor/types";
import type { Context, Hono, Next } from "hono";
import { Hono as HonoApp } from "hono";
import { serviceErrToResponse } from "../../http/error-adapter";
import { authMiddleware } from "../../middleware/auth";
import { workspaceMiddleware } from "../../middleware/workspace";
import { ctxFromHono } from "../../services/types";
import { REVIEW_BASE, schoolReviewRouter } from "../review/routes";
import { type AiEnv, aiConfigured, runAi } from "./ai";
import { type DeviceEnv, MIC_USER, micFromRequest } from "./device";
import { type LiveEnv, micVoiceToken, notifyLive, openLive, sameOrigin } from "./live";
import { getAvatar, getDaily, putAvatar, putDays, putEntry, putMember, putNote } from "./service";
import {
	handleSheetRelay,
	RELAY_PATH,
	requestSheet,
	type SheetEnv,
	sheetButtonOn,
	sheetStatus,
} from "./sheet";
import { openVoice, voiceConfigured } from "./voice";

type SchoolEnv = AiEnv & LiveEnv & DeviceEnv & SheetEnv & { ELEVENLABS_API_KEY?: string };
const schoolEnv = (c: Context<HonoEnv>) => c.env as unknown as SchoolEnv;

/** What the screen may offer, from which secrets are set (display only; each route checks again). */
export function dailyFeatures(env: SchoolEnv) {
	return {
		voice: voiceConfigured(env),
		ai: aiConfigured(env),
		sheet: sheetButtonOn(env),
	};
}

const BASE = "/api/school/daily";

async function body(c: Context<HonoEnv>): Promise<Record<string, unknown>> {
	try {
		const v = await c.req.json();
		return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

function handle(fn: (c: Context<HonoEnv>) => Promise<Response>) {
	return async (c: Context<HonoEnv>) => {
		try {
			return await fn(c);
		} catch (err) {
			return serviceErrToResponse(c, err);
		}
	};
}

/**
 * The member in the path. A login member ("gh:<login>") comes URL-encoded from the screen; in production the
 * colon can still arrive as %3A, so decode it here (an id has no other % in it).
 */
function memberId(c: Context<HonoEnv>) {
	const raw = c.req.param("userId") ?? "";
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

export const schoolDailyRouter = new HonoApp<HonoEnv>().basePath(BASE);

// An <img> can't send X-Workspace-Slug, so the avatar GET may name the workspace in ?workspace=.
const queryWorkspace = async (c: Context<HonoEnv>, next: Next) => {
	if (c.req.method === "GET") c.set("allowQueryWorkspaceFallback", true);
	await next();
};
schoolDailyRouter.use("/avatars/*", queryWorkspace);
// A WebSocket can't send X-Workspace-Slug either.
schoolDailyRouter.use("/voice", queryWorkspace);
schoolDailyRouter.use("/live", queryWorkspace);
schoolDailyRouter.use("*", authMiddleware, workspaceMiddleware);

schoolDailyRouter.get(
	"/",
	handle(async (c) =>
		c.json({
			...(await getDaily(ctxFromHono(c), {
				date: c.req.query("date") || undefined,
				projectId: c.req.query("projectId") || undefined,
			})),
			features: dailyFeatures(schoolEnv(c)),
		})
	)
);

schoolDailyRouter.put(
	"/entries/:date/:userId",
	handle(async (c) => {
		const b = await body(c);
		const ctx = ctxFromHono(c);
		const saved = await putEntry(ctx, {
			date: c.req.param("date") ?? "",
			userId: memberId(c),
			rev: b.rev,
			fields: b.fields,
		});
		c.executionCtx.waitUntil(
			notifyLive(schoolEnv(c), ctx.workspaceId, c.req.param("date") ?? "", { t: "saved" })
		);
		return c.json(saved);
	})
);

schoolDailyRouter.post(
	"/ai",
	handle(async (c) => c.json(await runAi(ctxFromHono(c), schoolEnv(c), await body(c))))
);

schoolDailyRouter.put(
	"/notes/:date/:phase",
	handle(async (c) => {
		const b = await body(c);
		const ctx = ctxFromHono(c);
		const saved = await putNote(ctx, {
			date: c.req.param("date") ?? "",
			phase: c.req.param("phase") ?? "",
			rev: b.rev,
			body: b.body,
		});
		c.executionCtx.waitUntil(
			notifyLive(schoolEnv(c), ctx.workspaceId, c.req.param("date") ?? "", { t: "saved" })
		);
		return c.json(saved);
	})
);

schoolDailyRouter.put(
	"/members/:userId",
	handle(async (c) => c.json(await putMember(ctxFromHono(c), memberId(c), await body(c))))
);

schoolDailyRouter.put(
	"/days",
	handle(async (c) => c.json(await putDays(ctxFromHono(c), (await body(c)).days)))
);

schoolDailyRouter.put(
	"/avatars/:userId",
	handle(async (c) =>
		c.json(await putAvatar(ctxFromHono(c), memberId(c), await c.req.arrayBuffer()))
	)
);

schoolDailyRouter.get(
	"/avatars/:userId",
	handle(async (c) => {
		const { hash, body: stream } = await getAvatar(ctxFromHono(c), memberId(c));
		const cache =
			c.req.query("v") === hash ? "private, max-age=31536000, immutable" : "private, no-cache";
		return new Response(stream, {
			headers: { "Content-Type": "image/webp", "Cache-Control": cache },
		});
	})
);

// The microphone's audio, relayed to speech-to-text (./voice.ts).
schoolDailyRouter.get(
	"/voice",
	handle(async (c) => {
		if (c.req.header("Upgrade") !== "websocket") return c.text("Expected Upgrade: websocket", 426);
		return openVoice(ctxFromHono(c), schoolEnv(c), c.req.queries("keyterms") ?? []);
	})
);

/** Mount the daily on the app. Call once, after the upstream routes. */
// The live room: the screen running the daily, the other open screens of the same date.
schoolDailyRouter.get(
	"/live",
	handle(async (c) => {
		if (!sameOrigin(c.req.raw)) return c.json({ error: "forbidden" }, 403);
		const ctx = ctxFromHono(c);
		return openLive(schoolEnv(c), ctx.workspaceId, `member:${c.get("user").id}`, c.req.raw);
	})
);

/**
 * The classroom mic's addresses, the same paths as on the current board, so the agent switches to Laminar
 * by its origin alone: GET /api/daily/live (the room) and POST /api/daily/voice-token. Only the mic's
 * service token gets in; it joins the default workspace's room and can read no record.
 */
schoolDailyRouter.post(
	"/sheet",
	handle(async (c) => c.json(await requestSheet(ctxFromHono(c), schoolEnv(c), await body(c))))
);
schoolDailyRouter.get(
	"/sheet",
	handle(async (c) =>
		c.json(
			await sheetStatus(ctxFromHono(c), schoolEnv(c), {
				id: c.req.query("id"),
				date: c.req.query("date"),
			})
		)
	)
);

export const micRouter = new HonoApp<HonoEnv>();
async function defaultWorkspaceId(c: Context<HonoEnv>): Promise<string | null> {
	const slug =
		(c.env as unknown as { DEFAULT_WORKSPACE_SLUG?: string }).DEFAULT_WORKSPACE_SLUG || "projektor";
	const row = await c.env.DB.prepare("SELECT id FROM workspaces WHERE slug = ?")
		.bind(slug)
		.first<{ id: string }>();
	return row?.id ?? null;
}
micRouter.all("/api/daily/:what", async (c) => {
	const env = schoolEnv(c);
	if ((await micFromRequest(c.req.raw, env)) !== MIC_USER)
		return c.json({ error: "not_found" }, 404);
	const workspaceId = await defaultWorkspaceId(c);
	if (!workspaceId) return c.json({ error: "not_found" }, 404);
	const what = c.req.param("what");
	if (what === "live" && c.req.method === "GET")
		return openLive(env, workspaceId, MIC_USER, c.req.raw);
	if (what === "voice-token" && c.req.method === "POST")
		return micVoiceToken(
			{ kv: c.env.KV, workspaceId, role: "member" } as unknown as Parameters<
				typeof micVoiceToken
			>[0],
			env
		);
	return c.json({ error: "not_found" }, 404);
});

export function mountSchoolDaily(app: Hono<HonoEnv>) {
	const forward = (c: Context<HonoEnv>) =>
		schoolDailyRouter.fetch(c.req.raw, c.env, c.executionCtx);
	app.all(BASE, forward);
	app.all(`${BASE}/*`, forward);
	app.all("/api/daily/:what", (c) => micRouter.fetch(c.req.raw, c.env, c.executionCtx));
	// The sprint review's notes (src/school/review).
	const review = (c: Context<HonoEnv>) =>
		schoolReviewRouter.fetch(c.req.raw, c.env, c.executionCtx);
	app.all(REVIEW_BASE, review);
	app.all(`${REVIEW_BASE}/*`, review);
	// The sheet relay on mini (passphrase only; 404 until the secrets are set).
	app.all(RELAY_PATH, (c) => handleSheetRelay(c.req.raw, schoolEnv(c)));
}
