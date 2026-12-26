import type { HonoEnv } from "@projektor/types";
import type { Context } from "hono";
import { Hono } from "hono";
import { authMiddleware } from "../middleware/auth";
import { workspaceMiddleware } from "../middleware/workspace";

const INTERNAL_USER_ID_HEADER = "X-Internal-User-Id";
const INTERNAL_WORKSPACE_ID_HEADER = "X-Internal-Workspace-Id";
const INTERNAL_TOKEN_ID_HEADER = "X-Internal-Token-Id";
const CROSS_ORIGIN_REALTIME = "Cross-origin realtime connections are not allowed";

// RFC #613: the browser path uses the GET-only `?workspace=` fallback, so a browser
// WebSocket handshake no longer needs a custom header that CORS would preflight. Browsers
// do not apply CORS to WebSocket connections, so validate Origin here: an absent Origin
// is a non-browser client (allowed as before); a present Origin must be this request's
// own origin or an origin explicitly allowlisted in CORS_ALLOWED_ORIGINS.
function rejectCrossOrigin(c: Context<HonoEnv>): Response | null {
	const rawOrigin = c.req.header("Origin");
	if (rawOrigin === undefined) return null;
	const origin = rawOrigin.trim();
	if (origin.length === 0) return c.json({ error: CROSS_ORIGIN_REALTIME }, 403);
	const ownOrigin = new URL(c.req.url).origin;
	if (origin === ownOrigin) return null;
	const allowed = (c.env.CORS_ALLOWED_ORIGINS ?? "")
		.split(",")
		.map((value) => value.trim())
		.filter(Boolean);
	if (allowed.includes(origin)) return null;
	return c.json({ error: CROSS_ORIGIN_REALTIME }, 403);
}

/**
 * Build the request forwarded to the Durable Object stub.
 *
 * The DO runs in the same isolate and cannot be reached directly by clients,
 * so we safely inject the already-authenticated caller identity as internal
 * headers. Any client-supplied internal headers are stripped first to prevent
 * spoofing.
 */
function buildHubRequest(c: Context<HonoEnv>): Request {
	const headers = new Headers(c.req.raw.headers);
	headers.delete(INTERNAL_USER_ID_HEADER);
	headers.delete(INTERNAL_WORKSPACE_ID_HEADER);
	headers.delete(INTERNAL_TOKEN_ID_HEADER);

	const user = c.get("user");
	const workspace = c.get("workspace");

	headers.set(INTERNAL_USER_ID_HEADER, user.id);
	headers.set(INTERNAL_WORKSPACE_ID_HEADER, workspace.id);
	const auth = c.get("auth");
	// An agent credential with no token row behind it is refused by the hub.
	if (auth.kind === "agent") {
		headers.set(INTERNAL_TOKEN_ID_HEADER, auth.credentialId ?? "unknown");
	}

	return new Request(c.req.raw.url, {
		method: c.req.raw.method,
		headers,
	});
}

const router = new Hono<HonoEnv>();

// GET /api/workspaces/:slug/realtime
// Opens an opt-in WebSocket connection to the workspace's Durable Object hub. Not the
// browser client path (a browser WebSocket cannot send X-Workspace-Slug); see /api/realtime.
router.get("/workspaces/:slug/realtime", authMiddleware, workspaceMiddleware, async (c) => {
	const crossOrigin = rejectCrossOrigin(c);
	if (crossOrigin) return crossOrigin;
	if (!c.env.WORKSPACE_HUB) {
		return c.json(
			{
				error:
					"Realtime WebSockets are not enabled on this instance. Configure WORKSPACE_HUB in wrangler.toml to enable.",
			},
			501
		);
	}

	const upgradeHeader = c.req.header("Upgrade");
	if (upgradeHeader !== "websocket") {
		return c.text("Expected Upgrade: websocket", 426);
	}

	const workspace = c.get("workspace");
	const id = c.env.WORKSPACE_HUB.idFromName(workspace.id);
	const stub = c.env.WORKSPACE_HUB.get(id);

	return stub.fetch(buildHubRequest(c));
});

// GET /api/realtime (RFC #613: browsers resolve the workspace via `?workspace=<slug>`,
// which index.ts enables for GET here only; header resolution still works for clients
// that can set X-Workspace-Slug).
router.get("/realtime", authMiddleware, workspaceMiddleware, async (c) => {
	const crossOrigin = rejectCrossOrigin(c);
	if (crossOrigin) return crossOrigin;
	if (!c.env.WORKSPACE_HUB) {
		return c.json(
			{
				error:
					"Realtime WebSockets are not enabled on this instance. Configure WORKSPACE_HUB in wrangler.toml to enable.",
			},
			501
		);
	}

	const upgradeHeader = c.req.header("Upgrade");
	if (upgradeHeader !== "websocket") {
		return c.text("Expected Upgrade: websocket", 426);
	}

	const workspace = c.get("workspace");
	const id = c.env.WORKSPACE_HUB.idFromName(workspace.id);
	const stub = c.env.WORKSPACE_HUB.get(id);

	return stub.fetch(buildHubRequest(c));
});

export { router as realtimeRouter };
