import { env, SELF } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { purgeExpiredOAuthData } from "../index";
import { provideOAuthHelpers } from "../lib/oauth-helpers";
import { oauthApi } from "../oauth/provider";
import { resetSignInChecksForTests } from "../services/credential-limits";
import { recordProviderRevocation, relyingPartyHost } from "../services/oauth";
import { accessJwt, b64url, installAccessKeys } from "./access-jwt";
import { seedFixture, seedMember, seedToken, seedUser, seedWorkspace, toolError } from "./helpers";

// PROJ-656/657: the OAuth 2.1 authorization code flow, end to end.
//
// These tests drive the real provider, not a stand-in: a browser session consents, the
// client exchanges the code with a PKCE verifier, and the resulting access token is
// used against the MCP endpoint. What they are guarding is the seam between the OAuth
// library and projektor — who may consent, which workspace a grant is bound to, and
// whether that binding actually holds when the token is spent somewhere else.

const HOST = "https://projektor.example.com";
const CLIENT_REDIRECT = "https://claude.ai/api/mcp/auth_callback";

// The rate limiter is IP-keyed for requests with no bearer token, and
// wrangler.test.toml sets RATE_LIMIT_AUTH_MAX=3. A whole authorization flow is more
// than three such requests, so each test gets its own bucket.
let clientIp: string;
function browserHeaders(extra: Record<string, string> = {}): Record<string, string> {
	return { "CF-Connecting-IP": clientIp, ...extra };
}

// ---------------------------------------------------------------------------
// A registered OAuth client, written straight into OAUTH_KV.
//
// The provider only exposes createClient through OAuthHelpers, which exists inside a
// request it is handling — there is no way to register a client from out here. Writing
// the record directly couples these tests to the library's storage layout (`client:<id>`
// holding a ClientInfo), which is the smaller of two evils: the alternative is a CIMD
// client, whose registration is an outbound HTTPS fetch of a metadata document that no
// test runtime can serve.
// ---------------------------------------------------------------------------

async function seedOAuthClient(
	redirectUris: string[] = [CLIENT_REDIRECT]
): Promise<{ clientId: string }> {
	// Opaque, i.e. a DCR-registered client. A CIMD client's id is an HTTPS URL the
	// provider fetches over the network, which is not seedable from a test.
	const clientId = `test-client-${crypto.randomUUID().slice(0, 8)}`;
	await env.OAUTH_KV.put(
		`client:${clientId}`,
		JSON.stringify({
			clientId,
			redirectUris,
			clientName: "Test Connector",
			grantTypes: ["authorization_code", "refresh_token"],
			responseTypes: ["code"],
			registrationDate: Math.floor(Date.now() / 1000),
			// Public client: no secret, PKCE is the only proof of possession. This is
			// what Claude is, and what the metadata document advertises via
			// token_endpoint_auth_methods_supported: ["none"].
			tokenEndpointAuthMethod: "none",
		})
	);
	return { clientId };
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
	const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	return { verifier, challenge: b64url(new Uint8Array(digest)) };
}

function authorizeUrl(
	opts: Readonly<{
		clientId: string;
		resource?: string;
		scope?: string;
		challenge: string;
		redirectUri?: string;
		state?: string;
	}>
): string {
	const url = new URL(`${HOST}/oauth/authorize`);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("client_id", opts.clientId);
	url.searchParams.set("redirect_uri", opts.redirectUri ?? CLIENT_REDIRECT);
	url.searchParams.set("state", opts.state ?? "opaque-state");
	url.searchParams.set("code_challenge", opts.challenge);
	url.searchParams.set("code_challenge_method", "S256");
	if (opts.scope !== undefined) url.searchParams.set("scope", opts.scope);
	if (opts.resource !== undefined) url.searchParams.set("resource", opts.resource);
	return url.toString();
}

/** The hidden signed field the consent form carries. */
function consentTokenFrom(html: string): string {
	const match = /name="consent_token" value="([^"]+)"/.exec(html);
	expect(match, "consent screen did not render a consent_token").toBeTruthy();
	return (match as RegExpExecArray)[1];
}

async function postConsent(token: string, decision: string, jwt: string): Promise<Response> {
	return SELF.fetch(`${HOST}/oauth/authorize`, {
		method: "POST",
		headers: browserHeaders({
			"Cf-Access-Jwt-Assertion": jwt,
			"Content-Type": "application/x-www-form-urlencoded",
		}),
		body: new URLSearchParams({ consent_token: token, decision }).toString(),
		redirect: "manual",
	});
}

// The token endpoint has its own IP-keyed bound (it is served by the provider and never
// reaches Hono's limiter), and the test limit is 3. Each call presents a fresh address
// so a multi-step flow is not throttled by a control that has its own test below.
async function exchange(body: Record<string, string> | string, ip?: string): Promise<Response> {
	return SELF.fetch(`${HOST}/oauth/token`, {
		method: "POST",
		headers: {
			"CF-Connecting-IP": ip ?? `198.51.100.${Math.floor(Math.random() * 250) + 1}`,
			"Content-Type": "application/x-www-form-urlencoded",
		},
		body: typeof body === "string" ? body : new URLSearchParams(body).toString(),
	});
}

type TokenResponse = {
	access_token: string;
	refresh_token: string;
	token_type: string;
	expires_in: number;
	scope?: string;
};

/** Consent and exchange in one go — the whole flow a connector performs. */
async function connect(opts: {
	email: string;
	workspaceId: string;
	scope?: string;
	redirectUris?: string[];
	redirectUri?: string;
}): Promise<{ tokens: TokenResponse; clientId: string; resource: string }> {
	const jwt = await accessJwt(opts.email);
	const { clientId } = await seedOAuthClient(opts.redirectUris);
	const { verifier, challenge } = await pkce();
	const resource = `${HOST}/mcp/${opts.workspaceId}`;

	const consentPage = await SELF.fetch(
		authorizeUrl({
			clientId,
			resource,
			scope: opts.scope,
			challenge,
			redirectUri: opts.redirectUri,
		}),
		{ headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }) }
	);
	expect(consentPage.status).toBe(200);

	const approved = await postConsent(consentTokenFrom(await consentPage.text()), "approve", jwt);
	expect(approved.status).toBe(302);

	const code = new URL(approved.headers.get("Location") as string).searchParams.get("code");
	expect(code).toBeTruthy();

	const res = await exchange({
		grant_type: "authorization_code",
		code: code as string,
		redirect_uri: opts.redirectUri ?? CLIENT_REDIRECT,
		client_id: clientId,
		code_verifier: verifier,
		resource,
	});
	expect(res.status).toBe(200);
	return { tokens: await res.json<TokenResponse>(), clientId, resource };
}

function mcpCall(workspaceId: string, token: string, name: string, args: unknown = {}) {
	return SELF.fetch(`${HOST}/mcp/${workspaceId}`, {
		method: "POST",
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name, arguments: args },
		}),
	});
}

beforeEach(async () => {
	clientIp = `203.0.113.${Math.floor(Math.random() * 200) + 10}`;
	await installAccessKeys();
});

