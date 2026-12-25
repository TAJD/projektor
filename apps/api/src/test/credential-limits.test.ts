import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import m0099 from "../../../../packages/db/migrations/0099_credential_limits.sql?raw";
import { app } from "../index";
import { resetAuthCachesForTests } from "../middleware/auth";
import { type SocketAttachment, WorkspaceHub } from "../realtime/workspace-hub";
import {
	recordSignIn,
	resetSignInChecksForTests,
	updateCredentialLimits,
} from "../services/credential-limits";
import { createUserToken } from "../services/user-tokens";
import { createToken, listTokens } from "../services/workspaces";
import { accessJwt, installAccessKeys } from "./access-session";
import {
	seedMember,
	seedProject,
	seedToken,
	seedUser,
	seedUserToken,
	seedWorkspace,
} from "./helpers";

const DAY = 86400;
const MINUTE = 60;
const HOST = "https://projektor.example.com";
const now = () => Math.floor(Date.now() / 1000);

const unlimited = { RATE_LIMIT_API_MAX: "1000", RATE_LIMIT_AUTH_MAX: "1000" };
const noAccess = () => ({ ...(env as unknown as Env), ...unlimited });
let accessEnv: Env;

beforeEach(async () => {
	accessEnv = { ...noAccess(), ...(await installAccessKeys()) };
});

async function send(
	path: string,
	init: RequestInit & { headers?: Record<string, string> } = {},
	testEnv: Env = accessEnv
): Promise<Response> {
	const ctx = createExecutionContext();
	const res = await app.fetch(new Request(`${HOST}${path}`, init), testEnv, ctx);
	await waitOnExecutionContext(ctx);
	return res;
}

const bearer = (token: string, slug?: string): Record<string, string> => ({
	Authorization: `Bearer ${token}`,
	...(slug ? { "X-Workspace-Slug": slug } : {}),
});

async function browser(email: string, slug?: string): Promise<Record<string, string>> {
	return {
		"Cf-Access-Jwt-Assertion": await accessJwt(email),
		...(slug ? { "X-Workspace-Slug": slug } : {}),
	};
}

const rest = (token: string, slug: string, testEnv?: Env) =>
	send(`/api/workspaces/${slug}`, { headers: bearer(token, slug) }, testEnv);

