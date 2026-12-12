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
import { type AiEnv, aiConfigured, runAi } from "./ai";
import { getAvatar, getDaily, putAvatar, putDays, putEntry, putMember, putNote } from "./service";
import { openVoice, voiceConfigured } from "./voice";

type SchoolEnv = AiEnv & { ELEVENLABS_API_KEY?: string };
const schoolEnv = (c: Context<HonoEnv>) => c.env as unknown as SchoolEnv;

/** What the screen may offer, from which secrets are set (display only; each route checks again). */
export function dailyFeatures(env: SchoolEnv) {
	return {
		voice: voiceConfigured(env),
		ai: aiConfigured(env),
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
		return c.json(
			await putEntry(ctxFromHono(c), {
				date: c.req.param("date") ?? "",
				userId: memberId(c),
				rev: b.rev,
				fields: b.fields,
			})
		);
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
		return c.json(
			await putNote(ctxFromHono(c), {
				date: c.req.param("date") ?? "",
				phase: c.req.param("phase") ?? "",
				rev: b.rev,
				body: b.body,
			})
		);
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
export function mountSchoolDaily(app: Hono<HonoEnv>) {
	const forward = (c: Context<HonoEnv>) =>
		schoolDailyRouter.fetch(c.req.raw, c.env, c.executionCtx);
	app.all(BASE, forward);
	app.all(`${BASE}/*`, forward);
}