describe("PROJ-1214: a grant stays in the workspace it was consented for", () => {
	it("lists only that workspace and cannot create another", async () => {
		const workspace = await seedWorkspace(`oauth-1214-${crypto.randomUUID().slice(0, 8)}`);
		const other = await seedWorkspace(`oauth-1214-${crypto.randomUUID().slice(0, 8)}`);
		const user = await seedUser(`grant-1214-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspace.id, user.id, "owner");
		await seedMember(other.id, user.id, "owner");
		const { tokens } = await connect({ email: user.email, workspaceId: workspace.id });

		const listed = await mcpCall(workspace.id, tokens.access_token, "list_workspaces");
		const { result } = await listed.json<{ result: { content: Array<{ text: string }> } }>();
		expect((JSON.parse(result.content[0].text) as Array<{ id: string }>).map((w) => w.id)).toEqual([
			workspace.id,
		]);

		const slug = `oauth-1214-new-${crypto.randomUUID().slice(0, 8)}`;
		const created = await mcpCall(workspace.id, tokens.access_token, "create_workspace", {
			name: "New",
			slug,
		});
		expect(toolError(await created.json())?.code).toBe("forbidden");
		expect(await env.DB.prepare("SELECT 1 FROM workspaces WHERE slug = ?").bind(slug).first()).toBe(
			null
		);
	});
});

describe("only a signed-in human reaches the consent screen", () => {
	it("401s an anonymous request", async () => {
		const { challenge } = await pkce();
		const { clientId } = await seedOAuthClient();
		const res = await SELF.fetch(authorizeUrl({ clientId, challenge }), {
			headers: browserHeaders(),
		});

		expect(res.status).toBe(401);
	});

	it("refuses an API token — a pk_ credential cannot mint an OAuth grant", async () => {
		// The escalation this blocks: a leaked read-scoped API token being spent on a
		// consent screen to obtain a longer-lived credential in the user's name.
		const fixture = await seedFixture();
		const token = await seedToken(fixture.workspace.id, fixture.user.id);
		const { challenge } = await pkce();
		const { clientId } = await seedOAuthClient();

		const res = await SELF.fetch(
			authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${fixture.workspace.id}` }),
			{ headers: { Authorization: `Bearer ${token}` } }
		);

		expect(res.status).toBe(403);
		expect(await res.text()).toContain("Sign-in required");
	});

	it("refuses the shared PUBLIC_READ_ONLY viewer", async () => {
		// An instance running as a public demo has nobody who can authorize a
		// connector. Consenting as the shared viewer would hand every anonymous visitor
		// on the internet a token for the demo workspace.
		env.PUBLIC_READ_ONLY = "true";
		try {
			const { challenge } = await pkce();
			const { clientId } = await seedOAuthClient();
			const res = await SELF.fetch(authorizeUrl({ clientId, challenge }), {
				headers: browserHeaders(),
			});

			expect(res.status).toBe(403);
			expect(await res.text()).toContain("Sign-in required");
		} finally {
			env.PUBLIC_READ_ONLY = undefined as unknown as string;
		}
	});
});

describe("the authorization request must name a workspace the user belongs to", () => {
	it("rejects a request with no resource parameter", async () => {
		const jwt = await accessJwt("resource-less@example.com");
		const { clientId } = await seedOAuthClient();
		const { challenge } = await pkce();

		const res = await SELF.fetch(authorizeUrl({ clientId, challenge }), {
			headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }),
			redirect: "manual",
		});

		// Redirected, not rendered: the redirect_uri was validated by parseAuthRequest,
		// so the client gets a real OAuth error instead of a callback that never fires.
		expect(res.status).toBe(302);
		const location = new URL(res.headers.get("Location") as string);
		expect(location.origin + location.pathname).toBe(CLIENT_REDIRECT);
		expect(location.searchParams.get("error")).toBe("invalid_target");
		expect(location.searchParams.get("state")).toBe("opaque-state");
		// RFC 9207 — advertised in the AS metadata, so it has to actually be emitted.
		expect(location.searchParams.get("iss")).toBe(HOST);
	});

	it("rejects a resource that is not an MCP endpoint", async () => {
		const jwt = await accessJwt("wrong-shape@example.com");
		const { clientId } = await seedOAuthClient();
		const { challenge } = await pkce();

		const res = await SELF.fetch(
			authorizeUrl({ clientId, challenge, resource: `${HOST}/api/projects` }),
			{ headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }), redirect: "manual" }
		);

		expect(res.status).toBe(302);
		expect(new URL(res.headers.get("Location") as string).searchParams.get("error")).toBe(
			"invalid_target"
		);
	});

	it("refuses a workspace the signed-in user is not a member of", async () => {
		const outsider = "outsider@example.com";
		const other = await seedWorkspace();
		const jwt = await accessJwt(outsider);
		const { clientId } = await seedOAuthClient();
		const { challenge } = await pkce();

		const res = await SELF.fetch(
			authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${other.id}` }),
			{ headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }), redirect: "manual" }
		);

		// Rendered locally on purpose. Bouncing back with access_denied would tell the
		// client whether this user is a member of that workspace.
		expect(res.status).toBe(403);
		expect(await res.text()).toContain("Workspace unavailable");
	});
});

describe("the consent screen", () => {
	let workspaceId: string;
	let email: string;
	let jwt: string;

	beforeEach(async () => {
		const workspace = await seedWorkspace();
		workspaceId = workspace.id;
		email = `member-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspaceId, user.id, "member");
		jwt = await accessJwt(email);
	});

	it("names the workspace, the identity and the permissions being granted", async () => {
		const { clientId } = await seedOAuthClient();
		const { challenge } = await pkce();

		const res = await SELF.fetch(
			authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspaceId}` }),
			{ headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }) }
		);
		const body = await res.text();

		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toContain("text/html");
		// PROJ-660: wrapped so Cloudflare's Email Address Obfuscation leaves it alone.
		// Rewritten, it becomes a placeholder plus a /cdn-cgi/ script this page's CSP
		// blocks, and the line naming the account being handed out reads as a redaction.
		expect(body).toContain(`<!--email_off-->${email}<!--/email_off-->`);
		expect(body).toContain("Test Connector");
		expect(body).toContain("Read issues");
		expect(body).toContain("Create and change issues");
		// The footer has to wrap the long client_id and resource URLs, but `break-all`
		// does it to ordinary prose too — on a phone the sentence beside them breaks
		// mid-word. `anywhere` only breaks a token that cannot fit on its own.
		expect(body).toContain("overflow-wrap:anywhere");
		expect(body).not.toContain("word-break:break-all");
	});

	it("warns when the client collects its response on the user's own machine", async () => {
		// Claude Code's callback. Any local process can bind that port, so the
		// "application" is not something projektor can vouch for.
		const { clientId } = await seedOAuthClient(["http://127.0.0.1:8976/callback"]);
		const { challenge } = await pkce();

		const res = await SELF.fetch(
			authorizeUrl({
				clientId,
				challenge,
				resource: `${HOST}/mcp/${workspaceId}`,
				redirectUri: "http://127.0.0.1:8976/callback",
			}),
			{ headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }) }
		);

		expect(await res.text()).toContain("your own machine");
	});

	it("matches a loopback callback on a different ephemeral port (RFC 8252 §7.3)", async () => {
		// Claude Code registers one port and calls back on whatever it managed to bind.
		// Without the library's port-ignoring comparison this is where it breaks.
		const { clientId } = await seedOAuthClient(["http://127.0.0.1:1/callback"]);
		const { challenge } = await pkce();

		const res = await SELF.fetch(
			authorizeUrl({
				clientId,
				challenge,
				resource: `${HOST}/mcp/${workspaceId}`,
				redirectUri: "http://127.0.0.1:54321/callback",
			}),
			{ headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }) }
		);

		expect(res.status).toBe(200);
	});

	it("refuses a redirect_uri the client never registered", async () => {
		const { clientId } = await seedOAuthClient();
		const { challenge } = await pkce();

		const res = await SELF.fetch(
			authorizeUrl({
				clientId,
				challenge,
				resource: `${HOST}/mcp/${workspaceId}`,
				redirectUri: "https://attacker.example/steal",
			}),
			{ headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }), redirect: "manual" }
		);

		// Rendered, never redirected — this is the open-redirect case, and the
		// unvalidated URI is exactly where an error bounce must not go.
		expect(res.status).toBe(400);
		expect(res.headers.get("Location")).toBeNull();
	});

	it("declining tells the client instead of leaving it waiting", async () => {
		const { clientId } = await seedOAuthClient();
		const { challenge } = await pkce();
		const consentPage = await SELF.fetch(
			authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspaceId}` }),
			{ headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }) }
		);

		const res = await postConsent(consentTokenFrom(await consentPage.text()), "deny", jwt);

		expect(res.status).toBe(302);
		const location = new URL(res.headers.get("Location") as string);
		expect(location.searchParams.get("error")).toBe("access_denied");
		expect(location.searchParams.get("code")).toBeNull();
	});
});

