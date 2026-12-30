import type { Env, HonoEnv } from "@projektor/types";
import type { Context, Next } from "hono";
import { z } from "zod";
import { unauthorizedChallenge } from "../auth/challenge";
import { PUBLIC_VIEWER_EMAIL, PUBLIC_VIEWER_READ_ONLY } from "../auth/public-viewer";
import type { Capability } from "../auth/scopes";
import {
	capabilityForMethod,
	capabilityForOAuthScope,
	parseScopes,
	tokenAllows,
} from "../auth/scopes";
import { setBounded } from "../lib/bounded-map";
import {
	CREDENTIAL_LAPSED_MESSAGE,
	hasLapsed,
	lapseEnforced,
	MAX_LAPSE_DAYS,
	recordSignIn,
	resetSignInChecksForTests,
	signedInAtSql,
	TOKEN_EXPIRED_MESSAGE,
	tokenExpirySql,
} from "../services/credential-limits";
import { ensureUserProvisioned, provisionPublicViewer } from "../services/provisioning";
import { findUsersByEmail, normalizeEmail } from "../services/user-emails";
import { extractProviderDisplayName, type UserNameSource } from "../services/user-profile";
import { bumpRateCounter, tokenHashFor } from "./rate-limit";
import { crossSiteRefusal } from "./same-origin";
import {
	credentialRefusal,
	mcpWorkspaceIdFromPath,
	mcpWorkspaceTarget,
	prefetchWorkspaceLookup,
} from "./workspace";

// PROJ-656: the shared viewer is one identity for every anonymous visitor on the
// internet, so it must never be treated as a person who can agree to something —
// notably, it cannot consent to an OAuth grant (routes/oauth.ts).
export function isPublicViewer(user: Readonly<{ email: string }>): boolean {
	return user.email === PUBLIC_VIEWER_EMAIL;
}

/**
 * PROJ-903 / PROJ-917: credential minting and revocation happen only from an
 * interactive human session (Cloudflare Access JWT or the dev bypass). A bearer
 * token or OAuth grant is `authKind === "agent"` and is refused, as is the shared
 * PUBLIC_READ_ONLY viewer (human but anonymous). Returns a 403 response to send, or
 * null when the caller may proceed.
 */
export function requireInteractiveHuman(c: Context<HonoEnv>, message: string): Response | null {
	const user = c.get("user") as { email: string } | undefined;
	if (c.get("authKind") !== "human" || !user || isPublicViewer(user)) {
		return c.json({ error: message }, 403);
	}
	return null;
}

// PROJ-1210: refused by default, so a new hand-written route can't forget the check.
// /mcp/ is always POST (operations/define.ts guards its tools), and /auth and /oauth refuse
// the viewer themselves. Two exceptions: a realtime socket is a GET that holds a Durable
// Object connection open, and a project view is a no-op for the viewer (recordProjectView)
// that the web app sends from every project page.
function refusedForPublicViewer(method: string, path: string): boolean {
	if (!path.startsWith("/api/")) return false;
	if (/^\/api\/(workspaces\/[^/]+\/)?realtime$/.test(path)) return true;
	if (method === "GET" || method === "HEAD") return false;
	return !/^\/api\/projects\/[^/]+\/view$/.test(path);
}

// Matches the truthy-string convention used by WORKSPACE_SUBDOMAIN_ROUTING (PROJ-296).
function isTruthy(v: string | undefined): boolean {
	return ["true", "1", "yes"].includes(v?.trim().toLowerCase() ?? "");
}

// PROJ-198: bound bearer-token guessing per source IP. The request rate-limiter keys
// authenticated traffic by token fingerprint, so a flood of *distinct* invalid tokens
// from one IP would otherwise each land in its own bucket and never throttle. Count
// failed bearer auths per IP and 429 once they exceed RATE_LIMIT_AUTH_FAIL_MAX. Tokens
// are 256-bit random, so this is defense-in-depth, not the primary control.
async function tooManyAuthFailures(c: Context<HonoEnv>): Promise<boolean> {
	const ip = c.req.header("CF-Connecting-IP") ?? "127.0.0.1";
	const windowSecs = parseInt(c.env.RATE_LIMIT_WINDOW_SECS ?? "60", 10);
	const limit = parseInt(c.env.RATE_LIMIT_AUTH_FAIL_MAX ?? "50", 10);
	// PROJ-867: a limiter outage must not turn a 401 into a 500 — fail open.
	try {
		const count = await bumpRateCounter(c.env, `authfail:${ip}`, windowSecs);
		return count > limit;
	} catch (err) {
		console.error("auth-failure rate-limit counter unavailable, failing open", {
			err: String(err),
		});
		return false;
	}
}