const mcp = (token: string, workspaceId: string) =>
	send(`/mcp/${workspaceId}`, {
		method: "POST",
		headers: { ...bearer(token), "Content-Type": "application/json" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
	});

async function person(role = "owner", workspace?: { id: string; slug: string }) {
	const ws = workspace ?? (await seedWorkspace());
	const user = await seedUser(`p-${crypto.randomUUID()}@example.com`);
	await seedMember(ws.id, user.id, role);
	return { ws, user };
}

async function signedInAgo(userId: string, seconds: number | null) {
	await env.DB.prepare("UPDATE users SET last_sign_in_at = ? WHERE id = ?")
		.bind(seconds === null ? null : now() - seconds, userId)
		.run();
}

async function storedSignIn(userId: string) {
	const row = await env.DB.prepare("SELECT last_sign_in_at AS at FROM users WHERE id = ?")
		.bind(userId)
		.first<{ at: number | null }>();
	return row?.at ?? null;
}

async function setLimits(workspaceId: string, lifetime: number, lapse: number) {
	await env.DB.prepare(
		"UPDATE workspaces SET max_token_lifetime_days = ?, credential_lapse_days = ? WHERE id = ?"
	)
		.bind(lifetime, lapse, workspaceId)
		.run();
}

async function tokensOf(userId: string) {
	const { results } = await env.DB.prepare(
		"SELECT id, name, expires_at AS expiresAt FROM api_tokens WHERE user_id = ?"
	)
		.bind(userId)
		.all<{ id: string; name: string; expiresAt: number | null }>();
	return results;
}

const userCtx = (userId: string) => ({ db: env.DB, userId, authKind: "human" as const });

const serviceCtx = (workspaceId: string, userId: string) => ({
	db: env.DB,
	kv: env.KV,
	r2: env.R2,
	workspaceId,
	userId,
	role: "owner" as const,
	authKind: "human" as const,
});

function near(actual: number | null | undefined, expected: number) {
	expect(Math.abs((actual ?? 0) - expected)).toBeLessThanOrEqual(5);
}

describe("PROJ-1204: token lifetime", () => {
	it("gives a token with no expiry asked for the default 90 days", async () => {
		const { ws, user } = await person();
		const workspaceToken = await createToken(serviceCtx(ws.id, user.id), { name: "ws" });
		const personal = await createUserToken(userCtx(user.id), { name: "u", scopes: ["read"] });
		near(workspaceToken.expiresAt, now() + 90 * DAY);
		near(personal.expiresAt, now() + 90 * DAY);
		for (const token of await tokensOf(user.id)) near(token.expiresAt, now() + 90 * DAY);
	});

	it("accepts a workspace token at the limit and refuses one day above it, naming it", async () => {
		const { ws, user } = await person();
		await setLimits(ws.id, 10, 30);
		const ctx = serviceCtx(ws.id, user.id);

		near((await createToken(ctx, { name: "at", expiresInDays: 10 })).expiresAt, now() + 10 * DAY);
		await expect(createToken(ctx, { name: "above", expiresInDays: 11 })).rejects.toMatchObject({
			issues: { fieldErrors: { expiresInDays: [expect.stringContaining("limit of 10 days")] } },
		});
		near((await createToken(ctx, { name: "omitted" })).expiresAt, now() + 10 * DAY);
		expect((await tokensOf(user.id)).map((t) => t.name).sort()).toEqual(["at", "omitted"]);
	});

	it("applies the same limit to a user token's timestamp, without shortening it", async () => {
		const { ws, user } = await person();
		await setLimits(ws.id, 10, 30);
		const make = (name: string, expiresAt: number) =>
			createUserToken(userCtx(user.id), { name, scopes: ["read"], workspaceId: ws.id, expiresAt });

		const inside = now() + 10 * DAY - MINUTE;
		expect((await make("inside", inside)).expiresAt).toBe(inside);
		await expect(make("outside", now() + 10 * DAY + MINUTE)).rejects.toMatchObject({
			issues: { fieldErrors: { expiresAt: [expect.stringContaining("limit of 10 days")] } },
		});
		expect((await tokensOf(user.id)).map((t) => t.name)).toEqual(["inside"]);
	});

	it("gives a token with no workspace the strictest limit of its owner's workspaces", async () => {
		const { ws, user } = await person();
		await setLimits(ws.id, 200, 30);
		const personal = () => createUserToken(userCtx(user.id), { name: "u", scopes: ["read"] });
		near((await personal()).expiresAt, now() + 200 * DAY);

		const strict = await seedWorkspace();
		await setLimits(strict.id, 7, 30);
		await seedMember(strict.id, user.id, "member");
		near((await personal()).expiresAt, now() + 7 * DAY);

		// Joining a stricter workspace later does not shorten the earlier token.
		const lifetimes = (await tokensOf(user.id)).map((t) => t.expiresAt ?? 0).sort((a, b) => a - b);
		near(lifetimes[1], now() + 200 * DAY);
	});

	it("gives someone in no workspace 90 days", async () => {
		const user = await seedUser(`lone-${crypto.randomUUID()}@example.com`);
		const made = await createUserToken(userCtx(user.id), { name: "u", scopes: ["read"] });
		near(made.expiresAt, now() + 90 * DAY);
	});

	it("leaves existing tokens alone when the limit is lowered", async () => {
		const { ws, user } = await person();
		const ctx = serviceCtx(ws.id, user.id);
		const before = await createToken(ctx, { name: "old", expiresInDays: 80 });
		await setLimits(ws.id, 5, 30);
		near((await tokensOf(user.id))[0].expiresAt, before.expiresAt);
	});

	it("says an expired token expired, over REST and MCP with the challenge", async () => {
		const { ws, user } = await person();
		const expired = await seedToken(ws.id, user.id, { expiresAt: now() - 1 });
		const live = await seedToken(ws.id, user.id, { expiresAt: now() + MINUTE });

		expect((await rest(live, ws.slug)).status).toBe(200);
		const overRest = await rest(expired, ws.slug);
		expect(overRest.status).toBe(401);
		expect(await overRest.json()).toEqual({
			error: expect.stringMatching(/^Token expired\..*create a new one/),
		});
		expect(overRest.headers.get("WWW-Authenticate")).toBeNull();

		const overMcp = await mcp(expired, ws.id);
		expect(overMcp.status).toBe(401);
		const challenge = overMcp.headers.get("WWW-Authenticate");
		expect(challenge).toContain('error="invalid_token"');
		expect(challenge).toContain('error_description="Token expired.');
		expect(challenge).toContain("resource_metadata=");
	});

	it("treats a row the previous version wrote without an expiry as expiring after 90 days", async () => {
		const { ws, user } = await person();
		const token = await seedToken(ws.id, user.id);
		const age = (seconds: number) =>
			env.DB.prepare("UPDATE api_tokens SET created_at = ? WHERE user_id = ?")
				.bind(now() - seconds, user.id)
				.run();

		await age(90 * DAY - MINUTE);
		expect((await rest(token, ws.slug)).status).toBe(200);
		await age(90 * DAY + MINUTE);
		expect((await rest(token, ws.slug)).status).toBe(401);
		const [listed] = await listTokens(serviceCtx(ws.id, user.id));
		near(listed.expiresAt, now() - MINUTE);
	});
});

describe("0099: existing rows on upgrade", () => {
	it("dates open-ended and far tokens, keeps shorter ones, and counts everyone as signed in", async () => {
		const { ws, user } = await person();
		await seedToken(ws.id, user.id);
		await seedUserToken(user.id, { expiresAt: now() + 900 * DAY });
		await seedToken(ws.id, user.id, { expiresAt: now() + 3 * DAY });
		await seedToken(ws.id, user.id, { expiresAt: now() - 3 * DAY });
		await env.DB.prepare("UPDATE users SET created_at = 1 WHERE id = ?").bind(user.id).run();

		for (const statement of m0099.replace(/--[^\n]*/g, "").split(";")) {
			if (!statement.trim() || /^\s*ALTER TABLE/i.test(statement)) continue;
			await env.DB.prepare(statement).run();
		}

		const days = (await tokensOf(user.id))
			.map((t) => Math.round(((t.expiresAt ?? 0) - now()) / DAY))
			.sort((a, b) => a - b);
		expect(days).toEqual([-3, 3, 90, 365]);
		near(await storedSignIn(user.id), now());
		const limits = await env.DB.prepare(
			"SELECT max_token_lifetime_days AS a, credential_lapse_days AS b FROM workspaces WHERE id = ?"
		)
			.bind(ws.id)
			.first();
		expect(limits).toEqual({ a: 90, b: 30 });
	});
});

describe("PROJ-1205: credentials lapse", () => {
	it("works just inside the period and is refused just outside it, over REST and MCP", async () => {
		const { ws, user } = await person();
		const token = await seedToken(ws.id, user.id);

		await signedInAgo(user.id, 30 * DAY - MINUTE);
		expect((await rest(token, ws.slug)).status).toBe(200);
		expect((await mcp(token, ws.id)).status).toBe(200);

		await signedInAgo(user.id, 30 * DAY + MINUTE);
		const overRest = await rest(token, ws.slug);
		expect(overRest.status).toBe(401);
		expect(await overRest.json()).toEqual({
			error: expect.stringMatching(/^Credential lapsed.*sign in to the web app/),
		});
		const overMcp = await mcp(token, ws.id);
		expect(overMcp.status).toBe(401);
		expect(overMcp.headers.get("WWW-Authenticate")).toContain(
			'error_description="Credential lapsed'
		);
	});

	it("never refuses the person's own browser session", async () => {
		const { ws, user } = await person();
		await signedInAgo(user.id, 400 * DAY);
		const res = await send(`/api/workspaces/${ws.slug}`, {
			headers: await browser(user.email, ws.slug),
		});
		expect(res.status).toBe(200);
	});

	it("counts from account creation for someone who never signed in", async () => {
		const { ws, user } = await person();
		const token = await seedToken(ws.id, user.id);
		const createdAgo = (seconds: number) =>
			env.DB.prepare("UPDATE users SET created_at = ? WHERE id = ?")
				.bind(now() - seconds, user.id)
				.run();

		await createdAgo(30 * DAY - MINUTE);
		expect((await rest(token, ws.slug)).status).toBe(200);
		await createdAgo(30 * DAY + MINUTE);
		expect((await rest(token, ws.slug)).status).toBe(401);
	});

	it("applies each workspace's own period to one user token", async () => {
		const { ws: strict, user } = await person("member");
		const lax = await seedWorkspace();
		await seedMember(lax.id, user.id, "member");
		await setLimits(strict.id, 90, 7);
		await setLimits(lax.id, 90, 60);
		const token = await seedUserToken(user.id);
		await signedInAgo(user.id, 10 * DAY);

		expect((await rest(token, strict.slug)).status).toBe(401);
		expect((await mcp(token, strict.id)).status).toBe(401);
		expect((await rest(token, lax.slug)).status).toBe(200);
		expect((await mcp(token, lax.id)).status).toBe(200);
	});

	it("holds requests that name no workspace to the 90-day ceiling", async () => {
		const { user } = await person();
		const token = await seedUserToken(user.id, { expiresAt: now() + DAY });
		const me = () => send("/auth/me", { headers: bearer(token) });

		await signedInAgo(user.id, 90 * DAY - MINUTE);
		expect((await me()).status).toBe(200);
		await signedInAgo(user.id, 90 * DAY + MINUTE);
		expect((await me()).status).toBe(401);
		expect((await send("/api/workspaces", { headers: bearer(token) })).status).toBe(401);
		expect((await send("/api/workflow", { headers: bearer(token) })).status).toBe(401);
	});

	it("applies a workspace token's own period where the request names no workspace", async () => {
		const { ws, user } = await person();
		await setLimits(ws.id, 90, 7);
		const token = await seedToken(ws.id, user.id);
		await signedInAgo(user.id, 8 * DAY);
		expect((await send("/auth/me", { headers: bearer(token) })).status).toBe(401);
		expect((await send("/api/projects", { headers: bearer(token) })).status).toBe(401);
	});

	it("lists no project of a workspace the token has lapsed in", async () => {
		const { ws: strict, user } = await person();
		const lax = await seedWorkspace();
		await seedMember(lax.id, user.id, "owner");
		await setLimits(strict.id, 90, 7);
		await seedProject(strict.id, "STR");
		await seedProject(lax.id, "LAX");
		const token = await seedUserToken(user.id);
		await signedInAgo(user.id, 8 * DAY);

		const res = await send("/api/projects", { headers: bearer(token) });
		expect(((await res.json()) as { key: string }[]).map((p) => p.key)).toEqual(["LAX"]);
	});

	it("injects no page content for a token lapsed in that workspace", async () => {
		const { ws, user } = await person();
		await setLimits(ws.id, 90, 7);
		await env.DB.prepare(
			`INSERT INTO wiki_pages (id, workspace_id, slug, title, content, created_by_id, updated_by_id, created_at, updated_at)
			 VALUES (?, ?, 'ssr', 'SSR', 'lapsed secret', ?, ?, ?, ?)`
		)
			.bind(crypto.randomUUID(), ws.id, user.id, user.id, now(), now())
			.run();
		const token = await seedUserToken(user.id);
		const shell = "<!doctype html><html><head><title>Wiki</title></head><body></body></html>";
		const page = async () =>
			(
				await send(
					"/wiki/ssr",
					{ headers: bearer(token, ws.slug) },
					{
						...accessEnv,
						ASSETS: { fetch: async () => new Response(shell) } as unknown as Fetcher,
					}
				)
			).text();

		await signedInAgo(user.id, 6 * DAY);
		expect(await page()).toContain("lapsed secret");
		await signedInAgo(user.id, 8 * DAY);
		expect(await page()).toBe(shell);
	});

	it("is not extended by making a new token", async () => {
		const { ws, user } = await person();
		await signedInAgo(user.id, 31 * DAY);
		const made = await createToken(serviceCtx(ws.id, user.id), { name: "fresh" });
		expect((await rest(made.token, ws.slug)).status).toBe(401);
	});

	it("does not apply where Access is not configured", async () => {
		const { ws, user } = await person();
		const token = await seedToken(ws.id, user.id);
		await signedInAgo(user.id, 400 * DAY);
		expect((await rest(token, ws.slug, noAccess())).status).toBe(200);
		const [listed] = await listTokens(serviceCtx(ws.id, user.id), false);
		expect(listed.lapsesAt).toBeNull();
	});

	it("shows when each token lapses, apart from when it expires", async () => {
		const { ws, user } = await person();
		await setLimits(ws.id, 90, 14);
		await seedToken(ws.id, user.id);
		await signedInAgo(user.id, DAY);

		const res = await send(`/api/workspaces/${ws.slug}/tokens`, {
			headers: await browser(user.email, ws.slug),
		});
		const [listed] = (await res.json()) as { lapsesAt: number; expiresAt: number }[];
		// This request was itself a sign-in, so the list may hold either time.
		expect(listed.lapsesAt).toBeGreaterThanOrEqual(now() + 13 * DAY - 5);
		expect(listed.lapsesAt).toBeLessThanOrEqual(now() + 14 * DAY);
		near(listed.expiresAt, now() + 90 * DAY);
	});
});

describe("PROJ-1205: recording the sign-in", () => {
	const visit = async (email: string, slug: string) =>
		send(`/api/workspaces/${slug}`, { headers: await browser(email, slug) });

	it("writes on a browser request, at most once an hour", async () => {
		const { ws, user } = await person();
		await visit(user.email, ws.slug);
		near(await storedSignIn(user.id), now());

		await signedInAgo(user.id, 59 * MINUTE);
		resetSignInChecksForTests();
		const recent = await storedSignIn(user.id);
		await visit(user.email, ws.slug);
		expect(await storedSignIn(user.id)).toBe(recent);

		await signedInAgo(user.id, 61 * MINUTE);
		resetSignInChecksForTests();
		await visit(user.email, ws.slug);
		near(await storedSignIn(user.id), now());
	});

	it("still writes for a person the user caches already hold", async () => {
		const { ws, user } = await person();
		await visit(user.email, ws.slug);
		await signedInAgo(user.id, 2 * 3600);
		resetSignInChecksForTests();
		await visit(user.email, ws.slug);
		near(await storedSignIn(user.id), now());
	});

	it("renews a lapsed token, even one that was just refused", async () => {
		const { ws, user } = await person();
		const token = await seedToken(ws.id, user.id);
		await signedInAgo(user.id, 31 * DAY);
		expect((await rest(token, ws.slug)).status).toBe(401);
		await visit(user.email, ws.slug);
		expect((await rest(token, ws.slug)).status).toBe(200);
	});

	it("counts the development bypass as a sign-in", async () => {
		const { ws, user } = await person();
		resetAuthCachesForTests();
		await send(
			`/api/workspaces/${ws.slug}`,
			{ headers: { "X-Workspace-Slug": ws.slug } },
			{ ...noAccess(), ENVIRONMENT: "development", DEV_USER_EMAIL: user.email }
		);
		near(await storedSignIn(user.id), now());
	});

	it("never writes for a token, over REST or MCP", async () => {
		const { ws, user } = await person();
		const token = await seedToken(ws.id, user.id);
		expect((await rest(token, ws.slug)).status).toBe(200);
		expect((await mcp(token, ws.id)).status).toBe(200);
		expect(await storedSignIn(user.id)).toBeNull();
	});

	it("never writes for the anonymous viewer", async () => {
		const ws = await seedWorkspace(`pub-${crypto.randomUUID().slice(0, 8)}`);
		const res = await send(
			`/api/workspaces/${ws.slug}`,
			{ headers: { "X-Workspace-Slug": ws.slug } },
			{ ...noAccess(), PUBLIC_READ_ONLY: "true", DEFAULT_WORKSPACE_SLUG: ws.slug }
		);
		expect(res.status).toBe(200);
		const viewer = await env.DB.prepare(
			"SELECT u.last_sign_in_at AS at FROM users u JOIN workspace_members m ON m.user_id = u.id WHERE m.workspace_id = ?"
		)
			.bind(ws.id)
			.first<{ at: number | null }>();
		expect(viewer).toEqual({ at: null });
	});

	it("does not fail the request when the write fails, and tries again next time", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const run = vi.fn().mockRejectedValue(new Error("D1 is down"));
		const db = { prepare: () => ({ bind: () => ({ run }) }) } as unknown as D1Database;
		resetSignInChecksForTests();

		await expect(recordSignIn(db, "u1")).resolves.toBeUndefined();
		await recordSignIn(db, "u1");

		expect(run).toHaveBeenCalledTimes(2);
		error.mockRestore();
	});
});