describe("the consent POST cannot be forged or replayed", () => {
	let workspaceId: string;
	let email: string;

	beforeEach(async () => {
		const workspace = await seedWorkspace();
		workspaceId = workspace.id;
		email = `csrf-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspaceId, user.id, "member");
	});

	it("rejects a POST with no consent token", async () => {
		// The CSRF case: another site can make the browser POST here with its cookies,
		// but it cannot produce this field.
		const res = await postConsent("", "approve", await accessJwt(email));
		expect(res.status).toBe(400);
	});

	it("rejects a tampered consent token", async () => {
		const jwt = await accessJwt(email);
		const { clientId } = await seedOAuthClient();
		const { challenge } = await pkce();
		const consentPage = await SELF.fetch(
			authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspaceId}` }),
			{ headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }) }
		);
		const token = consentTokenFrom(await consentPage.text());
		const [body, sig] = token.split(".");

		// Same signature, different payload. Without the HMAC check this would consent
		// to whatever the altered payload says.
		const forged = `${body.slice(0, -4)}AAAA.${sig}`;
		expect((await postConsent(forged, "approve", jwt)).status).toBe(400);
	});

	it("rejects a consent token issued to a different user", async () => {
		const jwt = await accessJwt(email);
		const { clientId } = await seedOAuthClient();
		const { challenge } = await pkce();
		const consentPage = await SELF.fetch(
			authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspaceId}` }),
			{ headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }) }
		);
		const token = consentTokenFrom(await consentPage.text());

		const victim = `victim-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const victimUser = await seedUser(victim);
		await seedMember(workspaceId, victimUser.id, "member");

		// An intact, correctly-signed token, presented by someone else's session.
		const res = await postConsent(token, "approve", await accessJwt(victim));
		expect(res.status).toBe(400);
	});
});

describe("the issued token is bound to the workspace it was granted for", () => {
	let workspaceId: string;
	let email: string;

	beforeEach(async () => {
		const workspace = await seedWorkspace();
		workspaceId = workspace.id;
		email = `grantee-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspaceId, user.id, "admin");
	});

	it("completes the flow and authorizes an MCP call", async () => {
		const { tokens } = await connect({ email, workspaceId });

		expect(tokens.token_type).toBe("bearer");
		// `<userId>:<grantId>:<secret>` — the shape index.ts's dispatcher keys on.
		expect(tokens.access_token.split(":")).toHaveLength(3);

		const res = await mcpCall(workspaceId, tokens.access_token, "list_projects");
		expect(res.status).toBe(200);
		expect(await res.json<{ error?: unknown }>()).not.toHaveProperty("error");
	});

	it("refuses the same token against another workspace's MCP endpoint", async () => {
		// The whole point of RFC 8707 audience binding. The grant names one workspace;
		// spending it anywhere else must fail, even though the user is a real member of
		// this second workspace too.
		const second = await seedWorkspace();
		const user = await env.DB.prepare("SELECT id FROM users WHERE email = ?")
			.bind(email)
			.first<{ id: string }>();
		await seedMember(second.id, (user as { id: string }).id, "admin");

		const { tokens } = await connect({ email, workspaceId });
		const res = await mcpCall(second.id, tokens.access_token, "list_projects");

		expect(res.status).toBe(401);
	});

	it("grants only the scopes that were asked for", async () => {
		const { tokens } = await connect({ email, workspaceId, scope: "projektor:read" });

		expect((await mcpCall(workspaceId, tokens.access_token, "list_projects")).status).toBe(200);

		const write = await mcpCall(workspaceId, tokens.access_token, "create_project", {
			name: "nope",
			key: "NOPE",
		});
		expect(write.status).toBe(403);
		expect(write.headers.get("WWW-Authenticate")).toContain("insufficient_scope");
	});

	it("rotates the refresh token, keeping exactly one generation alive", async () => {
		const { tokens, clientId, resource } = await connect({ email, workspaceId });
		const refresh = (refresh_token: string) =>
			exchange({ grant_type: "refresh_token", refresh_token, client_id: clientId, resource });

		const first = await refresh(tokens.refresh_token);
		expect(first.status).toBe(200);
		const second = await (await first.json<TokenResponse>()).refresh_token;
		expect(second).not.toBe(tokens.refresh_token);

		// The library keeps the immediately-previous token usable on purpose: a refresh
		// response lost in transit would otherwise leave the client holding a token it
		// already spent and no way back. Asserted rather than assumed, because the
		// window is exactly one generation wide and the next assertion depends on it.
		const graced = await refresh(tokens.refresh_token);
		expect(graced.status).toBe(200);
		const third = await (await graced.json<TokenResponse>()).refresh_token;

		// Two rotations on, the original is out of the window. A refresh token that
		// stayed valid indefinitely would make every one ever issued a live credential.
		await refresh(third);
		const replay = await refresh(tokens.refresh_token);
		expect(replay.status).toBe(400);
		expect((await replay.json<{ error: string }>()).error).toBe("invalid_grant");
	});

	it("revokes a token at the endpoint the discovery document advertises", async () => {
		// The AS metadata names the token endpoint as revocation_endpoint. If that ever
		// drifts to a path nothing serves, the SPA fallback answers 200 and a client
		// reports a token revoked that is still live.
		const { tokens, clientId } = await connect({ email, workspaceId });

		const revoked = await exchange({ token: tokens.access_token, client_id: clientId });
		expect(revoked.status).toBe(200);

		expect((await mcpCall(workspaceId, tokens.access_token, "list_projects")).status).toBe(401);
	});
});

describe("an OAuth grant cannot mint a personal access token (PROJ-903)", () => {
	it("POST /auth/tokens with an OAuth access token is refused and mints nothing", async () => {
		const workspace = await seedWorkspace();
		const email = `pat-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspace.id, user.id, "owner");
		const { tokens } = await connect({ email, workspaceId: workspace.id });

		const res = await SELF.fetch(`${HOST}/auth/tokens`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${tokens.access_token}`,
				"Content-Type": "application/json",
				"CF-Connecting-IP": clientIp,
			},
			body: JSON.stringify({ name: "oauth-escape", scopes: ["*"] }),
		});
		expect(res.status).not.toBe(201);
		expect([401, 403]).toContain(res.status);
		const row = await env.DB.prepare("SELECT id FROM api_tokens WHERE name = ?")
			.bind("oauth-escape")
			.first();
		expect(row).toBeNull();
	});
});

describe("an OAuth grant cannot list or revoke personal access tokens (PROJ-1271)", () => {
	it("is refused on all three routes, even for a deployment admin", async () => {
		const workspace = await seedWorkspace();
		const email = `patl-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspace.id, user.id, "owner");
		const { tokens } = await connect({ email, workspaceId: workspace.id });

		env.ADMIN_EMAILS = email;
		try {
			for (const [method, path] of [
				["GET", "/auth/tokens"],
				["GET", "/auth/admin/tokens"],
				["DELETE", "/auth/admin/tokens/some-id"],
			]) {
				const res = await SELF.fetch(`${HOST}${path}`, {
					method,
					headers: {
						Authorization: `Bearer ${tokens.access_token}`,
						"CF-Connecting-IP": clientIp,
					},
				});
				expect([401, 403], `${method} ${path}`).toContain(res.status);
			}
		} finally {
			env.ADMIN_EMAILS = undefined;
		}
	});
});