export interface AuthUser {
	id: string;
	email: string;
	name: string;
	nameSource?: UserNameSource | null;
}

type AuthOutcome = { kind: "skip" } | { kind: "deny"; response: Response } | { kind: "allow" };

// PROJ-430: separates "we could not check this token" from "this token is bad".
// The frontend reloads the page to re-authenticate on a 401, so reporting an
// unreachable JWKS endpoint as 401 sends the user through a login round-trip
// that cannot fix it — and reloading on a still-broken backend loops.
class AuthUnavailableError extends Error {}

// 0. OAuth 2.1 grant (PROJ-656/657). The provider has already verified the access
// token, checked its RFC 8707 audience against this exact URL, and decrypted the props
// recorded at consent onto the execution context — there is nothing left to
// authenticate here, only to translate into projektor's own request context.
//
// First in the chain, ahead of tryBearerTokenAuth: an OAuth access token is also a
// `Bearer`, and the API-token strategy would hash it, find no row, and deny before this
// ever ran.
type OAuthGrantProps = {
	userId: string;
	email: string;
	name: string;
	workspaceId: string;
	scopes: string[];
	// PROJ-889: recorded at consent for grants created after this change.
	clientId?: string;
};

function oauthGrantProps(c: Context<HonoEnv>): OAuthGrantProps | null {
	const props = (c.executionCtx as { props?: unknown } | undefined)?.props as
		| Partial<OAuthGrantProps>
		| undefined;
	if (!props?.userId || !props.workspaceId || !Array.isArray(props.scopes)) return null;
	return props as OAuthGrantProps;
}

async function tryOAuthGrantAuth(c: Context<HonoEnv>): Promise<AuthOutcome> {
	const props = oauthGrantProps(c);
	if (!props) return { kind: "skip" };

	const scopes = props.scopes
		.map(capabilityForOAuthScope)
		.filter((cap): cap is Capability => cap !== null);

	const scopeError = checkTokenScope(c, scopes);
	if (scopeError) return { kind: "deny", response: scopeError };

	c.set("user", { id: props.userId, email: props.email, name: props.name } satisfies AuthUser);
	// The audience check the provider already made confines the token to this
	// workspace's MCP path. Setting this makes workspaceMiddleware enforce the same
	// confinement independently, so a routing mistake that lands an OAuth request on
	// another workspace is a 403 rather than a cross-tenant read.
	c.set("tokenWorkspaceId", props.workspaceId);
	c.set("tokenScopes", scopes);
	// "agent", not "human", even though a person consented (PROJ-658). Two reasons, and
	// they point the same way. What lands on a comment or issue through this token was
	// written by a model, not typed by the person — the same thing a pk_ token from
	// Claude Code already records. And consentingUser() in routes/oauth.ts gates on
	// authKind === "human": calling this human would let an OAuth token approve further
	// grants, so a connector could quietly widen its own access.
	c.set("authKind", "agent");
	c.set("auth", {
		kind: "agent",
		method: "oauth",
		credentialId: oauthGrantIdFromRequest(c),
		clientId: props.clientId,
		scopes,
	});
	return { kind: "allow" };
}

// The provider's access token is `<userId>:<grantId>:<secret>` (see rate-limit.ts);
// the grant id is the stable credential identity across hourly token rotation.
function oauthGrantIdFromRequest(c: Context<HonoEnv>): string | undefined {
	const header = c.req.header("Authorization") ?? "";
	const parts = header.startsWith("Bearer ") ? header.slice(7).split(":") : [];
	return parts.length === 3 && parts[1] ? parts[1] : undefined;
}

// Separate from the user caches, so a cached user never stops the write.
function noteSignIn(c: Context<HonoEnv>, userId: string): void {
	const write = recordSignIn(c.env.DB, userId);
	if (write) c.executionCtx.waitUntil(write);
}

