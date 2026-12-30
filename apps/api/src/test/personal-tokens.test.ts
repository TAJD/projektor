// PROJ-1271: people see and revoke their personal tokens; deployment admins anyone's.
import { env, SELF } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../index";
import { revokeAnyUserToken } from "../services/user-tokens";
import {
	authHeaders,
	hashToken,
	seedMember,
	seedToken,
	seedUser,
	seedUserToken,
	seedWorkspace,
} from "./helpers";

const HOST = "http://localhost";

const unique = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}`;
const email = (name: string) => `${unique(name)}@example.com`;

afterEach(() => {
	env.DEV_USER_EMAIL = "";
	env.ADMIN_EMAILS = undefined;
});

interface Listed {
	id: string;
	name: string;
	scopes: string[];
	createdAt: number;
	lastUsedAt: number | null;
	expiresAt: number;
	ownerName?: string;
	ownerEmail?: string;
}

/** A request from a signed-in browser. */
async function browser(as: { email: string }, path: string, method = "GET") {
	env.DEV_USER_EMAIL = as.email;
	try {
		return await SELF.fetch(`${HOST}${path}`, { method });
	} finally {
		env.DEV_USER_EMAIL = "";
	}
}

async function tokensOf(userId: string) {
	const { results } = await env.DB.prepare(
		"SELECT id, token_hash AS hash FROM api_tokens WHERE user_id = ? AND workspace_id IS NULL"
	)
		.bind(userId)
		.all<{ id: string; hash: string }>();
	return results;
}

async function holder(name: string, ...workspaceIds: string[]) {
	const user = await seedUser(email(name));
	for (const id of workspaceIds) await seedMember(id, user.id, "viewer");
	const token = await seedUserToken(user.id, { scopes: ["read"] });
	const [{ id }] = await tokensOf(user.id);
	return { ...user, token, tokenId: id };
}

async function deploymentAdmin() {
	const user = await seedUser(email("admin"));
	env.ADMIN_EMAILS = user.email;
	return user;
}

async function allListed(admin: { email: string }) {
	const items: Listed[] = [];
	let cursor: string | null = null;
	do {
		const res = await browser(
			admin,
			`/auth/admin/tokens?limit=100${cursor ? `&cursor=${cursor}` : ""}`
		);
		expect(res.status).toBe(200);
		const page: { items: Listed[]; nextCursor: string | null } = await res.json();
		items.push(...page.items);
		cursor = page.nextCursor;
	} while (cursor);
	return items;
}

const auditRows = async (tokenId: string) => {
	const { results } = await env.DB.prepare(
		`SELECT workspace_id AS workspaceId, actor_id AS actorId, action, diff
		 FROM activity WHERE entity_type = 'credential' AND entity_id = ?`
	)
		.bind(tokenId)
		.all<{ workspaceId: string; actorId: string; action: string; diff: string }>();
	return results.map((r) => ({ ...r, diff: JSON.parse(r.diff) }));
};

const credentialRows = async () =>
	(
		await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM activity WHERE entity_type = 'credential'"
		).first<{
			n: number;
		}>()
	)?.n;

function hubRecorder() {
	const revalidated: string[] = [];
	const namespace = {
		idFromName: (workspaceId: string) => workspaceId,
		get: (workspaceId: string) => ({
			fetch: async (url: string) => {
				if (url.endsWith("/revalidate")) revalidated.push(workspaceId);
				return new Response();
			},
		}),
	} as unknown as DurableObjectNamespace;
	return { revalidated, namespace };
}

let workspace: { id: string; slug: string };
let second: { id: string; slug: string };

beforeEach(async () => {
	workspace = await seedWorkspace(unique("one"));
	second = await seedWorkspace(unique("two"));
});

describe("listing my own personal tokens", () => {
	it("shows only mine, only the ones tied to no workspace, and no secret", async () => {
		const me = await holder("me", workspace.id);
		const other = await holder("other", workspace.id);
		await seedToken(workspace.id, me.id);

		const res = await browser(me, "/auth/tokens");

		expect(res.status).toBe(200);
		const body = await res.text();
		const items = JSON.parse(body) as Listed[];
		expect(items).toEqual([
			{
				id: me.tokenId,
				name: "test-user-token",
				scopes: ["read"],
				createdAt: expect.any(Number),
				lastUsedAt: null,
				expiresAt: items[0].createdAt + 90 * 86400,
			},
		]);
		expect(items.map((t) => t.id)).not.toContain(other.tokenId);
		expect(body).not.toContain(me.token);
		expect(body).not.toContain(await hashToken(me.token));
	});
});

describe("a token row with scopes in an older or broken form", () => {
	it.each([
		["[read,write]", ["read", "write"]],
		["not-json", []],
	])("is listed in both lists when stored as %s", async (stored, scopes) => {
		const admin = await deploymentAdmin();
		const owner = await holder("legacy");
		await env.DB.prepare("UPDATE api_tokens SET scopes = ? WHERE id = ?")
			.bind(stored, owner.tokenId)
			.run();

		const mine = await browser(owner, "/auth/tokens");
		const all = await allListed(admin);

		expect(mine.status).toBe(200);
		expect(await mine.json()).toEqual([expect.objectContaining({ id: owner.tokenId, scopes })]);
		expect(all.find((t) => t.id === owner.tokenId)?.scopes).toEqual(scopes);
	});
});

describe("a deployment admin listing everyone's personal tokens", () => {
	it("shows each owner, including one in no workspace, and no secret", async () => {
		const admin = await deploymentAdmin();
		const member = await holder("member", workspace.id);
		const loner = await holder("loner");
		await seedToken(workspace.id, member.id);
		const [bound] = (
			await env.DB.prepare("SELECT id FROM api_tokens WHERE workspace_id = ?")
				.bind(workspace.id)
				.all<{ id: string }>()
		).results;

		const items = await allListed(admin);

		for (const owner of [member, loner]) {
			expect(items.find((t) => t.id === owner.tokenId)).toEqual({
				id: owner.tokenId,
				name: "test-user-token",
				scopes: ["read"],
				createdAt: expect.any(Number),
				lastUsedAt: null,
				expiresAt: expect.any(Number),
				ownerName: "Test User",
				ownerEmail: owner.email,
			});
		}
		expect(items.map((t) => t.id)).not.toContain(bound.id);
		const body = JSON.stringify(items);
		for (const owner of [member, loner]) {
			expect(body).not.toContain(owner.token);
			expect(body).not.toContain(await hashToken(owner.token));
		}
	});

	it("pages through them without gaps or repeats", async () => {
		const admin = await deploymentAdmin();
		for (let i = 0; i < 3; i++) await holder(`paged-${i}`);
		const all = await allListed(admin);

		const seen: string[] = [];
		let cursor = "";
		for (;;) {
			const res = await browser(admin, `/auth/admin/tokens?limit=2${cursor}`);
			const page = await res.json<{ items: Listed[]; nextCursor: string | null }>();
			expect(page.items.length).toBeLessThanOrEqual(2);
			seen.push(...page.items.map((t) => t.id));
			if (!page.nextCursor) break;
			cursor = `&cursor=${page.nextCursor}`;
		}

		expect(seen).toEqual(all.map((t) => t.id));
		expect(new Set(seen).size).toBe(seen.length);
	});

	it("refuses a cursor it didn't issue and a page over the cap", async () => {
		const admin = await deploymentAdmin();
		for (const query of ["cursor=nope", "limit=101"]) {
			expect((await browser(admin, `/auth/admin/tokens?${query}`)).status).toBe(400);
		}
	});
});

describe("who is refused", () => {
	const adminRoutes = (tokenId: string) =>
		[
			["GET", "/auth/admin/tokens"],
			["DELETE", `/auth/admin/tokens/${tokenId}`],
		] as const;

	it("a workspace owner who isn't a deployment admin, on both admin routes", async () => {
		await deploymentAdmin();
		const owner = await seedUser(email("owner"));
		await seedMember(workspace.id, owner.id, "owner");
		const target = await holder("target", workspace.id);

		for (const [method, path] of adminRoutes(target.tokenId)) {
			expect((await browser(owner, path, method)).status, method).toBe(403);
		}
		expect(await tokensOf(target.id)).toHaveLength(1);
	});

	it("an API token held by a deployment admin, on all three routes", async () => {
		const admin = await deploymentAdmin();
		await seedMember(workspace.id, admin.id, "owner");
		const target = await holder("target", workspace.id);
		const credentials = [await seedUserToken(admin.id), await seedToken(workspace.id, admin.id)];

		for (const credential of credentials) {
			for (const [method, path] of [["GET", "/auth/tokens"], ...adminRoutes(target.tokenId)]) {
				const res = await SELF.fetch(`${HOST}${path}`, {
					method,
					headers: { Authorization: `Bearer ${credential}` },
				});
				expect(res.status, `${method} ${path}`).toBe(403);
			}
		}
		expect(await tokensOf(target.id)).toHaveLength(1);
	});

	it("tells /auth/me who is a deployment admin", async () => {
		const admin = await deploymentAdmin();
		const other = await seedUser(email("other"));
		const flag = async (as: { email: string }) =>
			(await (await browser(as, "/auth/me")).json<{ deploymentAdmin: boolean }>()).deploymentAdmin;

		expect(await flag(admin)).toBe(true);
		expect(await flag(other)).toBe(false);
	});
});

describe("a deployment admin revoking a personal token", () => {
	it("stops it working at once", async () => {
		const admin = await deploymentAdmin();
		const target = await holder("target", workspace.id);
		const use = () =>
			SELF.fetch(`${HOST}/api/projects`, { headers: authHeaders(target.token, workspace.slug) });
		expect((await use()).status).toBe(200);

		const res = await browser(admin, `/auth/admin/tokens/${target.tokenId}`, "DELETE");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
		expect((await use()).status).toBe(401);
	});

	it("logs it in each of the owner's workspaces with the admin as actor", async () => {
		const admin = await deploymentAdmin();
		const adminsOwn = await seedWorkspace(unique("admins"));
		await seedMember(adminsOwn.id, admin.id, "owner");
		const target = await holder("target", workspace.id, second.id);

		await browser(admin, `/auth/admin/tokens/${target.tokenId}`, "DELETE");

		const rows = await auditRows(target.tokenId);
		expect(rows.map((r) => r.workspaceId).sort()).toEqual([workspace.id, second.id].sort());
		for (const row of rows) {
			expect(row).toMatchObject({
				actorId: admin.id,
				action: "deleted",
				diff: { userId: target.id, email: target.email, allWorkspaces: true },
			});
		}
	});

	it("writes no row for an owner in no workspace, and still revokes", async () => {
		const admin = await deploymentAdmin();
		const loner = await holder("loner");
		const before = await credentialRows();

		const res = await browser(admin, `/auth/admin/tokens/${loner.tokenId}`, "DELETE");

		expect(res.status).toBe(200);
		expect(await tokensOf(loner.id)).toEqual([]);
		expect(await credentialRows()).toBe(before);
	});

	it("rechecks live connections in the owner's workspaces, not the admin's", async () => {
		const admin = await deploymentAdmin();
		const adminsOwn = await seedWorkspace(unique("admins"));
		await seedMember(adminsOwn.id, admin.id, "owner");
		const target = await holder("target", workspace.id, second.id);
		const { revalidated, namespace } = hubRecorder();

		await revokeAnyUserToken(
			{
				db: env.DB,
				userId: admin.id,
				isDeploymentAdmin: async () => true,
				workspaceHub: namespace,
			},
			target.tokenId
		);

		expect(revalidated.sort()).toEqual([workspace.id, second.id].sort());
	});

	it("passes the hub through the route", async () => {
		const admin = await deploymentAdmin();
		const target = await holder("target", workspace.id);
		const { revalidated, namespace } = hubRecorder();
		const pending: Promise<unknown>[] = [];

		const res = await app.fetch(
			new Request(`${HOST}/auth/admin/tokens/${target.tokenId}`, { method: "DELETE" }),
			{
				...(env as unknown as Env),
				DEV_USER_EMAIL: admin.email,
				ADMIN_EMAILS: admin.email,
				WORKSPACE_HUB: namespace,
			},
			{
				waitUntil: (p: Promise<unknown>) => pending.push(p),
				passThroughOnException: () => {},
			} as unknown as ExecutionContext
		);
		await Promise.all(pending);

		expect(res.status).toBe(200);
		expect(revalidated).toEqual([workspace.id]);
	});

	it("clears the token from agent sessions", async () => {
		const admin = await deploymentAdmin();
		const target = await holder("target", workspace.id);
		const sessionId = crypto.randomUUID();
		await env.DB.batch([
			env.DB.prepare("PRAGMA defer_foreign_keys = on"),
			env.DB.prepare(
				`INSERT INTO agent_sessions
				   (id, workspace_id, user_id, token_id, name, started_at, last_heartbeat_at)
				 VALUES (?, ?, ?, ?, 'a', 0, 0)`
			).bind(sessionId, workspace.id, target.id, target.tokenId),
		]);

		await browser(admin, `/auth/admin/tokens/${target.tokenId}`, "DELETE");

		const session = await env.DB.prepare("SELECT token_id FROM agent_sessions WHERE id = ?")
			.bind(sessionId)
			.first();
		expect(session).toEqual({ token_id: null });
	});

	it("answers not found, and writes nothing, for an unknown or workspace-tied token", async () => {
		const admin = await deploymentAdmin();
		const member = await seedUser(email("member"));
		await seedMember(workspace.id, member.id, "member");
		await seedToken(workspace.id, member.id);
		const bound = await env.DB.prepare("SELECT id FROM api_tokens WHERE user_id = ?")
			.bind(member.id)
			.first<{ id: string }>();
		const before = await credentialRows();

		for (const id of [bound!.id, crypto.randomUUID()]) {
			const res = await browser(admin, `/auth/admin/tokens/${id}`, "DELETE");
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({ error: "Token not found" });
		}
		expect(await credentialRows()).toBe(before);
		expect(
			await env.DB.prepare("SELECT 1 FROM api_tokens WHERE id = ?").bind(bound!.id).first()
		).not.toBeNull();
	});
});
