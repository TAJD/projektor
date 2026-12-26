import type { HonoEnv } from "@projektor/types";
import type { Context, Next } from "hono";
import { unauthorizedChallenge } from "../auth/challenge";
import {
	CREDENTIAL_LAPSED_MESSAGE,
	hasLapsed,
	lapseEnforced,
	signedInAtSql,
} from "../services/credential-limits";

// PROJ-296: accept common truthy spellings so operators don't silently
// disable subdomain routing with e.g. "1", "yes", or a non-"true" TOML bool.
export function subdomainRoutingEnabled(v: string | undefined): boolean {
	return ["true", "1", "yes"].includes(v?.trim().toLowerCase() ?? "");
}

// PROJ-295: the leading label of a Host header, but only when it plausibly
// names a tenant subdomain (3+ labels, not localhost/an IP) rather than a
// bare apex or a CDN/proxy artifact.
function subdomainCandidate(host: string | undefined): string | undefined {
	if (!host) return undefined;
	const hostname = host.split(":")[0];
	if (hostname === "localhost" || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return undefined;
	const labels = hostname.split(".");
	if (labels.length < 3) return undefined;
	return labels[0];
}

// PROJ-295: warn (but keep failing closed) when a would-be-valid subdomain is being
// ignored because the flag is off — this catches the silent per-tenant outage an
// upgrade could otherwise cause.
async function warnIfIgnoredSubdomain(
	c: Context<HonoEnv>,
	headerSlug: string | undefined,
	routingEnabled: boolean
): Promise<void> {
	if (headerSlug || routingEnabled) return;
	const candidateSlug = subdomainCandidate(c.req.header("host"));
	if (!candidateSlug) return;
	const resolvable = await c.env.DB.prepare("SELECT id FROM workspaces WHERE slug = ?")
		.bind(candidateSlug)
		.first<{ id: string }>();
	if (resolvable) {
		console.warn(
			`workspace subdomain "${candidateSlug}" would resolve but WORKSPACE_SUBDOMAIN_ROUTING is off; rejecting request`
		);
	}
}

// PROJ-348: the MCP endpoint (POST /mcp/<workspaceId>) carries the workspace UUID
// in its path, so it can resolve the workspace without an X-Workspace-Slug header.
// The Claude app's Connectors UI restricts custom request headers to a fixed
// allowlist that excludes X-Workspace-Slug, so header-only resolution blocks it.
// Exported so middleware/auth.ts can build the RFC 9728 challenge for the same
// workspace it is refusing access to (PROJ-651), without a second copy of the
// path shape drifting away from this one.
export function mcpWorkspaceIdFromPath(path: string): string | undefined {
	return /^\/mcp\/([^/]+)$/.exec(path)?.[1];
}

// PROJ-16: when auth came from a workspace-scoped token, enforce confinement.
// null = user-scoped token (allowed in any workspace the user is a member of).
// undefined = CF Access / dev-bypass (no token — the membership check below is the gate).
// Checked before membership so a token pointed at the wrong workspace gets the same 403
// it always did, rather than leaking whether the caller happens to be a member there.
export function tokenConfinedToOtherWorkspace(
	row: Readonly<{ id: string }>,
	tokenWorkspaceId: string | null | undefined
): boolean {
	return tokenWorkspaceId != null && row.id !== tokenWorkspaceId;
}

async function missingWorkspaceResponse(
	c: Context<HonoEnv>,
	headerSlug: string | undefined,
	routingEnabled: boolean
): Promise<Response> {
	await warnIfIgnoredSubdomain(c, headerSlug, routingEnabled);
	return c.json(
		{
			error: routingEnabled
				? "Workspace not specified"
				: "Workspace not specified: missing X-Workspace-Slug header",
		},
		400
	);
}

// Workspace resolved from the X-Workspace-Slug header, or (opt-in) the Host header's
// subdomain, or (opt-in, PROJ-494) a `?workspace=` query param. See
// WORKSPACE_SUBDOMAIN_ROUTING in packages/types/src/env.ts. (PROJ-267)
// PROJ-348: falls back to the MCP path's workspace UUID when no slug was resolved.
// The token-workspace-scope check in workspaceMiddleware is unchanged and remains
// the security boundary — a token minted for another workspace is still rejected there.
//
// PROJ-494: the query-param fallback exists for GET requests a browser makes as a
// subresource load (an inline `<img src="/api/files/:id?workspace=...">` in rendered
// wiki content) — those can't attach a custom header the way apiFetch does. It's the
// lowest-precedence source and only consulted when index.ts has explicitly opted the
// route in via allowQueryWorkspaceFallback (GET on /api/files* and the PROJ-1037 link
// card image, /api/link-preview/image, only) — see AGENTS.md's
// workspace-scoping invariant and the PROJ-494 PR description for why this is scoped
// that narrowly rather than applied to workspaceMiddleware generally.
function resolveWorkspaceTarget(
	c: Context<HonoEnv>,
	headerSlug: string | undefined,
	routingEnabled: boolean
): { slug: string | undefined; mcpWorkspaceId: string | undefined } {
	const queryFallback = c.get("allowQueryWorkspaceFallback")
		? (c.req.query("workspace") ?? undefined)
		: undefined;
	const slug =
		headerSlug ??
		(routingEnabled ? c.req.header("host")?.split(".")[0] : undefined) ??
		queryFallback;
	const mcpWorkspaceId = slug ? undefined : mcpWorkspaceIdFromPath(c.req.path);
	return { slug, mcpWorkspaceId };
}

/**
 * The workspace slug named by the request (X-Workspace-Slug, or the subdomain when
 * routing is enabled), without requiring membership. `/auth/me` uses this to report
 * the effective workspace and the caller's membership in it.
 */
export function requestWorkspaceSlug(c: Context<HonoEnv>): string | undefined {
	const headerSlug = c.req.header("X-Workspace-Slug");
	const routingEnabled = subdomainRoutingEnabled(c.env.WORKSPACE_SUBDOMAIN_ROUTING);
	return resolveWorkspaceTarget(c, headerSlug, routingEnabled).slug;
}

type WorkspaceRow = {
	id: string;
	name: string;
	slug: string;
	role: string | null;
	lapse_days: number;
	signed_in_at: number | null;
};

/** 401 for a recognised credential that is no longer accepted, with the reason. */
export function credentialRefusal(c: Context<HonoEnv>, message: string): Response {
	const response = c.json({ error: message }, 401);
	const workspaceId = mcpWorkspaceIdFromPath(c.req.path);
	if (workspaceId) {
		response.headers.set(
			"WWW-Authenticate",
			unauthorizedChallenge(c.req.url, workspaceId, message)
		);
	}
	return response;
}

// A browser session is the sign-in itself; only tokens and OAuth grants can lapse.
export function credentialLapsedFor(
	c: Context<HonoEnv>,
	row: Readonly<{ lapse_days: number; signed_in_at: number | null }>
): boolean {
	return (
		c.get("authKind") === "agent" &&
		lapseEnforced(c.env) &&
		row.signed_in_at !== null &&
		hasLapsed(row.signed_in_at, row.lapse_days)
	);
}

const prefetchedLookups = new WeakMap<Request, { workspaceId: string; row: WorkspaceRow | null }>();

export function mcpWorkspaceTarget(c: Context<HonoEnv>): string | undefined {
	const headerSlug = c.req.header("X-Workspace-Slug");
	const routingEnabled = subdomainRoutingEnabled(c.env.WORKSPACE_SUBDOMAIN_ROUTING);
	return resolveWorkspaceTarget(c, headerSlug, routingEnabled).mcpWorkspaceId;
}

export function prefetchWorkspaceLookup(
	c: Context<HonoEnv>,
	workspaceId: string,
	row: WorkspaceRow | null
): void {
	prefetchedLookups.set(c.req.raw, { workspaceId, row });
}

export async function workspaceMiddleware(c: Context<HonoEnv>, next: Next) {
	const headerSlug = c.req.header("X-Workspace-Slug");
	const routingEnabled = subdomainRoutingEnabled(c.env.WORKSPACE_SUBDOMAIN_ROUTING);
	const { slug, mcpWorkspaceId } = resolveWorkspaceTarget(c, headerSlug, routingEnabled);

	if (!slug && !mcpWorkspaceId) {
		return missingWorkspaceResponse(c, headerSlug, routingEnabled);
	}

	// PROJ-432: the workspace and this user's membership of it in one round trip. They were
	// two sequential D1 queries, on a path every authenticated request goes through. A LEFT
	// JOIN keeps the two outcomes distinguishable: no row at all is a missing workspace
	// (404), a row with a null role is a non-member (403).
	const prefetched = prefetchedLookups.get(c.req.raw);
	let row: WorkspaceRow | null;
	if (prefetched && mcpWorkspaceId && prefetched.workspaceId === mcpWorkspaceId) {
		row = prefetched.row;
	} else {
		const user = c.get("user") as { id: string };
		const lookup = `SELECT w.id, w.name, w.slug, m.role,
		                       w.credential_lapse_days AS lapse_days,
		                       ${signedInAtSql("u")} AS signed_in_at
		                FROM workspaces w
		                LEFT JOIN workspace_members m
		                  ON m.workspace_id = w.id AND m.user_id = ?
		                LEFT JOIN users u ON u.id = m.user_id
		                WHERE w.${mcpWorkspaceId ? "id" : "slug"} = ?`;
		row = await c.env.DB.prepare(lookup)
			.bind(user.id, mcpWorkspaceId ?? slug)
			.first<WorkspaceRow>();
	}

	if (!row) return c.json({ error: "Workspace not found" }, 404);

	if (tokenConfinedToOtherWorkspace(row, c.get("tokenWorkspaceId"))) {
		return c.json({ error: "Forbidden" }, 403);
	}
	if (!row.role) return c.json({ error: "Forbidden" }, 403);
	if (credentialLapsedFor(c, row)) return credentialRefusal(c, CREDENTIAL_LAPSED_MESSAGE);

	c.set("workspace", { id: row.id, name: row.name, slug: row.slug });
	c.set("role", row.role);

	return next();
}

export async function optionalWorkspaceMiddleware(c: Context<HonoEnv>, next: Next) {
	const headerSlug = c.req.header("X-Workspace-Slug");
	const routingEnabled = subdomainRoutingEnabled(c.env.WORKSPACE_SUBDOMAIN_ROUTING);
	if (!resolveWorkspaceTarget(c, headerSlug, routingEnabled).slug) return next();
	return workspaceMiddleware(c, next);
}

export async function pathWorkspaceMiddleware(c: Context<HonoEnv>, next: Next) {
	const workspace = c.get("workspace") as { slug: string } | undefined;
	if (c.req.param("slug") !== workspace?.slug) {
		return c.json({ error: "Workspace not found" }, 404);
	}
	return next();
}