// 1. Cloudflare Access JWT (header or cookie)
async function tryCfAccessAuth(c: Context<HonoEnv>): Promise<AuthOutcome> {
	const cfJwt =
		c.req.header("Cf-Access-Jwt-Assertion") ??
		parseCookie(c.req.header("cookie") ?? "", "CF_Authorization");
	if (!cfJwt) return { kind: "skip" };
	if (c.req.header("Authorization")?.startsWith("Bearer ") && isServiceTokenJwt(cfJwt, c.env)) {
		return { kind: "skip" };
	}

	let user: AuthUser | null;
	try {
		user = await validateCfAccessJwt(cfJwt, c.env);
	} catch (err) {
		if (!(err instanceof AuthUnavailableError)) throw err;
		return {
			kind: "deny",
			response: c.json({ error: "Authentication temporarily unavailable" }, 503),
		};
	}
	if (!user) return { kind: "deny", response: c.json({ error: "Invalid Access token" }, 401) };

	await ensureUserProvisioned(c.env, user);
	noteSignIn(c, user.id);
	c.set("user", user);
	c.set("authKind", "human");
	c.set("auth", { kind: "human", method: "access" });
	return { kind: "allow" };
}

async function tooManyAuthFailuresResponse(
	c: Context<HonoEnv>,
	message: string
): Promise<Response> {
	return (await tooManyAuthFailures(c))
		? c.json({ error: "Too Many Requests" }, 429)
		: c.json({ error: message }, 401);
}

// PROJ-17: enforce the token's scope. REST is gated here by HTTP method
// (the single chokepoint where a token is authenticated). MCP is gated
// per-tool in routes/mcp.ts, since one POST /mcp can carry a read OR a
// write tool call, so method-based classification doesn't apply there.
function checkTokenScope(
	c: Context<HonoEnv>,
	scopes: ReturnType<typeof parseScopes>
): Response | null {
	if (c.req.path.startsWith("/mcp/")) return null;
	const required = capabilityForMethod(c.req.method);
	if (!tokenAllows(scopes, required)) {
		return c.json({ error: `Token lacks '${required}' scope` }, 403);
	}
	return null;
}

// PROJ-360: last_used_at is a coarse "when was this token last seen" audit field,
// not something that needs per-request precision — only rewrite it once per
// this window to cut D1 write volume on the hottest auth path (bearer/agent
// traffic hits this on every request).
const LAST_USED_AT_THROTTLE_SECS = 60;

