import type { HonoEnv } from "@projektor/types";
import type { Context } from "hono";

export const allowedOrigins = (value: string | undefined): string[] =>
	(value ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);

function fromAnotherSite(c: Context<HonoEnv>): boolean {
	const origin = c.req.header("Origin");
	if (origin && allowedOrigins(c.env.CORS_ALLOWED_ORIGINS).includes(origin)) return false;
	const site = c.req.header("Sec-Fetch-Site");
	if (site) return site !== "same-origin" && site !== "none";
	// Not every browser sends fetch metadata; a client that isn't one sends neither header.
	return !!origin && origin !== new URL(c.req.url).origin;
}

// A WebSocket handshake is a GET, but what it opens stays connected to the workspace.
const changesSomething = (c: Context<HonoEnv>): boolean =>
	!["GET", "HEAD", "OPTIONS"].includes(c.req.method) ||
	c.req.header("Upgrade")?.toLowerCase() === "websocket";

/**
 * PROJ-1309: a browser attaches the session cookie to what other sites send, and many of
 * those requests need no preflight, so CORS alone doesn't stop them.
 */
export function crossSiteRefusal(c: Context<HonoEnv>): Response | null {
	// The consent form carries its own signed token (oauth/consent-token.ts).
	if (c.req.path === "/oauth/authorize") return null;
	if (!changesSomething(c) || !fromAnotherSite(c)) return null;
	return c.json({ error: "Requests from other sites are refused." }, 403);
}