describe("another website's requests (PROJ-1309)", () => {
	const elsewhere = { Origin: "https://claude.ai", "Sec-Fetch-Site": "cross-site" };

	it("still accepts a write made with an OAuth grant", async () => {
		const fixture = await seedFixture();
		const { tokens } = await connect({
			email: fixture.user.email,
			workspaceId: fixture.workspace.id,
		});

		const res = await SELF.fetch(`${HOST}/mcp/${fixture.workspace.id}`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${tokens.access_token}`,
				"Content-Type": "application/json",
				"CF-Connecting-IP": clientIp,
				...elsewhere,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
		});

		expect(res.status).toBe(200);
	});

	// The consent form is protected by its own signed token.
	it("leaves the consent approval to the consent token", async () => {
		const fixture = await seedFixture();
		const jwt = await accessJwt(fixture.user.email);
		const { clientId } = await seedOAuthClient();
		const { challenge } = await pkce();
		const resource = `${HOST}/mcp/${fixture.workspace.id}`;
		const page = await SELF.fetch(authorizeUrl({ clientId, resource, challenge }), {
			headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }),
		});

		const approved = await SELF.fetch(`${HOST}/oauth/authorize`, {
			method: "POST",
			headers: browserHeaders({
				"Cf-Access-Jwt-Assertion": jwt,
				"Content-Type": "application/x-www-form-urlencoded",
				// What a browser sends for a form on a page with no referrer.
				Origin: "null",
			}),
			body: new URLSearchParams({
				consent_token: consentTokenFrom(await page.text()),
				decision: "approve",
			}).toString(),
			redirect: "manual",
		});

		expect(approved.status).toBe(302);
	});
});

describe("an OAuth grant cannot mint or revoke a workspace token (PROJ-917)", () => {
	it("POST /api/workspaces/:slug/tokens with an OAuth access token is refused", async () => {
		const workspace = await seedWorkspace();
		const email = `wstok-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspace.id, user.id, "owner");
		const { tokens } = await connect({ email, workspaceId: workspace.id });

		const res = await SELF.fetch(`${HOST}/api/workspaces/${workspace.slug}/tokens`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${tokens.access_token}`,
				"X-Workspace-Slug": workspace.slug,
				"Content-Type": "application/json",
				"CF-Connecting-IP": clientIp,
			},
			body: JSON.stringify({ name: "oauth-ws-escape", scopes: ["*"] }),
		});
		expect(res.status).not.toBe(201);
		expect([401, 403]).toContain(res.status);
		const row = await env.DB.prepare("SELECT id FROM api_tokens WHERE name = ?")
			.bind("oauth-ws-escape")
			.first();
		expect(row).toBeNull();
	});

	it("DELETE /api/workspaces/:slug/tokens/:id with an OAuth access token is refused", async () => {
		const workspace = await seedWorkspace();
		const email = `wsrev-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspace.id, user.id, "owner");
		await seedToken(workspace.id, user.id);
		const target = await env.DB.prepare(
			"SELECT id FROM api_tokens WHERE workspace_id = ? AND user_id = ?"
		)
			.bind(workspace.id, user.id)
			.first<{ id: string }>();
		const { tokens } = await connect({ email, workspaceId: workspace.id });

		const res = await SELF.fetch(`${HOST}/api/workspaces/${workspace.slug}/tokens/${target?.id}`, {
			method: "DELETE",
			headers: {
				Authorization: `Bearer ${tokens.access_token}`,
				"X-Workspace-Slug": workspace.slug,
				"CF-Connecting-IP": clientIp,
			},
		});
		expect([401, 403]).toContain(res.status);
		const still = await env.DB.prepare("SELECT id FROM api_tokens WHERE id = ?")
			.bind(target?.id)
			.first();
		expect(still).not.toBeNull();
	});
});

describe("the token endpoint's failure modes", () => {
	let workspaceId: string;
	let email: string;

	beforeEach(async () => {
		const workspace = await seedWorkspace();
		workspaceId = workspace.id;
		email = `token-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspaceId, user.id, "member");
	});

	it("replaying an authorization code revokes everything the grant produced", async () => {
		// OAuth 2.1's response to a stolen code: a second presentation means either the
		// client or an attacker is replaying, and the safe reading is that the code
		// leaked. Both parties lose the grant rather than one of them keeping it.
		const jwt = await accessJwt(email);
		const { clientId } = await seedOAuthClient();
		const { verifier, challenge } = await pkce();
		const resource = `${HOST}/mcp/${workspaceId}`;

		const consentPage = await SELF.fetch(authorizeUrl({ clientId, resource, challenge }), {
			headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }),
		});
		const approved = await postConsent(consentTokenFrom(await consentPage.text()), "approve", jwt);
		const code = new URL(approved.headers.get("Location") as string).searchParams.get(
			"code"
		) as string;
		const body = {
			grant_type: "authorization_code",
			code,
			redirect_uri: CLIENT_REDIRECT,
			client_id: clientId,
			code_verifier: verifier,
			resource,
		};

		const first = await exchange(body);
		expect(first.status).toBe(200);
		const tokens = await first.json<TokenResponse>();

		const replay = await exchange(body);
		expect(replay.status).toBe(400);
		// RFC 6749 §5.2 wire shape. Claude's refresh path keys off this exact code.
		expect(await replay.json()).toMatchObject({ error: "invalid_grant" });

		// The access token already handed out is gone too — that is what makes this a
		// revocation rather than just a rejected second exchange.
		expect((await mcpCall(workspaceId, tokens.access_token, "list_projects")).status).toBe(401);
	});

	it("rejects an authorization request that omits code_challenge_method", async () => {
		// RFC 7636 says an absent method means `plain`. OAuth 2.1 does not offer plain,
		// and the metadata document advertises S256 only, so this must be refused
		// rather than silently downgraded.
		const jwt = await accessJwt(email);
		const { clientId } = await seedOAuthClient();
		const { challenge } = await pkce();
		const url = new URL(
			authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspaceId}` })
		);
		url.searchParams.delete("code_challenge_method");

		const res = await SELF.fetch(url.toString(), {
			headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }),
			redirect: "manual",
		});

		expect(res.status).toBe(302);
		expect(new URL(res.headers.get("Location") as string).searchParams.get("error")).toBe(
			"invalid_request"
		);
	});

	it("rejects a code exchanged with the wrong PKCE verifier", async () => {
		const jwt = await accessJwt(email);
		const { clientId } = await seedOAuthClient();
		const { challenge } = await pkce();
		const resource = `${HOST}/mcp/${workspaceId}`;

		const consentPage = await SELF.fetch(authorizeUrl({ clientId, resource, challenge }), {
			headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }),
		});
		const approved = await postConsent(consentTokenFrom(await consentPage.text()), "approve", jwt);
		const code = new URL(approved.headers.get("Location") as string).searchParams.get(
			"code"
		) as string;

		// A code intercepted from the redirect is worthless without the verifier that
		// only the client that started the flow holds.
		const res = await exchange({
			grant_type: "authorization_code",
			code,
			redirect_uri: CLIENT_REDIRECT,
			client_id: clientId,
			code_verifier: (await pkce()).verifier,
			resource,
		});

		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({ error: "invalid_grant" });
	});
});

