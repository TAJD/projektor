// PROJ-1208: Cloudflare Access does not cover /api or /mcp, so authMiddleware is their only gate.

import { createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker, { app } from "../index";
import { authMiddleware } from "../middleware/auth";
import { coreMCPTools } from "../routes/mcp";

const PUBLIC_ROUTES: Record<string, string> = {
	"OPTIONS /api/feedback/submit": "CORS preflight for third-party feedback widgets",
	"POST /api/feedback/submit": "anonymous ingestion; verifies the feedback source's own token",
	"GET /health": "uptime probe",
	"GET /api/health": "uptime probe for the served frontend",
	"GET /api/config/brand": "brand shown before login",
	"GET /.well-known/oauth-protected-resource/mcp/:workspaceId": "OAuth discovery (RFC 9728)",
	"GET /.well-known/oauth-authorization-server": "OAuth discovery (RFC 8414)",
	"ALL /.well-known/oauth-protected-resource": "JSON 404 for a discovery path we do not serve",
	"ALL /.well-known/oauth-protected-resource/*": "JSON 404 for a discovery path we do not serve",
	"ALL /.well-known/oauth-authorization-server": "JSON 404 for a discovery path we do not serve",
	"ALL /.well-known/oauth-authorization-server/*": "JSON 404 for a discovery path we do not serve",
	"ALL /.well-known/openid-configuration": "JSON 404 for a discovery path we do not serve",
	"ALL /.well-known/openid-configuration/*": "JSON 404 for a discovery path we do not serve",
	"GET /bootstrap": "development only, gated by BOOTSTRAP_SECRET",
	"GET /api/share/:token": "public share link; the token is the credential",
	"GET /api/share/:token/logo": "workspace logo on a public share page",
	"GET /auth/login": "entry point that starts the login",
	"GET /wiki": "static shell; page metadata only for an authenticated caller",
	"GET /*": "static asset and SPA fallback",
};

// Middleware takes (c, next); a terminal handler takes (c) alone.
// Every registration is kept: a later one for the same key must not hide an earlier one.
const routes = app.routes
	.filter((r) => r.handler !== authMiddleware && (r.method !== "ALL" || r.handler.length < 2))
	.map((r) => [`${r.method} ${r.path}`, r] as const);

function fill(path: string, value: string): string {
	return path.replace(/:\w+(\{[^}]*\})?\??|\*/g, value);
}

// No rate limiter binding, so a request per route or tool reaches auth instead of a 429.
const unlimited = { ...env, RATE_LIMITER: undefined };

function anonymous(path: string, init: RequestInit) {
	return app.request(path, init, unlimited, createExecutionContext());
}

function chain(method: string, path: string): unknown[] {
	const [matched] = app.router.match(method === "ALL" ? "GET" : method, path);
	return matched.map((m) => (m[0] as unknown as [unknown])[0]);
}

function authRunsBefore(handlers: unknown[], handler: unknown): boolean {
	const auth = handlers.indexOf(authMiddleware);
	return auth >= 0 && auth < handlers.indexOf(handler);
}

describe("every route requires authentication unless listed as public", () => {
	it("has no unauthenticated route outside PUBLIC_ROUTES, and no stale entry in it", () => {
		const open = routes
			.filter(([, r]) => !authRunsBefore(chain(r.method, fill(r.path, "x")), r.handler))
			.map(([key]) => key);
		expect([...new Set(open)].sort()).toEqual(Object.keys(PUBLIC_ROUTES).sort());
	});

	// Catches what the static check cannot see: middleware that answers, or ends the chain.
	it("answers 401 to an anonymous request for every registration not listed as public", async () => {
		const target = (r: (typeof app.routes)[number]) =>
			`${r.method === "ALL" ? "GET" : r.method} ${r.path}`;
		const open = new Set(
			app.routes.filter((r) => `${r.method} ${r.path}` in PUBLIC_ROUTES).map(target)
		);
		const answered: string[] = [];
		for (const key of new Set(app.routes.map(target))) {
			if (open.has(key)) continue;
			const [method, path] = key.split(" ");
			const res = await anonymous(fill(path, "x"), { method });
			if (res.status !== 401) answered.push(`${res.status} ${key}`);
		}
		// Middleware-only prefixes with no handler behind them.
		expect(answered.sort()).toEqual([
			"404 GET /.well-known/*",
			"404 GET /api/*",
			"404 GET /api/feedback/*",
		]);
	});

	it.each(["%0A", "%0D%0A"])("keeps auth on paths carrying an encoded %s", (br) => {
		let reached = 0;
		const bypassed = routes
			.filter(([key, r]) => !(key in PUBLIC_ROUTES) && fill(r.path, "") !== r.path)
			.filter(([, r]) => {
				const url = `http://localhost${fill(r.path, `x${br}x`)}`;
				const handlers = chain(r.method, app.getPath(new Request(url)));
				if (!handlers.includes(r.handler)) return false;
				reached++;
				return !authRunsBefore(handlers, r.handler);
			})
			.map(([key]) => key);
		expect(bypassed).toEqual([]);
		expect(reached).toBeGreaterThan(0);
	});

	it.each([
		["GET", "/api/workspaces"],
		["GET", "/api/issues"],
		["GET", "/api/issues/x%0Ax"],
		["GET", "/api/wiki/x%0D%0Ax"],
		["POST", "/api/agents"],
		["POST", "/mcp/x%0Ax"],
	])("answers %s %s without credentials with 401", async (method, path) => {
		const request = new Request(`http://localhost${path}`, { method });
		const res = await worker.fetch(request, unlimited, createExecutionContext());
		expect(res.status).toBe(401);
	});
});

describe("MCP without credentials", () => {
	it("has a single entry point for every tool", () => {
		const mcp = routes.map(([key]) => key).filter((k) => k.includes(" /mcp"));
		expect([...new Set(mcp)]).toEqual(["POST /mcp/:workspaceId"]);
	});

	it("refuses tools/call for every tool", async () => {
		const accepted: string[] = [];
		for (const { name } of coreMCPTools) {
			const res = await anonymous("/mcp/x", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name } }),
			});
			if (res.status !== 401) accepted.push(name);
		}
		expect(accepted).toEqual([]);
	});
});
