// The sprint review's notes API (fork-only): GET/POST /api/school/review/notes. Its own small Hono app,
// handed every /api/school/review request from mountSchoolDaily, like the daily (kept out of upstream's
// REST registry). The bot calls it with the same token and headers as /api/school/daily.
import type { HonoEnv } from "@projektor/types";
import type { Context } from "hono";
import { Hono as HonoApp } from "hono";
import { serviceErrToResponse } from "../../http/error-adapter";
import { authMiddleware } from "../../middleware/auth";
import { workspaceMiddleware } from "../../middleware/workspace";
import { ctxFromHono } from "../../services/types";
import { readNotes, writeNotes } from "./notes";

export const REVIEW_BASE = "/api/school/review";
export const schoolReviewRouter = new HonoApp<HonoEnv>().basePath(REVIEW_BASE);
schoolReviewRouter.use("*", authMiddleware, workspaceMiddleware);

const handle = (fn: (c: Context<HonoEnv>) => Promise<Response>) => async (c: Context<HonoEnv>) => {
	try {
		return await fn(c);
	} catch (err) {
		return serviceErrToResponse(c, err);
	}
};

schoolReviewRouter.get(
	"/notes",
	handle(async (c) => c.json(await readNotes(ctxFromHono(c), c.req.query("sprint"))))
);
schoolReviewRouter.post(
	"/notes",
	handle(async (c) => {
		let body: unknown = null;
		try {
			body = await c.req.json();
		} catch {}
		const r = await writeNotes(ctxFromHono(c), body);
		return c.json(r, r.ok ? 200 : 409);
	})
);