describe("the token endpoint is rate-limited", () => {
	it("429s once the per-IP limit is exceeded", async () => {
		// It never passes through Hono, so rateLimitMiddleware does not cover it — and
		// it is unauthenticated by definition, since public clients have no secret.
		// wrangler.test.toml sets RATE_LIMIT_AUTH_MAX=3 and setup.ts clears the counter
		// before each test, so the 4th request here is the first over the line.
		const ip = "192.0.2.44";
		env.RATE_LIMIT_TEST_NOW_MS = String(Date.now());
		onTestFinished(() => {
			env.RATE_LIMIT_TEST_NOW_MS = undefined;
		});
		const body = { grant_type: "authorization_code", code: "nope", client_id: "nope" };
		for (let i = 0; i < 3; i++) {
			expect((await exchange(body, ip)).status).not.toBe(429);
		}
		expect((await exchange(body, ip)).status).toBe(429);
	});
});

describe("a grant is only as live as the membership behind it (PROJ-658)", () => {
	it("stops working the moment the user is removed from the workspace", async () => {
		// The property that makes a connector token safe to hold for a long time: role
		// and membership are read from D1 on every request, so offboarding someone kills
		// their connectors with no token bookkeeping at all.
		const workspace = await seedWorkspace();
		const email = `offboard-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspace.id, user.id, "member");

		const { tokens } = await connect({ email, workspaceId: workspace.id });
		expect((await mcpCall(workspace.id, tokens.access_token, "list_projects")).status).toBe(200);

		await env.DB.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
			.bind(workspace.id, user.id)
			.run();

		expect((await mcpCall(workspace.id, tokens.access_token, "list_projects")).status).toBe(403);
	});

	it("revoking the refresh token takes the access token with it", async () => {
		// RFC 7009 §2.1: revoking a refresh token invalidates the access tokens issued
		// from the same grant. Without the cascade a user who clicks "disconnect" would
		// still be reachable for up to the access token's remaining lifetime.
		const workspace = await seedWorkspace();
		const email = `cascade-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspace.id, user.id, "member");

		const { tokens, clientId } = await connect({ email, workspaceId: workspace.id });
		expect((await mcpCall(workspace.id, tokens.access_token, "list_projects")).status).toBe(200);

		const revoked = await exchange({ token: tokens.refresh_token, client_id: clientId });
		expect(revoked.status).toBe(200);

		expect((await mcpCall(workspace.id, tokens.access_token, "list_projects")).status).toBe(401);
	});
});

describe("the request limiter keys on the grant, not the token (PROJ-658)", () => {
	// RATE_LIMIT_API_MAX in wrangler.test.toml.
	const API_LIMIT = 5;

	it("survives a token rotation, and does not spill onto the user's other grants", async () => {
		const workspace = await seedWorkspace();
		const email = `limited-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspace.id, user.id, "member");

		env.RATE_LIMIT_TEST_NOW_MS = String(Date.now());
		const { tokens, clientId } = await connect({ email, workspaceId: workspace.id });
		for (let i = 0; i < API_LIMIT; i++) {
			expect((await mcpCall(workspace.id, tokens.access_token, "list_projects")).status).toBe(200);
		}

		const refreshed = await exchange({
			grant_type: "refresh_token",
			refresh_token: tokens.refresh_token,
			client_id: clientId,
		});
		expect(refreshed.status).toBe(200);
		const rotated = await refreshed.json<TokenResponse>();
		expect(rotated.access_token).not.toBe(tokens.access_token);
		expect((await mcpCall(workspace.id, rotated.access_token, "list_projects")).status).toBe(429);
		env.RATE_LIMIT_TEST_NOW_MS = undefined;

		// And the other direction: a second connector for the same person gets its own
		// budget, so one noisy client cannot lock the user out of the rest.
		clientIp = "203.0.113.251"; // the consent screen's own IP budget is 3 per window
		const second = await connect({ email, workspaceId: workspace.id });
		expect((await mcpCall(workspace.id, second.tokens.access_token, "list_projects")).status).toBe(
			200
		);
	});
});

describe("Settings lists and withdraws connectors (PROJ-659)", () => {
	function settings(slug: string, jwt: string, path = "", init: RequestInit = {}) {
		return SELF.fetch(`${HOST}/api/workspaces/${slug}/connectors${path}`, {
			...init,
			headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt, "X-Workspace-Slug": slug }),
		});
	}

	it("shows the grant by the host of its client_id, not a name the client chose", async () => {
		const workspace = await seedWorkspace();
		const email = `settings-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspace.id, user.id, "member");

		const { clientId } = await connect({
			email,
			workspaceId: workspace.id,
			scope: "projektor:read",
		});

		clientIp = "203.0.113.240";
		const res = await settings(workspace.slug, await accessJwt(email));
		expect(res.status).toBe(200);
		const grants =
			await res.json<Array<{ id: string; client: string; clientId: string; scopes: string[] }>>();
		expect(grants).toHaveLength(1);
		expect(grants[0].clientId).toBe(clientId);
		expect(grants[0].scopes).toEqual(["projektor:read"]);
		// This client's id is opaque, so it is shown verbatim. A CIMD client's id is a
		// URL, and only its host is shown — never the client_name, which the client
		// asserts about itself and nothing verifies.
		expect(grants[0].client).toBe(clientId);
		expect(relyingPartyHost("https://claude.ai/.well-known/oauth-client")).toBe("claude.ai");
	});

	// PROJ-660. The library stamps expiresAt when the code is redeemed, so an abandoned
	// consent leaves a grant with none. Listing it would tell the user an application is
	// connected when it holds no credential, and the Disconnect beside it withdraws
	// nothing. This also pins the assumption the filter rests on: a grant that did
	// complete always has an expiry, because refreshTokenTTL is left at its default.
	it("hides a consent the client never came back to redeem", async () => {
		const workspace = await seedWorkspace();
		const email = `abandoned-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspace.id, user.id, "member");

		const jwt = await accessJwt(email);
		const { clientId } = await seedOAuthClient();
		const { challenge } = await pkce();
		const consentPage = await SELF.fetch(
			authorizeUrl({ clientId, resource: `${HOST}/mcp/${workspace.id}`, challenge }),
			{ headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }) }
		);
		const approved = await postConsent(consentTokenFrom(await consentPage.text()), "approve", jwt);
		expect(approved.status).toBe(302);

		clientIp = "203.0.113.244";
		expect(await (await settings(workspace.slug, jwt)).json()).toEqual([]);

		clientIp = "203.0.113.245";
		await connect({ email, workspaceId: workspace.id });
		clientIp = "203.0.113.246";
		const grants = await (await settings(workspace.slug, jwt)).json<Array<{ expiresAt: number }>>();
		expect(grants).toHaveLength(1);
		expect(grants[0].expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
	});

	it("withdrawing a connector kills its token on the next request", async () => {
		const workspace = await seedWorkspace();
		const email = `withdraw-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspace.id, user.id, "member");

		const { tokens } = await connect({ email, workspaceId: workspace.id });
		expect((await mcpCall(workspace.id, tokens.access_token, "list_projects")).status).toBe(200);

		clientIp = "203.0.113.241";
		const jwt = await accessJwt(email);
		const listed = await settings(workspace.slug, jwt);
		const [grant] = await listed.json<Array<{ id: string }>>();

		const revoked = await settings(workspace.slug, jwt, `/${grant.id}`, { method: "DELETE" });
		expect(revoked.status).toBe(200);

		// No cache extends a revoked grant: middleware/auth.ts caches the *user*, but the
		// grant lookup that produces the props is per-request, in the provider.
		expect((await mcpCall(workspace.id, tokens.access_token, "list_projects")).status).toBe(401);
		expect(await (await settings(workspace.slug, jwt)).json()).toEqual([]);
	});

	it("keeps grants for another workspace off this workspace's page, and out of its reach", async () => {
		const email = `two-ws-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		const first = await seedWorkspace();
		const second = await seedWorkspace();
		await seedMember(first.id, user.id, "member");
		await seedMember(second.id, user.id, "member");

		await connect({ email, workspaceId: second.id });

		clientIp = "203.0.113.242";
		const jwt = await accessJwt(email);
		const listed = await settings(second.slug, jwt);
		const [grant] = await listed.json<Array<{ id: string }>>();
		expect(grant).toBeTruthy();

		expect(await (await settings(first.slug, jwt)).json()).toEqual([]);
		// Revoking it from the wrong workspace would disconnect a client this page never
		// showed the user.
		const crossed = await settings(first.slug, jwt, `/${grant.id}`, { method: "DELETE" });
		expect(crossed.status).toBe(404);
	});

	it("refuses the shared PUBLIC_READ_ONLY viewer outright", async () => {
		// Not "returns an empty list": the shared viewer is one identity for every
		// anonymous visitor, so "your connectors" has no meaning for it. It cannot
		// consent today, which makes the list empty anyway — this asserts the endpoint
		// does not rely on that.
		const workspace = await seedWorkspace();
		env.PUBLIC_READ_ONLY = "true";
		try {
			const res = await SELF.fetch(`${HOST}/api/workspaces/${workspace.slug}/connectors`, {
				headers: browserHeaders({ "X-Workspace-Slug": workspace.slug }),
			});
			expect(res.status).toBe(403);
		} finally {
			env.PUBLIC_READ_ONLY = undefined as unknown as string;
		}
	});

	it("does not show one member's connectors to another", async () => {
		const workspace = await seedWorkspace();
		const owner = `grantee-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const other = `bystander-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const granteeUser = await seedUser(owner);
		const otherUser = await seedUser(other);
		await seedMember(workspace.id, granteeUser.id, "member");
		await seedMember(workspace.id, otherUser.id, "admin");

		await connect({ email: owner, workspaceId: workspace.id });

		clientIp = "203.0.113.243";
		// An admin, deliberately: a grant is a personal credential, so seniority in the
		// workspace does not confer visibility into it.
		expect(await (await settings(workspace.slug, await accessJwt(other))).json()).toEqual([]);
	});
});

describe("the scheduled purge", () => {
	it("clears dead OAuth records without touching a live grant", async () => {
		const workspace = await seedWorkspace();
		const email = `purge-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspace.id, user.id, "member");
		const { tokens } = await connect({ email, workspaceId: workspace.id });

		await purgeExpiredOAuthData(env as unknown as Env);

		expect((await mcpCall(workspace.id, tokens.access_token, "list_projects")).status).toBe(200);
	});
});

