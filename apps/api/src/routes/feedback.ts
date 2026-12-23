import type { HonoEnv } from "@projektor/types";
import type { Context } from "hono";
import { Hono } from "hono";
import { logger } from "hono/logger";
import { jsonBody } from "../http/body";
import { serviceErrToResponse } from "../http/error-adapter";
import { bumpRateCounter } from "../middleware/rate-limit";
import { ForbiddenError, NotFoundError, ValidationError } from "../services/errors";
import {
	bulkConvertToIssue,
	bulkMarkReviewed,
	getFeedbackSummary,
	hashFeedbackToken,
	submitFeedback,
} from "../services/feedback";
import { ctxFromHono } from "../services/types";

const publicRouter = new Hono<HonoEnv>();

// The largest valid submission is about 74 KB: every field full and every character
// sent as a six-byte \uXXXX escape.
const MAX_BODY_BYTES = 80 * 1024;

// PROJ-378: this router is mounted ahead of the global app.use("*", logger())
// in index.ts (see Step 6 below), so it needs its own logging or submit
// requests go unlogged entirely.
publicRouter.use("*", logger());

// Anonymous end-user feedback preflight. We cannot know the source (no token on a
// preflight), so reflect the requesting Origin; the POST response is what actually
// enforces the per-source allow-list.
publicRouter.options("/submit", (c) => {
	const origin = c.req.header("Origin");
	const headers: Record<string, string> = {
		"Access-Control-Allow-Methods": "POST, OPTIONS",
		"Access-Control-Allow-Headers": "Authorization, Content-Type",
		"Access-Control-Max-Age": "86400",
	};
	if (origin) headers["Access-Control-Allow-Origin"] = origin;
	return c.body(null, 204, headers);
});

// Lets browser code read the status; the body says nothing about the source.
function readableError(c: Context<HonoEnv>, error: string, status: 413 | 429): Response {
	const origin = c.req.header("Origin");
	if (origin) c.header("Access-Control-Allow-Origin", origin);
	return c.json({ error }, status);
}

async function checkFeedbackRateLimit(
	c: Context<HonoEnv>,
	token: string
): Promise<Response | null> {
	// Dual-keyed rate limit (token hash + IP) — reject if either trips its bucket.
	// Dedicated PROJ-378 env vars, not RATE_LIMIT_API_MAX/RATE_LIMIT_AUTH_MAX: this
	// route runs outside the global rateLimitMiddleware chain (mounted before it),
	// and anonymous feedback traffic must not share a budget with authenticated callers.
	const windowSecs = parseInt(c.env.RATE_LIMIT_WINDOW_SECS ?? "60", 10);
	const tokenLimit = parseInt(c.env.RATE_LIMIT_FEEDBACK_MAX ?? "30", 10);
	const ipLimit = parseInt(c.env.RATE_LIMIT_FEEDBACK_IP_MAX ?? "100", 10);
	const ip = c.req.header("CF-Connecting-IP") ?? "127.0.0.1";
	const tokenHash = await hashFeedbackToken(token);
	// PROJ-867: both counters in parallel; a limiter outage fails open rather than 500ing.
	// PROJ-1215: kept open. The token, origin and size checks don't depend on the counter,
	// and failing closed would silently lose real feedback.
	let tokenCount: number;
	let ipCount: number;
	try {
		[tokenCount, ipCount] = await Promise.all([
			bumpRateCounter(c.env, `feedback:${tokenHash}`, windowSecs),
			bumpRateCounter(c.env, `feedback-ip:${ip}`, windowSecs),
		]);
	} catch (err) {
		console.error("feedback rate-limit counter unavailable, failing open", { err: String(err) });
		return null;
	}
	if (tokenCount > tokenLimit || ipCount > ipLimit) {
		return readableError(c, "Too Many Requests", 429);
	}
	return null;
}

// Null when over the cap. Counts the bytes as they arrive: Content-Length may be absent or wrong.
async function readCappedBody(c: Context<HonoEnv>): Promise<string | null> {
	if (Number(c.req.header("Content-Length")) > MAX_BODY_BYTES) return null;
	const reader = c.req.raw.body?.getReader();
	if (!reader) return "";
	const decoder = new TextDecoder();
	let text = "";
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return text + decoder.decode();
		size += value.byteLength;
		if (size > MAX_BODY_BYTES) {
			await reader.cancel();
			return null;
		}
		text += decoder.decode(value, { stream: true });
	}
}

function parseFeedbackBody(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return {};
	}
}

function submitFeedbackErrorResponse(c: Context<HonoEnv>, e: unknown): Response {
	// Endpoint-specific mapping: an unknown/revoked source is an invalid
	// credential (401), an inactive source is a paused resource (403), a bad
	// body is 400. (NotFound → 401 here, unlike every other endpoint.)
	if (e instanceof ValidationError) return c.json({ error: e.issues }, 400);
	if (e instanceof ForbiddenError) return c.json({ error: e.message }, 403);
	if (e instanceof NotFoundError) return c.json({ error: e.message }, 401);
	throw e;
}

publicRouter.post("/submit", async (c) => {
	const auth = c.req.header("Authorization");
	if (!auth?.startsWith("Bearer ")) return c.json({ error: "Unauthorized" }, 401);
	const token = auth.slice(7);
	const origin = c.req.header("Origin") ?? null;

	const rateLimited = await checkFeedbackRateLimit(c, token);
	if (rateLimited) return rateLimited;

	const text = await readCappedBody(c);
	if (text === null) return readableError(c, "Payload Too Large", 413);
	const rawBody = parseFeedbackBody(text);

	try {
		const { id, corsAllowOrigin } = await submitFeedback(c.env.DB, token, rawBody, origin);
		if (corsAllowOrigin) c.header("Access-Control-Allow-Origin", corsAllowOrigin);
		return c.json({ id }, 201);
	} catch (e) {
		return submitFeedbackErrorResponse(c, e);
	}
});

export { publicRouter as feedbackPublicRouter };

const authedRouter = new Hono<HonoEnv>();

authedRouter.get("/:id/feedback/summary", async (c) => {
	const ctx = ctxFromHono(c);
	const projectId = c.req.param("id");
	try {
		return c.json(await getFeedbackSummary(ctx, { projectId }));
	} catch (e) {
		return serviceErrToResponse(c, e);
	}
});

authedRouter.post("/:id/feedback/bulk-mark-reviewed", async (c) => {
	const ctx = ctxFromHono(c);
	const projectId = c.req.param("id");
	const raw = await jsonBody(c);
	try {
		return c.json(await bulkMarkReviewed(ctx, { ...raw, projectId }));
	} catch (e) {
		return serviceErrToResponse(c, e);
	}
});

authedRouter.post("/:id/feedback/bulk-convert-to-issue", async (c) => {
	const ctx = ctxFromHono(c);
	const projectId = c.req.param("id");
	const raw = await jsonBody(c);
	try {
		return c.json(await bulkConvertToIssue(ctx, { ...raw, projectId }), 201);
	} catch (e) {
		return serviceErrToResponse(c, e);
	}
});

export { authedRouter as feedbackRouter };
