// PROJ-1208: Cloudflare Access does not cover /api or /mcp, so authMiddleware is their only gate.

import { createExecutionContext, env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { app } from "../index";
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
const routes = new Map(
	app.routes
		.filter((r) => r.method !== "ALL" || r.handler.length < 2)
		.map((r) => [`${r.method} ${r.path}`, r])
);

function fill(path: string, value: string): string {
	return path.replace(/:\w+(\{[^}]*\})?\??|\*/g, value);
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
		const open = [...routes]
			.filter(([, r]) => !authRunsBefore(chain(r.method, fill(r.path, "x")), r.handler))
			.map(([key]) => key);
		expect(open.sort()).toEqual(Object.keys(PUBLIC_ROUTES).sort());
	});

	it.each(["%0A", "%0D%0A"])("keeps auth on paths carrying an encoded %s", (br) => {
		let reached = 0;
		const bypassed = [...routes]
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
		const res = await SELF.fetch(`http://localhost${path}`, { method });
		expect(res.status).toBe(401);
	});
});

describe("MCP without credentials", () => {
	it("has a single entry point for every tool", () => {
		expect([...routes.keys()].filter((k) => k.includes(" /mcp"))).toEqual([
			"POST /mcp/:workspaceId",
		]);
	});

	it("refuses tools/call for every tool", async () => {
		// No rate limiter binding, so one request per tool reaches auth instead of a 429.
		const unlimited = { ...env, RATE_LIMITER: undefined };
		const accepted: string[] = [];
		for (const { name } of coreMCPTools) {
			const res = await app.request(
				"/mcp/x",
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name } }),
				},
				unlimited,
				createExecutionContext()
			);
			if (res.status !== 401) accepted.push(name);
		}
		expect(accepted).toEqual([]);
	});
});