describe("hardening the consent screen itself", () => {
	let workspaceId: string;
	let email: string;

	beforeEach(async () => {
		const workspace = await seedWorkspace();
		workspaceId = workspace.id;
		email = `hardening-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(workspaceId, user.id, "member");
	});

	async function consentPage(): Promise<Response> {
		const { clientId } = await seedOAuthClient();
		const { challenge } = await pkce();
		return SELF.fetch(
			authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspaceId}` }),
			{
				headers: browserHeaders({ "Cf-Access-Jwt-Assertion": await accessJwt(email) }),
			}
		);
	}

	it("cannot be framed, and its form cannot be retargeted", async () => {
		// Clickjacking is the attack a consent screen exists to be protected from:
		// frame it invisibly under something the user wants to click and "Allow access"
		// gets pressed on their behalf.
		const res = await consentPage();
		const csp = res.headers.get("Content-Security-Policy") ?? "";

		expect(csp).toContain("frame-ancestors 'none'");
		expect(csp).toContain("form-action 'self'");
		expect(res.headers.get("X-Frame-Options")).toBe("DENY");
		expect(res.headers.get("Cache-Control")).toBe("no-store");
	});

	it("lets the approval reach the client's redirect origin, and nowhere else", async () => {
		// form-action is enforced on the redirect the POST lands on, not just the URL
		// the form names. With 'self' alone the browser blocks the submission and
		// reports it against /oauth/authorize — which is same-origin, so the report
		// reads as a false positive while the connector flow is dead in every browser.
		const csp = (await consentPage()).headers.get("Content-Security-Policy") ?? "";

		expect(csp).toContain(`form-action 'self' ${new URL(CLIENT_REDIRECT).origin}`);
		// The origin, not the callback path, and nothing wildcarded.
		expect(csp).not.toContain(CLIENT_REDIRECT);
		expect(csp).not.toContain("*");
	});

	it("does not name a redirect origin on a page with no form to submit", async () => {
		// An error page carries no consent form, so widening its policy would grant
		// reach that nothing on the page needs.
		const res = await SELF.fetch(authorizeUrl({ clientId: "nope", challenge: "x" }), {
			headers: browserHeaders({ "Cf-Access-Jwt-Assertion": await accessJwt(email) }),
		});
		const csp = res.headers.get("Content-Security-Policy") ?? "";

		expect(res.status).not.toBe(200);
		expect(csp).toContain("form-action 'self';");
	});

	it("refuses to process consent at all when JWT_SECRET is unset", async () => {
		// Without this the secret stringifies into the HMAC key as "undefined", which
		// is the same key on every deployment that skipped `wrangler secret put` — and
		// a forgeable consent token is a working CSRF against the one screen that
		// grants standing access.
		const saved = env.JWT_SECRET;
		env.JWT_SECRET = "" as unknown as string;
		try {
			const res = await consentPage();
			expect(res.status).toBe(500);
			expect(await res.text()).toContain("JWT_SECRET");
		} finally {
			env.JWT_SECRET = saved;
		}
	});
});

describe("workspace confinement survives a header that says otherwise", () => {
	it("403s an OAuth token aimed at its own workspace but labelled as another", async () => {
		// The provider's audience check looks at the URL path, and workspaceMiddleware
		// resolves the workspace from X-Workspace-Slug in preference to that path. A
		// token for workspace A on /mcp/A carrying `X-Workspace-Slug: B` therefore
		// passes the audience check and lands in B — unless the grant's workspace is
		// also enforced independently, which is what tokenWorkspaceId is for.
		const first = await seedWorkspace();
		const second = await seedWorkspace();
		const email = `confined-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const user = await seedUser(email);
		await seedMember(first.id, user.id, "admin");
		await seedMember(second.id, user.id, "admin");

		const { tokens } = await connect({ email, workspaceId: first.id });

		const res = await SELF.fetch(`${HOST}/mcp/${first.id}`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${tokens.access_token}`,
				"Content-Type": "application/json",
				"X-Workspace-Slug": second.slug,
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "list_projects", arguments: {} },
			}),
		});

		expect(res.status).toBe(403);
	});
});

describe("existing credentials are untouched by the provider", () => {
	it("a pk_ API token still reaches the MCP endpoint", async () => {
		// The regression this guards: declaring /mcp/ an apiRoute makes the provider
		// answer every request there itself, 401ing anything that is not one of its own
		// tokens. index.ts only routes OAuth-shaped bearers into it for this reason.
		const fixture = await seedFixture();
		const res = await mcpCall(fixture.workspace.id, fixture.token, "list_projects");

		expect(res.status).toBe(200);
	});

	it("an unauthenticated MCP request still gets projektor's own 401 challenge", async () => {
		const fixture = await seedFixture();
		const res = await SELF.fetch(`${HOST}/mcp/${fixture.workspace.id}`, {
			method: "POST",
			headers: browserHeaders({ "Content-Type": "application/json" }),
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
		});

		expect(res.status).toBe(401);
		expect(res.headers.get("WWW-Authenticate")).toContain(
			`${HOST}/.well-known/oauth-protected-resource/mcp/${fixture.workspace.id}`
		);
	});
});

