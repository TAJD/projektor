// The deployed Worker's entry: the upstream app (apps/api/src/index.ts) unchanged, plus two
// things only this deployment needs.
// - laminar.junhat6.com is the address. Pages opened on the old scrum.junhat6.com get a 301
//   there; /api, /bot, /mcp and the auth paths answer on both hosts, so a bot or MCP client
//   still pointing at the old host keeps working (a 301 would turn its POST into a GET).
// - Every request reaches the Worker (run_worker_first: true) so the redirect also covers the
//   static pages; files that exist are still served from ASSETS, and the rest fall through to
//   the app (its SPA fallback).
// - The hourly cron (wrangler.jsonc) reads the school's PRs from GitHub (pr-sync.ts); the daily
//   one is the upstream app's.
import type { Env } from "@projektor/types";
import api from "../../apps/api/src/index";
import { syncSchoolPrs } from "../../apps/api/src/school/scrum/pr-sync";

export const SCHOOL_PR_CRON = "17 * * * *";

export { RateLimiter, WorkspaceHub } from "../../apps/api/src/index";
export { SchoolAiBudget, SchoolDailyLive } from "../../apps/api/src/school/daily/objects";

const APP_PATH = /^\/(?:api|bot|mcp|auth|oauth|\.well-known)(?:\/|$)|^\/wiki$/;

export default {
	async fetch(request: Request, env: Env & { CANONICAL_HOST?: string }, ctx: ExecutionContext) {
		const url = new URL(request.url);
		const appPath = APP_PATH.test(url.pathname);
		const canonical = env.CANONICAL_HOST;
		if (canonical && url.hostname !== canonical && !appPath && (request.method === "GET" || request.method === "HEAD")) {
			url.hostname = canonical;
			return Response.redirect(url.toString(), 301);
		}
		if (!appPath && env.ASSETS) {
			const asset = await env.ASSETS.fetch(request);
			if (asset.status !== 404) return asset;
		}
		return api.fetch(request, env, ctx);
	},
	async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
		if (controller.cron !== SCHOOL_PR_CRON) return api.scheduled(controller, env, ctx);
		ctx.waitUntil(
			syncSchoolPrs(env.DB).then(
				// Counts and repository names only: no titles, no logins.
				(r) => console.log("school pr trail", JSON.stringify(r.map(({ workspaceId: _, ...x }) => x))),
				(e) => console.error("school pr trail failed", e instanceof Error ? e.message : String(e))
			)
		);
	},
} satisfies ExportedHandler<Env & { CANONICAL_HOST?: string }>;