async function authenticateApiToken(c: Context<HonoEnv>, token: string): Promise<AuthOutcome> {
	const hash = await tokenHashFor(c, token);
	const mcpWorkspaceId = mcpWorkspaceTarget(c);
	const row = await (mcpWorkspaceId
		? c.env.DB.prepare(
				`SELECT at.id, at.workspace_id, ${tokenExpirySql("at")} AS expires_at, at.scopes, at.last_used_at,
              u.id as user_id, u.email, u.name, ${signedInAtSql("u")} AS signed_in_at,
              tw.credential_lapse_days AS token_lapse_days,
              w.id as ws_id, w.name as ws_name, w.slug as ws_slug, m.role as ws_role,
              w.credential_lapse_days AS ws_lapse_days
       FROM api_tokens at
       LEFT JOIN users u ON u.id = at.user_id
       LEFT JOIN workspaces tw ON tw.id = at.workspace_id
       LEFT JOIN workspaces w ON w.id = ?
       LEFT JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = at.user_id
       WHERE at.token_hash = ?`
			).bind(mcpWorkspaceId, hash)
		: c.env.DB.prepare(
				`SELECT at.id, at.workspace_id, ${tokenExpirySql("at")} AS expires_at, at.scopes, at.last_used_at,
              u.id as user_id, u.email, u.name, ${signedInAtSql("u")} AS signed_in_at,
              tw.credential_lapse_days AS token_lapse_days
       FROM api_tokens at
       LEFT JOIN users u ON u.id = at.user_id
       LEFT JOIN workspaces tw ON tw.id = at.workspace_id
       WHERE at.token_hash = ?`
			).bind(hash)
	).first<{
		id: string;
		user_id: string;
		email: string;
		name: string;
		workspace_id: string | null;
		expires_at: number;
		signed_in_at: number | null;
		token_lapse_days: number | null;
		ws_lapse_days?: number | null;
		scopes: string | null;
		last_used_at: number | null;
		ws_id?: string | null;
		ws_name?: string | null;
		ws_slug?: string | null;
		ws_role?: string | null;
	}>();

	if (!row) {
		return { kind: "deny", response: await tooManyAuthFailuresResponse(c, "Unauthorized") };
	}
	if (row.expires_at < Date.now() / 1000) {
		const throttled = await tooManyAuthFailures(c);
		return {
			kind: "deny",
			response: throttled
				? c.json({ error: "Too Many Requests" }, 429)
				: credentialRefusal(c, TOKEN_EXPIRED_MESSAGE),
		};
	}
	// The token's own workspace, else the ceiling. workspaceMiddleware then applies the
	// period of the workspace the request names, which can only be shorter.
	if (
		lapseEnforced(c.env) &&
		row.signed_in_at !== null &&
		hasLapsed(row.signed_in_at, row.token_lapse_days ?? MAX_LAPSE_DAYS)
	) {
		return { kind: "deny", response: credentialRefusal(c, CREDENTIAL_LAPSED_MESSAGE) };
	}

	const scopes = parseScopes(row.scopes);
	const scopeError = checkTokenScope(c, scopes);
	if (scopeError) return { kind: "deny", response: scopeError };

	if (mcpWorkspaceId) {
		prefetchWorkspaceLookup(
			c,
			mcpWorkspaceId,
			row.ws_id
				? {
						id: row.ws_id,
						name: row.ws_name ?? "",
						slug: row.ws_slug ?? "",
						role: row.ws_role ?? null,
						lapse_days: row.ws_lapse_days ?? MAX_LAPSE_DAYS,
						signed_in_at: row.signed_in_at,
					}
				: null
		);
	}

	c.set("user", { id: row.user_id, email: row.email, name: row.name } satisfies AuthUser);
	c.set("tokenWorkspaceId", row.workspace_id);
	c.set("tokenScopes", scopes);
	c.set("credentialSignedInAt", row.signed_in_at);
	c.set("authKind", "agent");
	c.set("auth", {
		kind: "agent",
		method: token.startsWith("pk_") ? "pk" : "pat",
		credentialId: row.id,
		scopes,
	});

	const now = Math.floor(Date.now() / 1000);
	if (!row.last_used_at || now - row.last_used_at >= LAST_USED_AT_THROTTLE_SECS) {
		c.executionCtx.waitUntil(
			c.env.DB.prepare("UPDATE api_tokens SET last_used_at = ? WHERE token_hash = ?")
				.bind(now, hash)
				.run()
		);
	}

	return { kind: "allow" };
}

// 2. API token (Authorization: Bearer <token>)
async function tryBearerTokenAuth(c: Context<HonoEnv>): Promise<AuthOutcome> {
	const authHeader = c.req.header("Authorization");
	if (!authHeader?.startsWith("Bearer ")) return { kind: "skip" };

	const token = authHeader.slice(7);
	return authenticateApiToken(c, token);
}

// 3. Local dev bypass
async function tryDevBypassAuth(c: Context<HonoEnv>): Promise<AuthOutcome> {
	if (c.env.ENVIRONMENT !== "development" || !c.env.DEV_USER_EMAIL) return { kind: "skip" };
	// PROJ-660: never on /mcp/. A remote MCP client learns it needs to authenticate by
	// getting a 401 with the RFC 9728 challenge on it; answering 200 instead tells the
	// client the server wants no credential at all, so the whole connector flow is
	// silently unreachable on any instance with the bypass on. That is precisely the
	// configuration an Access-free test instance has to run in.
	//
	// Nothing is lost: a `pk_` bearer token is strategy 2 and still authenticates MCP
	// here, and the bypass exists for browsing the UI without a login (README, e2e),
	// which is untouched.
	if (mcpWorkspaceIdFromPath(c.req.path)) return { kind: "skip" };

	const user = await upsertUserByEmail(c.env.DEV_USER_EMAIL, c.env.DB);
	await ensureUserProvisioned(c.env, user);
	noteSignIn(c, user.id);
	c.set("user", user);
	c.set("authKind", "human");
	c.set("auth", { kind: "human", method: "dev" });
	return { kind: "allow" };
}

