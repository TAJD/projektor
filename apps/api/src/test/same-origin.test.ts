// PROJ-1309: another website must not be able to act with a signed-in person's session.
import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accessJwt, installAccessKeys } from "./access-jwt";
import { authHeaders, seedFixture, seedProjectFixture } from "./helpers";

const HOST = "http://localhost";
const OTHER = "https://evil.example";
const LISTED = "https://app.example.net";

let fixture: Awaited<ReturnType<typeof seedFixture>>;

beforeEach(async () => {
	fixture = await seedFixture({ role: "owner" });
	env.DEV_USER_EMAIL = fixture.user.email;
});

afterEach(() => {
	env.DEV_USER_EMAIL = "";
	env.CORS_ALLOWED_ORIGINS = undefined;
	env.WORKSPACE_SUBDOMAIN_ROUTING = undefined;
	env.CF_ACCESS_TEAM_DOMAIN = "";
	env.CF_ACCESS_AUDIENCE = "";
});

const newAddress = () => `invited-${crypto.randomUUID().slice(0, 8)}@example.com`;

/** An invite as a plain HTML form on any page could send it: no preflight. */
function invite(headers: Record<string, string>, email = newAddress()) {
	return SELF.fetch(`${HOST}/api/workspaces/${fixture.workspace.slug}/members`, {
		method: "POST",
		headers: {
			"Content-Type": "text/plain",
			"X-Workspace-Slug": fixture.workspace.slug,
			...headers,
		},
		body: JSON.stringify({ email, role: "admin" }),
	});
}

const invited = async (email: string) =>
	!!(await env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first());

describe("a write made with a browser session", () => {
	it("is refused when the workspace comes from the hostname, so no header is needed", async () => {
		env.WORKSPACE_SUBDOMAIN_ROUTING = "true";
		const email = newAddress();

		const res = await SELF.fetch(`${HOST}/api/workspaces/${fixture.workspace.slug}/members`, {
			method: "POST",
			headers: {
				Host: `${fixture.workspace.slug}.example.com`,
				Origin: OTHER,
				"Sec-Fetch-Site": "cross-site",
				"Content-Type": "text/plain",
			},
			body: JSON.stringify({ email, role: "admin" }),
		});

		expect(res.status).toBe(403);
		expect(await invited(email)).toBe(false);
	});

	it.each([
		["a cross-site page", { "Sec-Fetch-Site": "cross-site", Origin: OTHER }],
		["a sibling subdomain", { "Sec-Fetch-Site": "same-site" }],
		["another origin, from a browser without fetch metadata", { Origin: OTHER }],
		["an opaque origin", { Origin: "null" }],
	])("is refused from %s", async (_, headers: Record<string, string>) => {
		const email = newAddress();

		const res = await invite(headers, email);

		expect(res.status).toBe(403);
		expect(await invited(email)).toBe(false);
	});

	it.each([
		["the app itself", { "Sec-Fetch-Site": "same-origin", Origin: HOST }],
		["the same origin without fetch metadata", { Origin: HOST }],
		["something that isn't a browser", {}],
		["a listed origin", { "Sec-Fetch-Site": "cross-site", Origin: LISTED }],
	])("is allowed from %s", async (_, headers: Record<string, string>) => {
		env.CORS_ALLOWED_ORIGINS = ` ${LISTED} `;

		expect((await invite(headers)).status).toBe(201);
	});

	it.each([
		["DELETE", "/auth/tokens/unknown"],
		["POST", "/auth/tokens"],
		["PATCH", "/auth/me"],
		["POST", "/api/workspaces"],
	])("is refused on %s %s", async (method, path) => {
		const res = await SELF.fetch(`${HOST}${path}`, {
			method,
			headers: { "Sec-Fetch-Site": "cross-site", "Content-Type": "text/plain" },
			body: JSON.stringify({ name: "x", slug: "x" }),
		});

		expect(res.status).toBe(403);
	});

	it("is refused for a Cloudflare Access session too", async () => {
		env.DEV_USER_EMAIL = "";
		await installAccessKeys();
		const session = { "Cf-Access-Jwt-Assertion": await accessJwt(fixture.user.email) };

		expect((await invite({ ...session, "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
		expect((await invite({ ...session, "Sec-Fetch-Site": "same-origin" })).status).toBe(201);
	});

	it("doesn't stop another site's link from reading", async () => {
		const res = await SELF.fetch(`${HOST}/auth/me`, {
			headers: { "Sec-Fetch-Site": "cross-site" },
		});

		expect(res.status).toBe(200);
	});
});

describe.each(["/api/realtime", "/api/workspaces/:slug/realtime"])(
	"opening the realtime connection at %s",
	(path) => {
		const upgrade = (headers: Record<string, string>) =>
			SELF.fetch(`${HOST}${path.replace(":slug", fixture.workspace.slug)}`, {
				headers: {
					Upgrade: "websocket",
					"X-Workspace-Slug": fixture.workspace.slug,
					...headers,
				},
			});

		it.each([
			["another site", { "Sec-Fetch-Site": "cross-site", Origin: OTHER }],
			// Some browsers send only Origin on a WebSocket handshake.
			["another origin", { Origin: OTHER }],
		])("is refused to %s", async (_, headers: Record<string, string>) => {
			expect((await upgrade(headers)).status).toBe(403);
		});

		it("reaches the route from the app itself", async () => {
			// 501: this test instance has no hub.
			expect((await upgrade({ Origin: HOST })).status).toBe(501);
		});
	}
);

describe("a write made with an API token", () => {
	it("is accepted whatever origin it names", async () => {
		env.DEV_USER_EMAIL = "";

		const res = await invite({
			...authHeaders(fixture.token, fixture.workspace.slug),
			Origin: OTHER,
			"Sec-Fetch-Site": "cross-site",
		});

		expect(res.status).toBe(201);
	});
});

describe("public feedback", () => {
	it("is still accepted from another site", async () => {
		env.DEV_USER_EMAIL = "";
		const f = await seedProjectFixture({ role: "owner" });
		const created = await SELF.fetch(`${HOST}/api/projects/${f.projectId}/feedback-sources`, {
			method: "POST",
			headers: authHeaders(f.token, f.slug),
			body: JSON.stringify({ name: "Widget", allowedOrigins: [OTHER] }),
		});
		const { token } = (await created.json()) as { token: string };

		const res = await SELF.fetch(`${HOST}/api/feedback/submit`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Origin: OTHER,
				"Sec-Fetch-Site": "cross-site",
			},
			body: JSON.stringify({ body: "hi" }),
		});

		expect(res.status).toBe(201);
	});
});

describe("the OAuth token endpoint", () => {
	it("answers another origin as it answers anyone", async () => {
		const exchange = async (headers: Record<string, string>) => {
			const res = await SELF.fetch(`${HOST}/oauth/token`, {
				method: "POST",
				headers: {
					"CF-Connecting-IP": `203.0.113.${Math.floor(Math.random() * 250) + 1}`,
					"Content-Type": "application/x-www-form-urlencoded",
					...headers,
				},
				body: "grant_type=authorization_code&code=unknown&client_id=unknown",
			});
			return { status: res.status, body: await res.text() };
		};

		expect(await exchange({ Origin: OTHER, "Sec-Fetch-Site": "cross-site" })).toEqual(
			await exchange({})
		);
	});
});
