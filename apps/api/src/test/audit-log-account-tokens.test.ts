// PROJ-1263: personal tokens tied to no workspace, in each workspace's audit log.
import { env, SELF } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { beforeEach, describe, expect, it } from "vitest";
import {
	ensureUserProvisioned,
	provisionPublicViewer,
	resetProvisioningCacheForTests,
} from "../services/provisioning";
import type { ServiceCtx } from "../services/types";
import { createUserToken, deleteUserToken } from "../services/user-tokens";
import {
	createWorkspace,
	inviteMember,
	removeMember,
	updateMemberRole,
} from "../services/workspaces";
import { hashToken, seedMember, seedUser, seedUserToken, seedWorkspace } from "./helpers";

const unique = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}`;
const email = (name: string) => `${unique(name)}@example.com`;

const userCtx = (userId: string) => ({ db: env.DB, userId, authKind: "human" as const });

async function workspaceWithOwner() {
	const workspace = await seedWorkspace(unique("acct"));
	const owner = await seedUser(email("owner"));
	await seedMember(workspace.id, owner.id, "owner");
	const ctx: ServiceCtx = {
		db: env.DB,
		kv: env.KV,
		r2: env.R2,
		workspaceId: workspace.id,
		userId: owner.id,
		role: "owner",
		authKind: "human",
	};
	return { workspace, owner, ctx };
}

async function logged(workspaceId: string, entityType: "member" | "credential") {
	const { results } = await env.DB.prepare(
		`SELECT entity_id AS entityId, actor_id AS actorId, action, diff
		 FROM activity WHERE workspace_id = ? AND entity_type = ? ORDER BY rowid`
	)
		.bind(workspaceId, entityType)
		.all<{ entityId: string; actorId: string | null; action: string; diff: string }>();
	return results.map((r) => ({ ...r, diff: JSON.parse(r.diff) }));
}

async function tokenIds(userId: string) {
	const { results } = await env.DB.prepare("SELECT id FROM api_tokens WHERE user_id = ?")
		.bind(userId)
		.all<{ id: string }>();
	return results.map((r) => r.id);
}

const rowCount = async () =>
	(await env.DB.prepare("SELECT COUNT(*) AS n FROM activity").first<{ n: number }>())?.n;

describe("creating and revoking a token tied to no workspace", () => {
	it("writes one row in every workspace of the owner, and none elsewhere", async () => {
		const first = await workspaceWithOwner();
		const second = await workspaceWithOwner();
		const third = await workspaceWithOwner();
		const user = first.owner;
		await seedMember(second.workspace.id, user.id, "viewer");

		await createUserToken(userCtx(user.id), { name: "everywhere", scopes: ["read"] });
		const [id] = await tokenIds(user.id);
		await deleteUserToken(userCtx(user.id), id);
		await deleteUserToken(userCtx(user.id), id);

		const row = {
			entityId: id,
			actorId: user.id,
			diff: {
				type: "token",
				name: "everywhere",
				scopes: ["read"],
				expiresAt: expect.any(Number),
				userId: user.id,
				email: user.email,
				allWorkspaces: true,
			},
		};
		for (const { workspace } of [first, second]) {
			expect(await logged(workspace.id, "credential")).toEqual([
				{ ...row, action: "created" },
				{ ...row, action: "deleted" },
			]);
		}
		expect(await logged(third.workspace.id, "credential")).toEqual([]);
	});

	it("writes one row each, in its own workspace only, for a token tied to one", async () => {
		const first = await workspaceWithOwner();
		const second = await workspaceWithOwner();
		const user = first.owner;
		await seedMember(second.workspace.id, user.id, "member");

		await createUserToken(userCtx(user.id), {
			name: "bound",
			scopes: ["read"],
			workspaceId: first.workspace.id,
		});
		const [id] = await tokenIds(user.id);
		await deleteUserToken(userCtx(user.id), id);

		const rows = await logged(first.workspace.id, "credential");
		expect(rows.map((r) => r.action)).toEqual(["created", "deleted"]);
		for (const row of rows) expect(row.diff).not.toHaveProperty("allWorkspaces");
		expect(await logged(second.workspace.id, "credential")).toEqual([]);
	});

	it("writes no row for someone in no workspace", async () => {
		const user = await seedUser(email("loner"));
		const before = await rowCount();

		await createUserToken(userCtx(user.id), { name: "nowhere", scopes: ["read"] });
		const [id] = await tokenIds(user.id);
		await deleteUserToken(userCtx(user.id), id);

		expect(await rowCount()).toBe(before);
	});

	it("writes no row for revoking an unknown token or someone else's", async () => {
		const mine = await workspaceWithOwner();
		const theirs = await workspaceWithOwner();
		await seedUserToken(theirs.owner.id);
		const [theirId] = await tokenIds(theirs.owner.id);
		const before = await rowCount();

		await deleteUserToken(userCtx(mine.owner.id), crypto.randomUUID());
		await deleteUserToken(userCtx(mine.owner.id), theirId);

		expect(await rowCount()).toBe(before);
		expect(await tokenIds(theirs.owner.id)).toEqual([theirId]);
	});

	it("holds no token, hash, or anything naming another workspace", async () => {
		const here = await workspaceWithOwner();
		const there = await workspaceWithOwner();
		const elsewhereName = unique("Elsewhere Name");
		await env.DB.prepare("UPDATE workspaces SET name = ? WHERE id = ?")
			.bind(elsewhereName, there.workspace.id)
			.run();
		await seedMember(there.workspace.id, here.owner.id, "member");

		const { token } = await createUserToken(userCtx(here.owner.id), {
			name: "quiet",
			scopes: ["read"],
		});
		const [id] = await tokenIds(here.owner.id);
		await deleteUserToken(userCtx(here.owner.id), id);

		const rows = JSON.stringify(await logged(here.workspace.id, "credential"));
		expect(rows).toContain("quiet");
		for (const secret of [
			token,
			token.slice(0, 8),
			await hashToken(token),
			there.workspace.id,
			there.workspace.slug,
			elsewhereName,
		]) {
			expect(rows).not.toContain(secret);
		}
	});
});

describe("join rows count the tokens for all workspaces the person holds", () => {
	beforeEach(resetProvisioningCacheForTests);

	const provisioningEnv = (overrides: Partial<Env>) => ({
		...(env as unknown as Env),
		...overrides,
	});

	async function holder(tokens: number) {
		const user = await seedUser(email("holder"));
		for (let i = 0; i < tokens; i++) await seedUserToken(user.id);
		return user;
	}

	const joinDiff = async (workspaceId: string, userId: string) =>
		(await logged(workspaceId, "member")).find(
			(r) => r.entityId === userId && r.action === "created"
		)?.diff;

	it.each([0, 1, 2])("on an invite, with %i", async (count) => {
		const { workspace, ctx } = await workspaceWithOwner();
		const user = await holder(count);

		await inviteMember(ctx, { email: user.email, role: "member" });

		expect(await joinDiff(workspace.id, user.id)).toStrictEqual({
			email: user.email,
			role: "member",
			...(count ? { allWorkspaceTokens: count } : {}),
		});
	});

	it("leaves out expired tokens, workspace tokens and other people's", async () => {
		const { workspace, ctx } = await workspaceWithOwner();
		const other = await workspaceWithOwner();
		await seedUserToken(other.owner.id);
		const user = await holder(1);
		await seedUserToken(user.id, { expiresAt: 1 });
		// No stored expiry: it runs out 90 days after creation, as at authentication.
		await seedUserToken(user.id);
		await env.DB.prepare(
			`UPDATE api_tokens SET created_at = 0 WHERE id =
			 (SELECT id FROM api_tokens WHERE user_id = ? AND expires_at IS NULL LIMIT 1)`
		)
			.bind(user.id)
			.run();
		await seedMember(other.workspace.id, user.id, "member");
		await createUserToken(userCtx(user.id), {
			name: "bound",
			scopes: ["read"],
			workspaceId: other.workspace.id,
		});

		await inviteMember(ctx, { email: user.email, role: "viewer" });

		expect((await joinDiff(workspace.id, user.id)).allWorkspaceTokens).toBe(1);
	});

	it("on the first owner of a new workspace", async () => {
		const user = await holder(2);

		const { id } = await createWorkspace(env.DB, user.id, { name: "New", slug: unique("first") });

		expect((await joinDiff(id, user.id)).allWorkspaceTokens).toBe(2);
	});

	it("on an auto-join", async () => {
		const workspace = await seedWorkspace(unique("auto"));
		const user = await holder(1);

		await ensureUserProvisioned(
			provisioningEnv({ DEFAULT_WORKSPACE_SLUG: workspace.slug, AUTO_JOIN_ROLE: "viewer" }),
			user
		);

		expect(await joinDiff(workspace.id, user.id)).toMatchObject({
			reason: "auto_join",
			allWorkspaceTokens: 1,
		});
	});

	it("on a domain-map join", async () => {
		const workspace = await seedWorkspace(unique("domain"));
		const user = await holder(1);
		const map = { "example.com": { slug: workspace.slug, role: "member" } };

		await ensureUserProvisioned(
			provisioningEnv({ WORKSPACE_DOMAIN_MAP: JSON.stringify(map) }),
			user
		);

		expect(await joinDiff(workspace.id, user.id)).toMatchObject({
			reason: "domain_map",
			allWorkspaceTokens: 1,
		});
	});

	it("on the admin list joining and creating, but not on a promotion", async () => {
		const joined = await seedWorkspace(unique("adm"));
		const promoted = await seedWorkspace(unique("adm"));
		const slug = unique("adm-default");
		const user = await holder(1);
		await seedMember(promoted.id, user.id, "viewer");

		await ensureUserProvisioned(
			provisioningEnv({ ADMIN_EMAILS: user.email, DEFAULT_WORKSPACE_SLUG: slug }),
			user
		);

		const created = await env.DB.prepare("SELECT id FROM workspaces WHERE slug = ?")
			.bind(slug)
			.first<{ id: string }>();
		for (const id of [joined.id, created?.id as string]) {
			expect(await joinDiff(id, user.id)).toMatchObject({
				reason: "admin_list",
				allWorkspaceTokens: 1,
			});
		}
		const [promotion] = await logged(promoted.id, "member");
		expect(promotion.action).toBe("updated");
		expect(promotion.diff).not.toHaveProperty("allWorkspaceTokens");
	});

	it("on the public viewer joining", async () => {
		const workspace = await seedWorkspace(unique("public"));
		const user = await holder(1);

		await provisionPublicViewer(provisioningEnv({ DEFAULT_WORKSPACE_SLUG: workspace.slug }), user);

		expect(await joinDiff(workspace.id, user.id)).toMatchObject({
			reason: "public_viewer",
			allWorkspaceTokens: 1,
		});
	});

	it("on the development bootstrap", async () => {
		const run = async () => {
			const res = await SELF.fetch("http://localhost/bootstrap", {
				headers: { "X-Bootstrap-Secret": env.BOOTSTRAP_SECRET as string },
			});
			return res.json<{ workspace: { id: string }; user: { id: string } }>();
		};
		const { workspace, user } = await run();
		await env.DB.batch([
			env.DB.prepare("DELETE FROM workspace_members WHERE user_id = ?").bind(user.id),
			env.DB.prepare("DELETE FROM activity WHERE workspace_id = ?").bind(workspace.id),
		]);
		await seedUserToken(user.id);

		await run();

		expect(await joinDiff(workspace.id, user.id)).toMatchObject({
			reason: "bootstrap",
			allWorkspaceTokens: 1,
		});
	});

	it("not on a role change or a removal, which revokes none of them", async () => {
		const { workspace, ctx } = await workspaceWithOwner();
		const user = await holder(1);
		await seedMember(workspace.id, user.id, "member");

		await updateMemberRole(ctx, user.id, { role: "viewer" });
		await removeMember(ctx, user.id);

		const rows = await logged(workspace.id, "member");
		expect(rows.map((r) => r.action)).toEqual(["updated", "deleted"]);
		for (const row of rows) expect(row.diff).not.toHaveProperty("allWorkspaceTokens");
		expect(await logged(workspace.id, "credential")).toEqual([]);
		expect(await tokenIds(user.id)).toHaveLength(1);
	});
});