// 4. Public read-only viewer (PROJ-373) — opt-in fallback, only when nothing else matched
async function tryPublicViewerAuth(c: Context<HonoEnv>): Promise<AuthOutcome> {
	if (!isTruthy(c.env.PUBLIC_READ_ONLY)) return { kind: "skip" };
	if (refusedForPublicViewer(c.req.method, c.req.path)) {
		return { kind: "deny", response: c.json({ error: PUBLIC_VIEWER_READ_ONLY }, 403) };
	}

	const user = await upsertUserByEmail(PUBLIC_VIEWER_EMAIL, c.env.DB, c.env.KV);
	await provisionPublicViewer(c.env, user);
	c.set("user", user);
	c.set("authKind", "human");
	c.set("auth", { kind: "human", method: "public" });
	return { kind: "allow" };
}

// PROJ-651: attach the RFC 9728 challenge to MCP 401s. Applied once here rather than
// at each of the three deny sites (invalid CF Access JWT, failed bearer, nothing
// matched) so a future deny path cannot silently ship without it.
//
// Narrow by design: only status 401, and only on /mcp/<workspaceId>. /api/* 401s stay
// byte-identical — the frontend reloads the page to re-authenticate on a 401 and that
// is load-bearing (PROJ-430) — and the 429 from the failed-auth throttle and the 503
// from an unreachable JWKS endpoint are left alone, since neither is an invitation to
// authenticate.
function withMcpAuthChallenge(c: Context<HonoEnv>, response: Response): Response {
	if (response.status !== 401 || response.headers.has("WWW-Authenticate")) return response;
	const workspaceId = mcpWorkspaceIdFromPath(c.req.path);
	if (!workspaceId) return response;
	response.headers.set("WWW-Authenticate", unauthorizedChallenge(c.req.url, workspaceId));
	return response;
}

export async function authMiddleware(c: Context<HonoEnv>, next: Next) {
	// tryPublicViewerAuth is last: a real CF Access session, bearer token, or dev
	// bypass always wins so a logged-in user is never demoted to the anonymous
	// viewer just because PUBLIC_READ_ONLY happens to be on too.
	for (const attempt of [
		tryOAuthGrantAuth,
		tryCfAccessAuth,
		tryBearerTokenAuth,
		tryDevBypassAuth,
		tryPublicViewerAuth,
	]) {
		const outcome = await attempt(c);
		if (outcome.kind === "deny") return withMcpAuthChallenge(c, outcome.response);
		if (outcome.kind !== "allow") continue;
		// Only a browser session travels with another site's request; a token has to be sent.
		return (c.get("authKind") === "human" && crossSiteRefusal(c)) || next();
	}

	return withMcpAuthChallenge(c, c.json({ error: "Unauthorized" }, 401));
}

/**
 * Pure JWT verifier with injectable keys — no network I/O.
 * Exported so tests can generate a key pair, pre-populate keys[], and exercise
 * the validation logic without hitting CF's JWKS endpoint or KV.
 * The live path (validateCfAccessJwt) calls this after fetching/caching keys.
 */
// PROJ-879: the decoded JSON is untrusted until parsed. Previously it was cast, so a
// JWT without `exp` compared `undefined < now` → false → never expired, and one without
// `email` (a Cloudflare Access *service-token* JWT) crashed provisioning with a 500.
// Now: `exp`, `aud` and `iss` are required; `email` is required too, because every
// Access identity projektor serves is a person; a service-token JWT only defers to a bearer.
const JwtHeaderSchema = z.object({ alg: z.string(), kid: z.string().optional() });
const JwtPayloadSchema = z.object({
	exp: z.number(),
	iat: z.number().optional(),
	aud: z.union([z.string(), z.array(z.string())]),
	iss: z.string(),
	email: z.string().min(1).optional(),
	name: z.unknown().optional(),
	given_name: z.unknown().optional(),
	family_name: z.unknown().optional(),
	custom: z.unknown().optional(),
});
type JwtHeader = z.infer<typeof JwtHeaderSchema>;
type JwtPayload = z.infer<typeof JwtPayloadSchema>;