describe("PROJ-1204/1205: the two workspace settings", () => {
	async function call(email: string, slug: string, body?: unknown) {
		return send(`/api/workspaces/${slug}/credential-limits`, {
			method: body === undefined ? "GET" : "PATCH",
			headers: { ...(await browser(email, slug)), "Content-Type": "application/json" },
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
	}

	const auditDiffs = async (workspaceId: string) => {
		const { results } = await env.DB.prepare(
			"SELECT actor_id, diff FROM activity WHERE workspace_id = ? AND entity_type = 'workspace' ORDER BY rowid"
		)
			.bind(workspaceId)
			.all<{ actor_id: string; diff: string }>();
		return results.map((r) => ({ actor: r.actor_id, diff: JSON.parse(r.diff) }));
	};

	it("lets an owner change them and records each change in the audit log", async () => {
		const { ws, user } = await person("owner");
		const res = await call(user.email, ws.slug, {
			maxTokenLifetimeDays: 365,
			credentialLapseDays: 90,
		});
		expect(await res.json()).toEqual({ maxTokenLifetimeDays: 365, credentialLapseDays: 90 });
		await call(user.email, ws.slug, { maxTokenLifetimeDays: 365, credentialLapseDays: 1 });

		const rows = await auditDiffs(ws.id);
		expect(rows).toHaveLength(3);
		expect(rows.map((r) => r.diff)).toEqual(
			expect.arrayContaining([
				{ maxTokenLifetimeDays: { from: 90, to: 365 } },
				{ credentialLapseDays: { from: 30, to: 90 } },
				{ credentialLapseDays: { from: 90, to: 1 } },
			])
		);
		expect(rows.every((r) => r.actor === user.id)).toBe(true);
		const log = await send(`/api/workspaces/${ws.slug}/audit-log`, {
			headers: await browser(user.email, ws.slug),
		});
		expect(((await log.json()) as { items: unknown[] }).items).toHaveLength(3);
	});

	it("lets an admin read them but not change them, and shows members neither", async () => {
		const { ws, user: admin } = await person("admin");
		const { user: member } = await person("member", ws);

		expect(await (await call(admin.email, ws.slug)).json()).toEqual({
			maxTokenLifetimeDays: 90,
			credentialLapseDays: 30,
			lapseEnforced: true,
			canEdit: false,
		});
		expect((await call(admin.email, ws.slug, { credentialLapseDays: 90 })).status).toBe(403);
		expect((await call(member.email, ws.slug)).status).toBe(403);
		expect((await call(member.email, ws.slug, { credentialLapseDays: 90 })).status).toBe(403);
		expect(await auditDiffs(ws.id)).toEqual([]);
	});

	it("refuses an owner's API token, which could otherwise extend itself", async () => {
		const { ws, user } = await person("owner");
		const token = await seedToken(ws.id, user.id);
		const res = await send(`/api/workspaces/${ws.slug}/credential-limits`, {
			method: "PATCH",
			headers: { ...bearer(token, ws.slug), "Content-Type": "application/json" },
			body: JSON.stringify({ credentialLapseDays: 90 }),
		});
		expect(res.status).toBe(403);
		expect(await auditDiffs(ws.id)).toEqual([]);
	});

	it("refuses values outside the allowed range, and never", async () => {
		const { ws, user } = await person("owner");
		for (const body of [
			{},
			{ maxTokenLifetimeDays: 0 },
			{ maxTokenLifetimeDays: 366 },
			{ maxTokenLifetimeDays: null },
			{ credentialLapseDays: 0 },
			{ credentialLapseDays: 91 },
			{ credentialLapseDays: null },
		]) {
			expect((await call(user.email, ws.slug, body)).status, JSON.stringify(body)).toBe(400);
		}
		expect(await auditDiffs(ws.id)).toEqual([]);
	});
});

describe("PROJ-1205: open live connections", () => {
	function socket(attachment: SocketAttachment) {
		let stored = structuredClone(attachment);
		const ws = {
			closedWith: undefined as number | undefined,
			serializeAttachment: (next: SocketAttachment) => {
				stored = structuredClone(next);
			},
			deserializeAttachment: () => structuredClone(stored),
			send: () => {},
			close: (code: number) => {
				ws.closedWith = code;
			},
		};
		return ws;
	}

	const hub = (sockets: unknown[], testEnv: Env) =>
		new WorkspaceHub({ getWebSockets: () => sockets } as unknown as DurableObjectState, testEnv);

	async function open(lapsedFor: number) {
		const { ws, user } = await person("owner");
		await seedToken(ws.id, user.id);
		const [{ id }] = await tokensOf(user.id);
		await signedInAgo(user.id, lapsedFor);
		const live = socket({
			userId: user.id,
			workspaceId: ws.id,
			role: "owner",
			visibleProjectIds: [],
			subscribedAt: now(),
			snapshotAt: 0,
			credential: { tokenId: id, expiresAt: now() + DAY },
		});
		return { ws, live };
	}

	const event = (workspaceId: string) => ({
		type: "issue.updated" as const,
		workspaceId,
		data: {},
		timestamp: now(),
	});

	it("closes a lapsed token's socket at the next refresh and keeps one inside the period", async () => {
		for (const [ago, code] of [
			[30 * DAY - MINUTE, undefined],
			[30 * DAY + MINUTE, 1008],
		] as const) {
			const { ws, live } = await open(ago);
			await hub([live], accessEnv).broadcast(event(ws.id));
			expect(live.closedWith).toBe(code);
		}
	});

	it("closes them at once when an owner shortens the period", async () => {
		const { ws, live } = await open(8 * DAY);
		const namespace = {
			idFromName: (name: string) => name,
			get: () => ({
				fetch: (url: string, init?: RequestInit) =>
					hub([live], accessEnv).fetch(new Request(url, init)),
			}),
		} as unknown as DurableObjectNamespace;

		await updateCredentialLimits(
			{ ...serviceCtx(ws.id, live.deserializeAttachment().userId), workspaceHub: namespace },
			{ credentialLapseDays: 7 }
		);

		expect(live.closedWith).toBe(1008);
	});

	it("refuses to open one for a lapsed token", async () => {
		const { ws, live } = await open(31 * DAY);
		const { userId, credential } = live.deserializeAttachment();
		const res = await hub([], accessEnv).fetch(
			new Request("http://do/api/realtime", {
				headers: {
					Upgrade: "websocket",
					"X-Internal-User-Id": userId,
					"X-Internal-Workspace-Id": ws.id,
					"X-Internal-Token-Id": credential?.tokenId ?? "",
				},
			})
		);
		expect(res.status).toBe(403);
	});

	it("keeps it where Access is not configured", async () => {
		const { ws, live } = await open(400 * DAY);
		await hub([live], noAccess()).broadcast(event(ws.id));
		expect(live.closedWith).toBeUndefined();
	});
});