describe("PROJ-1232: removing a member revokes their grants for that workspace", () => {
	it.each([
		["REST", 221],
		["MCP", 231],
	])(
		"%s: keeps them dead after a re-invite, including an unredeemed code, and leaves others",
		async (surface, ip) => {
			const workspace = await seedWorkspace(`oauth-1232-${crypto.randomUUID().slice(0, 8)}`);
			const other = await seedWorkspace(`oauth-1232-${crypto.randomUUID().slice(0, 8)}`);
			const owner = await seedUser(`owner-1232-${crypto.randomUUID().slice(0, 8)}@example.com`);
			const user = await seedUser(`grant-1232-${crypto.randomUUID().slice(0, 8)}@example.com`);
			await seedMember(workspace.id, owner.id, "owner");
			await seedMember(workspace.id, user.id, "member");
			await seedMember(other.id, user.id, "member");

			// RATE_LIMIT_AUTH_MAX is 3, so each authorization flow needs its own IP.
			clientIp = `203.0.113.${ip + 0}`;
			const gone = await connect({ email: user.email, workspaceId: workspace.id });
			clientIp = `203.0.113.${ip + 1}`;
			const kept = await connect({ email: user.email, workspaceId: other.id });

			clientIp = `203.0.113.${ip + 2}`;
			const jwt = await accessJwt(user.email);
			const { clientId } = await seedOAuthClient();
			const { verifier, challenge } = await pkce();
			const resource = `${HOST}/mcp/${workspace.id}`;
			const consent = await SELF.fetch(authorizeUrl({ clientId, resource, challenge }), {
				headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }),
			});
			const approved = await postConsent(consentTokenFrom(await consent.text()), "approve", jwt);
			const code = new URL(approved.headers.get("Location") as string).searchParams.get(
				"code"
			) as string;

			const headers = {
				Authorization: `Bearer ${await seedToken(workspace.id, owner.id)}`,
				"X-Workspace-Slug": workspace.slug,
				"Content-Type": "application/json",
			};
			if (surface === "REST") {
				const removed = await SELF.fetch(
					`${HOST}/api/workspaces/${workspace.slug}/members/${user.id}`,
					{ method: "DELETE", headers }
				);
				expect(removed.status).toBe(200);
			} else {
				const removed = await SELF.fetch(`${HOST}/mcp/${workspace.id}`, {
					method: "POST",
					headers,
					body: JSON.stringify({
						jsonrpc: "2.0",
						id: 1,
						method: "tools/call",
						params: { name: "remove_member", arguments: { userId: user.id } },
					}),
				});
				expect(await removed.json()).not.toHaveProperty("error");
			}
			const invited = await SELF.fetch(`${HOST}/api/workspaces/${workspace.slug}/members`, {
				method: "POST",
				headers,
				body: JSON.stringify({ email: user.email, role: "member" }),
			});
			expect(invited.status).toBe(201);

			clientIp = `203.0.113.${ip + 3}`;
			const call = await mcpCall(workspace.id, gone.tokens.access_token, "list_projects");
			expect(call.status).toBe(401);
			const refreshed = await exchange({
				grant_type: "refresh_token",
				refresh_token: gone.tokens.refresh_token,
				client_id: gone.clientId,
				resource: gone.resource,
			});
			expect(refreshed.status).toBe(400);
			const redeemed = await exchange({
				grant_type: "authorization_code",
				code,
				redirect_uri: CLIENT_REDIRECT,
				client_id: clientId,
				code_verifier: verifier,
				resource,
			});
			expect(redeemed.status).toBe(400);

			expect((await mcpCall(other.id, kept.tokens.access_token, "list_projects")).status).toBe(200);
		}
	);

	it("does not report success when the Worker supplied no OAuth helpers", async () => {
		const workspace = await seedWorkspace(`oauth-1232-${crypto.randomUUID().slice(0, 8)}`);
		const owner = await seedUser(`owner-1232-${crypto.randomUUID().slice(0, 8)}@example.com`);
		const user = await seedUser(`grant-1232-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspace.id, owner.id, "owner");
		await seedMember(workspace.id, user.id, "member");
		const token = await seedToken(workspace.id, owner.id);
		onTestFinished(() => provideOAuthHelpers(oauthApi));
		provideOAuthHelpers(undefined);

		const removed = await SELF.fetch(
			`${HOST}/api/workspaces/${workspace.slug}/members/${user.id}`,
			{
				method: "DELETE",
				headers: { Authorization: `Bearer ${token}`, "X-Workspace-Slug": workspace.slug },
			}
		);

		expect(removed.status).toBe(409);
	});
});

describe("PROJ-1203: OAuth grants appear in the audit log", () => {
	async function member(role = "member") {
		const workspace = await seedWorkspace(`oauth-1203-${crypto.randomUUID().slice(0, 8)}`);
		const user = await seedUser(`grant-1203-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspace.id, user.id, role);
		return { workspace, user };
	}

	async function grantRows(workspaceId: string) {
		const { results } = await env.DB.prepare(
			`SELECT entity_id AS entityId, actor_id AS actorId, author_kind AS authorKind, action, diff
			 FROM activity WHERE workspace_id = ? AND entity_type = 'credential' ORDER BY rowid`
		)
			.bind(workspaceId)
			.all<{
				entityId: string;
				actorId: string;
				authorKind: string;
				action: string;
				diff: string;
			}>();
		return results.map((r) => ({ ...r, diff: JSON.parse(r.diff) }));
	}

	async function grantIds(userId: string) {
		const { keys } = await env.OAUTH_KV.list({ prefix: `grant:${userId}:` });
		return keys.map((k) => k.name.split(":")[2]);
	}

	const diffFor = (user: { id: string; email: string }, clientId: string) => ({
		type: "oauth",
		name: clientId,
		scopes: ["projektor:read"],
		expiresAt: null,
		userId: user.id,
		email: user.email,
	});

	async function connected(role?: string) {
		const fixture = await member(role);
		const connection = await connect({
			email: fixture.user.email,
			workspaceId: fixture.workspace.id,
			scope: "projektor:read",
		});
		const [grantId] = await grantIds(fixture.user.id);
		return { ...fixture, ...connection, grantId };
	}

	it("records consent, without the code or a token", async () => {
		const { workspace, user, clientId, grantId, tokens } = await connected();

		const rows = await grantRows(workspace.id);
		expect(rows).toEqual([
			{
				entityId: grantId,
				actorId: user.id,
				authorKind: "human",
				action: "created",
				diff: diffFor(user, clientId),
			},
		]);
		const stored = JSON.stringify(rows);
		expect(stored).not.toContain(tokens.access_token.split(":")[2]);
		expect(stored).not.toContain(tokens.refresh_token.split(":")[2]);
	});

	it("records nothing when consent is denied", async () => {
		const { workspace, user } = await member();
		const jwt = await accessJwt(user.email);
		const { clientId } = await seedOAuthClient();
		const { challenge } = await pkce();
		const page = await SELF.fetch(
			authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspace.id}` }),
			{ headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }) }
		);
		await postConsent(consentTokenFrom(await page.text()), "deny", jwt);

		expect(await grantRows(workspace.id)).toEqual([]);
	});

	it("records a connector withdrawn in Settings, once", async () => {
		const { workspace, user, grantId } = await connected();
		const withdraw = async (ip: number) => {
			clientIp = `203.0.113.${ip}`;
			return SELF.fetch(`${HOST}/api/workspaces/${workspace.slug}/connectors/${grantId}`, {
				method: "DELETE",
				headers: browserHeaders({
					"Cf-Access-Jwt-Assertion": await accessJwt(user.email),
					"X-Workspace-Slug": workspace.slug,
				}),
			});
		};

		expect((await withdraw(250)).status).toBe(200);
		expect((await withdraw(251)).status).toBe(404);

		const rows = await grantRows(workspace.id);
		expect(rows.map((r) => r.action)).toEqual(["created", "deleted"]);
		expect(rows[1]).toMatchObject({ entityId: grantId, actorId: user.id, authorKind: "human" });
		expect(rows[1].diff).toMatchObject({
			type: "oauth",
			userId: user.id,
			scopes: rows[0].diff.scopes,
		});
		expect(rows[1].diff.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
	});

	it("records grants removed along with a member, with the remover as actor", async () => {
		const { workspace, user, grantId } = await connected();
		const owner = await seedUser(`owner-1203-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspace.id, owner.id, "owner");

		const removed = await SELF.fetch(
			`${HOST}/api/workspaces/${workspace.slug}/members/${user.id}`,
			{
				method: "DELETE",
				headers: {
					Authorization: `Bearer ${await seedToken(workspace.id, owner.id)}`,
					"X-Workspace-Slug": workspace.slug,
				},
			}
		);
		expect(removed.status).toBe(200);

		const rows = await grantRows(workspace.id);
		expect(rows.map((r) => [r.action, r.entityId, r.actorId])).toEqual([
			["created", grantId, user.id],
			["deleted", grantId, owner.id],
		]);
	});

	it("records a client revoking its refresh token, not its access token", async () => {
		const { workspace, user, clientId, grantId, tokens } = await connected();

		await exchange({ token: tokens.access_token, client_id: clientId });
		expect(await grantRows(workspace.id)).toHaveLength(1);
		// The provider ignores `code` on a revocation, so it must not change what is recorded.
		const revoked = await exchange({
			token: tokens.refresh_token,
			client_id: clientId,
			code: "a:b:c",
		});
		expect(revoked.status).toBe(200);
		await exchange({ token: tokens.refresh_token, client_id: clientId });

		const rows = await grantRows(workspace.id);
		expect(rows).toHaveLength(2);
		expect(rows[1]).toMatchObject({
			entityId: grantId,
			actorId: user.id,
			authorKind: "agent",
			action: "deleted",
			diff: { userId: user.id, reason: "client_revoked" },
		});
	});

	it.each(["token", "code"])(
		"passes the provider's response on when a %s names a grant id too long for KV",
		async (param) => {
			const answer = new Response("from the provider", { status: 400 });
			for (const grantId of ["g", "g".repeat(600)]) {
				const request = new Request(`${HOST}/oauth/token`, {
					method: "POST",
					headers: { "Content-Type": "application/x-www-form-urlencoded" },
					body: new URLSearchParams({
						...(param === "code" ? { grant_type: "authorization_code" } : {}),
						[param]: `u:${grantId}:s`,
					}),
				});
				expect(await recordProviderRevocation(request, env, async () => answer)).toBe(answer);
			}
		}
	);

	it("records a grant revoked because its code was replayed", async () => {
		const { workspace, user } = await member();
		const jwt = await accessJwt(user.email);
		const { clientId } = await seedOAuthClient();
		const { verifier, challenge } = await pkce();
		const resource = `${HOST}/mcp/${workspace.id}`;
		const page = await SELF.fetch(authorizeUrl({ clientId, challenge, resource }), {
			headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }),
		});
		const approved = await postConsent(consentTokenFrom(await page.text()), "approve", jwt);
		const body = {
			grant_type: "authorization_code",
			code: new URL(approved.headers.get("Location") as string).searchParams.get("code") as string,
			redirect_uri: CLIENT_REDIRECT,
			client_id: clientId,
			code_verifier: verifier,
			resource,
		};

		expect((await exchange(body)).status).toBe(200);
		// The provider ignores `token` on this grant type, so it must not hide the replay.
		expect((await exchange({ ...body, token: "a:b:c" })).status).toBe(400);

		const rows = await grantRows(workspace.id);
		expect(rows.map((r) => r.action)).toEqual(["created", "deleted"]);
		expect(rows[1].diff.reason).toBe("code_reused");
	});

	it("reads a revocation body the way the provider does", async () => {
		const { workspace, clientId, tokens } = await connected();
		const body = new URLSearchParams({ token: tokens.refresh_token, client_id: clientId });

		expect((await exchange(`?grant_type=x&${body}`)).status).toBe(200);

		const rows = await grantRows(workspace.id);
		expect(rows.map((r) => r.action)).toEqual(["created", "deleted"]);
	});

	it("reads a replayed code the way the provider does", async () => {
		const { workspace, user } = await member();
		const jwt = await accessJwt(user.email);
		const { clientId } = await seedOAuthClient();
		const { verifier, challenge } = await pkce();
		const resource = `${HOST}/mcp/${workspace.id}`;
		const page = await SELF.fetch(authorizeUrl({ clientId, challenge, resource }), {
			headers: browserHeaders({ "Cf-Access-Jwt-Assertion": jwt }),
		});
		const approved = await postConsent(consentTokenFrom(await page.text()), "approve", jwt);
		const body = new URLSearchParams({
			grant_type: "authorization_code",
			code: new URL(approved.headers.get("Location") as string).searchParams.get("code") as string,
			redirect_uri: CLIENT_REDIRECT,
			client_id: clientId,
			code_verifier: verifier,
			resource,
		});

		expect((await exchange(`${body}`)).status).toBe(200);
		expect((await exchange(`?grant_type=x&${body}`)).status).toBe(400);

		const rows = await grantRows(workspace.id);
		expect(rows.map((r) => r.action)).toEqual(["created", "deleted"]);
	});
});