function decodeJwtFields(
	parts: readonly string[]
): { header: JwtHeader; payload: JwtPayload } | null {
	try {
		const header = JwtHeaderSchema.safeParse(JSON.parse(base64urlDecodeUtf8(parts[0])));
		const payload = JwtPayloadSchema.safeParse(JSON.parse(base64urlDecodeUtf8(parts[1])));
		if (!header.success || !payload.success) return null;
		return { header: header.data, payload: payload.data };
	} catch {
		return null;
	}
}

function jwtClaimsValid(
	header: JwtHeader,
	payload: JwtPayload,
	audience: string,
	issuer: string
): payload is JwtPayload & { email: string } {
	return (
		jwtIdentityClaimsValid(header, payload, audience, issuer) && typeof payload.email === "string"
	);
}

function jwtIdentityClaimsValid(
	header: JwtHeader,
	payload: JwtPayload,
	audience: string,
	issuer: string
): boolean {
	if (header.alg !== "RS256") return false;

	const now = Math.floor(Date.now() / 1000);
	if (payload.exp < now) return false;

	const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
	if (!aud.includes(audience)) return false;

	return payload.iss === issuer;
}

function isServiceTokenJwt(jwt: string, env: Env): boolean {
	const parts = jwt.split(".");
	if (parts.length !== 3) return false;
	const decoded = decodeJwtFields(parts);
	return (
		decoded !== null &&
		decoded.payload.email === undefined &&
		jwtIdentityClaimsValid(
			decoded.header,
			decoded.payload,
			env.CF_ACCESS_AUDIENCE,
			`https://${env.CF_ACCESS_TEAM_DOMAIN}`
		)
	);
}

async function verifySignatureAgainstKeys(
	parts: readonly string[],
	keys: readonly JsonWebKey[]
): Promise<boolean> {
	const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
	const sig = base64urlToUint8Array(parts[2]);

	for (const jwk of keys) {
		try {
			const key = await crypto.subtle.importKey(
				"jwk",
				jwk,
				{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
				false,
				["verify"]
			);
			if (await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, signingInput)) return true;
		} catch {}
	}

	return false;
}

export async function verifyJwtPayload(
	jwt: string,
	keys: JsonWebKey[],
	audience: string,
	issuer: string
): Promise<{ email: string; displayName?: string } | null> {
	const parts = jwt.split(".");
	if (parts.length !== 3) return null;

	const decoded = decodeJwtFields(parts);
	if (!decoded) return null;

	const { header, payload } = decoded;
	if (!jwtClaimsValid(header, payload, audience, issuer)) return null;

	const valid = await verifySignatureAgainstKeys(parts, keys);
	if (!valid) return null;
	const displayName = extractProviderDisplayName(payload);
	return displayName ? { email: payload.email, displayName } : { email: payload.email };
}

// Pre-screen without keys: avoids a JWKS fetch for obviously-invalid tokens.
// Mirrors the order of checks in verifyJwtPayload so early exits fire first.
function preScreenCfAccessJwt(parts: readonly string[], env: Env): boolean {
	const decoded = decodeJwtFields(parts);
	if (!decoded) return false;
	return jwtClaimsValid(
		decoded.header,
		decoded.payload,
		env.CF_ACCESS_AUDIENCE,
		`https://${env.CF_ACCESS_TEAM_DOMAIN}`
	);
}

async function validateCfAccessJwt(jwt: string, env: Env): Promise<AuthUser | null> {
	const parts = jwt.split(".");
	if (parts.length !== 3) return null;
	if (!preScreenCfAccessJwt(parts, env)) return null;
	// All field checks passed — now fetch keys and verify the signature.
	const keys = await getCfAccessKeysOrUnavailable(env);
	let result = await verifyJwtPayload(
		jwt,
		keys,
		env.CF_ACCESS_AUDIENCE,
		`https://${env.CF_ACCESS_TEAM_DOMAIN}`
	);
	if (!result) {
		// PROJ-358: claims already passed the pre-screen above, so a null result
		// here means the signature didn't match any cached key — most likely
		// Cloudflare rotated its Access signing keys since we cached them. Force
		// one rate-limited refetch and retry before giving up, instead of
		// leaving every login failing until both cache layers expire.
		const freshKeys = await getCfAccessKeysOrUnavailable(env, { forceRefresh: true });
		if (freshKeys !== keys) {
			result = await verifyJwtPayload(
				jwt,
				freshKeys,
				env.CF_ACCESS_AUDIENCE,
				`https://${env.CF_ACCESS_TEAM_DOMAIN}`
			);
		}
	}
	if (!result) return null;
	return upsertUserByEmail(result.email, env.DB, env.KV, result.displayName);
}

// PROJ-354: both caches below are read on every authenticated CF Access request.
// A Worker isolate serves many requests before Cloudflare recycles it, so an
// isolate-local (module-scope) cache in front of the KV read cuts the vast
// majority of that KV read volume — KV remains the cross-isolate/cold-start
// fallback and the TTL source of truth; these local TTLs only bound staleness
// within a single isolate's lifetime.
let inMemoryCertsCache: { keys: JsonWebKey[]; expiresAt: number } | null = null;
const CERTS_LOCAL_TTL_MS = 3600 * 1000;

// PROJ-358: bounds how often a burst of stale-key-signed tokens can force a real
// network fetch of the JWKS endpoint.
let lastForcedRefreshAt = 0;
const FORCE_REFRESH_COOLDOWN_MS = 60 * 1000;

async function fetchAndCacheCfAccessKeys(env: Env): Promise<JsonWebKey[]> {
	const res = await fetch(`https://${env.CF_ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`);
	if (!res.ok) throw new Error("Failed to fetch CF Access certs");
	const { keys } = await res.json<{ keys: JsonWebKey[] }>();

	try {
		await env.KV.put("cf-access-certs", JSON.stringify(keys), { expirationTtl: 3600 });
	} catch (err) {
		console.error("[auth] failed to cache cf-access-certs in KV, continuing without it:", err);
	}
	inMemoryCertsCache = { keys, expiresAt: Date.now() + CERTS_LOCAL_TTL_MS };
	return keys;
}

// A cold cache plus an unreachable/erroring JWKS endpoint leaves us unable to
// verify anything — surface that as its own failure rather than an auth verdict.
async function getCfAccessKeysOrUnavailable(
	env: Env,
	opts?: { forceRefresh?: boolean }
): Promise<JsonWebKey[]> {
	try {
		return await getCfAccessKeys(env, opts);
	} catch {
		throw new AuthUnavailableError();
	}
}

async function getCfAccessKeys(
	env: Env,
	opts?: Readonly<{ forceRefresh?: boolean }>
): Promise<JsonWebKey[]> {
	if (opts?.forceRefresh) {
		const now = Date.now();
		if (now - lastForcedRefreshAt >= FORCE_REFRESH_COOLDOWN_MS) {
			lastForcedRefreshAt = now;
			return fetchAndCacheCfAccessKeys(env);
		}
		// Within cooldown — another request already forced a refresh recently;
		// fall through to whatever's cached rather than hitting the network again.
	}

	if (inMemoryCertsCache && inMemoryCertsCache.expiresAt > Date.now()) {
		return inMemoryCertsCache.keys;
	}

	let cached: unknown;
	try {
		cached = await env.KV.get("cf-access-certs", "json");
	} catch (err) {
		console.error("[auth] failed to read cf-access-certs from KV, fetching fresh:", err);
	}
	if (cached) {
		const keys = cached as JsonWebKey[];
		inMemoryCertsCache = { keys, expiresAt: Date.now() + CERTS_LOCAL_TTL_MS };
		return keys;
	}

	return fetchAndCacheCfAccessKeys(env);
}

const inMemoryUserCache = new Map<string, { user: AuthUser; expiresAt: number }>();
const USER_LOCAL_TTL_MS = 300 * 1000;

// Test-only: clear the isolate-local caches above. Without this, a test that exercises a
// second real CF Access JWT verification with a *different* keypair than an earlier test in
// the same file would hit the still-warm cache and verify against the wrong keys.
export function resetAuthCachesForTests(): void {
	inMemoryCertsCache = null;
	lastForcedRefreshAt = 0;
	inMemoryUserCache.clear();
	resetSignInChecksForTests();
}