describe("PROJ-1205: a lapsed grant is renewed by reconnecting through Access", () => {
	it("is refused with the challenge, not renewed by refreshing, and works after consent", async () => {
		const workspace = await seedWorkspace(`oauth-lapse-${crypto.randomUUID().slice(0, 8)}`);
		const user = await seedUser(`lapse-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspace.id, user.id, "owner");
		const first = await connect({ email: user.email, workspaceId: workspace.id });
		const call = (token: string) => mcpCall(workspace.id, token, "list_workspaces");
		const storedSignIn = async () =>
			(
				await env.DB.prepare("SELECT last_sign_in_at AS at FROM users WHERE id = ?")
					.bind(user.id)
					.first<{ at: number }>()
			)?.at ?? 0;
		expect((await call(first.tokens.access_token)).status).toBe(200);

		const longAgo = Math.floor(Date.now() / 1000) - 31 * 86400;
		await env.DB.prepare("UPDATE users SET last_sign_in_at = ? WHERE id = ?")
			.bind(longAgo, user.id)
			.run();
		resetSignInChecksForTests();

		const refused = await call(first.tokens.access_token);
		expect(refused.status).toBe(401);
		const challenge = refused.headers.get("WWW-Authenticate");
		expect(challenge).toContain('error_description="Credential lapsed');
		expect(challenge).toContain("resource_metadata=");

		const refreshed = await (
			await exchange({
				grant_type: "refresh_token",
				refresh_token: first.tokens.refresh_token,
				client_id: first.clientId,
				resource: first.resource,
			})
		).json<TokenResponse>();
		expect((await call(refreshed.access_token)).status).toBe(401);
		expect(await storedSignIn()).toBe(longAgo);

		// A second flow needs its own rate-limit bucket.
		clientIp = "203.0.113.250";
		const second = await connect({ email: user.email, workspaceId: workspace.id });
		expect(await storedSignIn()).toBeGreaterThan(longAgo);
		expect((await call(second.tokens.access_token)).status).toBe(200);
	});
});