// v2: keyed by address without capitals. Entries under the old keys must not be read.
function userCacheKey(email: string): string {
	return `user-by-email:v2:${normalizeEmail(email)}`;
}

export async function invalidateUserCache(email: string, kv?: KVNamespace): Promise<void> {
	const key = userCacheKey(email);
	inMemoryUserCache.delete(key);
	if (kv) {
		try {
			await kv.delete(key);
		} catch (err) {
			console.error(`[auth] failed to delete ${key} from KV:`, err);
		}
	}
}

async function upsertUserByEmail(
	email: string,
	db: D1Database,
	kv?: KVNamespace,
	providerName?: string
): Promise<AuthUser> {
	const key = userCacheKey(email);
	const local = inMemoryUserCache.get(key);
	if (
		local &&
		local.expiresAt > Date.now() &&
		(!providerName || local.user.nameSource !== "fallback")
	) {
		return local.user;
	}

	if (kv) {
		let cached: unknown;
		try {
			cached = await kv.get(key, "json");
		} catch (err) {
			console.error(`[auth] failed to read ${key} from KV, continuing:`, err);
		}
		if (cached) {
			const user = cached as AuthUser;
			if (!providerName || user.nameSource !== "fallback") {
				setBounded(inMemoryUserCache, key, { user, expiresAt: Date.now() + USER_LOCAL_TTL_MS });
				return user;
			}
		}
	}

	// The anonymous account is its exact stored address: a copy spelled otherwise may hold access.
	const find = async () => {
		const found = await findUsersByEmail(db, email);
		return email === PUBLIC_VIEWER_EMAIL ? found.filter((u) => u.email === email) : found;
	};
	let matches = await find();
	if (matches.length === 0) {
		await db
			.prepare(
				`INSERT INTO users (id, email, name, name_source, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(email) DO NOTHING`
			)
			.bind(
				crypto.randomUUID(),
				normalizeEmail(email),
				providerName ?? email.split("@")[0],
				providerName ? "provider" : "fallback",
				Math.floor(Date.now() / 1000)
			)
			.run();
		matches = await find();
	}
	let user = matches[0];
	if (!user) throw new Error("Failed to upsert user");

	// A stored display name chosen by the person (or a pre-migration row with NULL
	// name_source) is authoritative and must survive the next login. An auto-generated
	// email-prefix placeholder (`name_source = 'fallback'`, including invited accounts)
	// upgrades once a verified provider supplies a non-blank name.
	if (providerName && user.nameSource === "fallback") {
		await db
			.prepare(
				`UPDATE users SET name = ?, name_source = 'provider'
         WHERE id = ? AND name_source = 'fallback'`
			)
			.bind(providerName, user.id)
			.run();
		user = { ...user, name: providerName, nameSource: "provider" };
	}

	// Not cached while duplicates exist: which account is used depends on the spelling. Nor may
	// a copy of the anonymous account be cached under its key.
	const copyOfPublicViewer =
		normalizeEmail(email) === PUBLIC_VIEWER_EMAIL && user.email !== PUBLIC_VIEWER_EMAIL;
	if (matches.length > 1 || copyOfPublicViewer) return user;

	if (kv) {
		try {
			await kv.put(key, JSON.stringify(user), { expirationTtl: 300 });
		} catch (err) {
			console.error(`[auth] failed to cache ${key} in KV, continuing without it:`, err);
		}
	}
	setBounded(inMemoryUserCache, key, { user, expiresAt: Date.now() + USER_LOCAL_TTL_MS });

	return user;
}

function parseCookie(cookieHeader: string, name: string): string | undefined {
	for (const part of cookieHeader.split(";")) {
		const [k, ...rest] = part.trim().split("=");
		if (k.trim() === name) return rest.join("=").trim();
	}
	return undefined;
}

function base64urlDecode(s: string): string {
	const padded = s.replace(/-/g, "+").replace(/_/g, "/") + "==".slice(0, (4 - (s.length % 4)) % 4);
	return atob(padded);
}

function base64urlToUint8Array(s: string): Uint8Array {
	const binary = base64urlDecode(s);
	return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function base64urlDecodeUtf8(s: string): string {
	return new TextDecoder().decode(base64urlToUint8Array(s));
}
