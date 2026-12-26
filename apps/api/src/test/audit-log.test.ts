// PROJ-1203: the audit log of who changed access to a workspace.
import { env, SELF } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approveAccessRequest, requestWorkspaceAccess } from "../services/access-requests";
import { auditLogQuery, listAuditLog } from "../services/audit-log";
import { createGroup, deleteGroup, removeGroupMember, updateGroup } from "../services/groups";
import { removeProjectAccess, setProjectAccess } from "../services/project-access";
import {
	ensureUserProvisioned,
	provisionPublicViewer,
	resetProvisioningCacheForTests,
} from "../services/provisioning";
import type { ServiceCtx } from "../services/types";
import { createUserToken, deleteUserToken } from "../services/user-tokens";
import {
	createToken,
	createWorkspace,
	inviteMember,
	removeMember,
	revokeToken,
	updateMemberPermissions,
	updateMemberRole,
} from "../services/workspaces";
import {
	authHeaders,
	hashToken,
	seedGroupGrant,
	seedIssue,
	seedMember,
	seedProject,
	seedToken,
	seedUser,
	seedUserToken,
	seedWorkspace,
	seedWorkspaceRoles,
	toolError,
} from "./helpers";

const email = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@example.com`;

function ctxFor(
	workspaceId: string,
	userId: string,
	role: ServiceCtx["role"] = "owner"
): ServiceCtx {
	return {
		db: env.DB,
		kv: env.KV,
		r2: env.R2,
		workspaceId,
		userId,
		role,
		authKind: "human",
	};
}

async function setup() {
	const workspace = await seedWorkspace(`audit-${crypto.randomUUID().slice(0, 8)}`);
	const owner = await seedUser(email("owner"));
	await seedMember(workspace.id, owner.id, "owner");
	return { workspace, owner, ctx: ctxFor(workspace.id, owner.id) };
}

// Oldest first, in the order written: rows of one test usually share a second.
async function logged(workspaceId: string) {
	const { results } = await env.DB.prepare(
		`SELECT entity_type AS entityType, entity_id AS entityId, actor_id AS actorId,
		        author_kind AS authorKind, action, diff
		 FROM activity WHERE workspace_id = ? ORDER BY rowid`
	)
		.bind(workspaceId)
		.all<{
			entityType: string;
			entityId: string;
			actorId: string | null;
			authorKind: string | null;
			action: string;
			diff: string | null;
		}>();
	return results.map((r) => ({ ...r, diff: r.diff ? JSON.parse(r.diff) : null }));
}

const byHuman = (actorId: string) => ({ actorId, authorKind: "human" });
const bySystem = { actorId: null, authorKind: null };

describe("member rows", () => {
	it("records the first owner of a new workspace", async () => {
		const user = await seedUser(email("founder"));
		const { id } = await createWorkspace(env.DB, user.id, {
			name: "New",
			slug: `audit-new-${crypto.randomUUID().slice(0, 8)}`,
		});

		expect(await logged(id)).toEqual([
			{
				entityType: "member",
				entityId: user.id,
				actorId: user.id,
				authorKind: null,
				action: "created",
				diff: { email: user.email, role: "owner" },
			},
		]);
	});

	it("records an invite, and nothing for someone already a member", async () => {
		const { workspace, owner, ctx } = await setup();
		const invited = email("invited");
		await inviteMember(ctx, { email: invited, role: "viewer" });
		await expect(inviteMember(ctx, { email: invited, role: "member" })).rejects.toThrow();

		const user = await env.DB.prepare("SELECT id FROM users WHERE email = ?")
			.bind(invited)
			.first<{ id: string }>();
		expect(await logged(workspace.id)).toEqual([
			{
				entityType: "member",
				entityId: user?.id,
				...byHuman(owner.id),
				action: "created",
				diff: { email: invited, role: "viewer" },
			},
		]);
	});

	it("records an access-request approval as a member joining with provenance", async () => {
		const { workspace, owner, ctx } = await setup();
		const requester = await seedUser(email("approved-requester"));
		const groupId = crypto.randomUUID();
		await env.DB.prepare(
			"INSERT INTO user_groups (id, workspace_id, name, created_at) VALUES (?, ?, ?, ?)"
		)
			.bind(groupId, workspace.id, "Engineering", 100)
			.run();
		const removedAt = 4321;
		await env.DB.prepare(
			"INSERT INTO provisioning_removals (workspace_id, user_id, removed_at) VALUES (?, ?, ?)"
		)
			.bind(workspace.id, requester.id, removedAt)
			.run();

		const request = await requestWorkspaceAccess(
			{ ...ctx, workspaceId: "", userId: requester.id, role: "viewer" },
			{ workspaceSlug: workspace.slug, message: "Please add me" }
		);
		await approveAccessRequest(ctx, {
			id: request.id,
			role: "viewer",
			groupIds: [groupId],
		});

		expect(await logged(workspace.id)).toEqual([
			{
				entityType: "member",
				entityId: requester.id,
				...byHuman(owner.id),
				action: "created",
				diff: {
					email: requester.email,
					role: "viewer",
					groupIds: [groupId],
					via: "access_request",
					requestId: request.id,
					previouslyRemovedAt: removedAt,
				},
			},
		]);
	});

	it("records a role change with both roles, and nothing when the role does not change", async () => {
		const { workspace, owner, ctx } = await setup();
		const user = await seedUser(email("changed"));
		await seedMember(workspace.id, user.id, "member");

		await updateMemberRole(ctx, user.id, { role: "member" });
		await updateMemberRole(ctx, user.id, { role: "admin" });
		await expect(updateMemberRole(ctx, "nobody", { role: "admin" })).rejects.toThrow();
		await expect(updateMemberRole(ctx, owner.id, { role: "member" })).rejects.toThrow();

		expect(await logged(workspace.id)).toEqual([
			{
				entityType: "member",
				entityId: user.id,
				...byHuman(owner.id),
				action: "updated",
				diff: { email: user.email, role: { from: "member", to: "admin" } },
			},
		]);
	});

	it("records a removal and the workspace tokens removed with it", async () => {
		const { workspace, owner, ctx } = await setup();
		const user = await seedUser(email("removed"));
		await seedMember(workspace.id, user.id, "member");
		await seedToken(workspace.id, user.id, { scopes: ["read"], expiresAt: 4102444800 });
		await seedUserToken(user.id);
		const token = await env.DB.prepare(
			"SELECT id FROM api_tokens WHERE user_id = ? AND workspace_id = ?"
		)
			.bind(user.id, workspace.id)
			.first<{ id: string }>();

		await removeMember(ctx, user.id);
		await removeMember(ctx, user.id);

		expect(await logged(workspace.id)).toEqual([
			{
				entityType: "member",
				entityId: user.id,
				...byHuman(owner.id),
				action: "deleted",
				diff: { email: user.email, role: "member" },
			},
			{
				entityType: "credential",
				entityId: token?.id,
				...byHuman(owner.id),
				action: "deleted",
				diff: {
					type: "token",
					name: "test-token",
					scopes: ["read"],
					expiresAt: 4102444800,
					userId: user.id,
					email: user.email,
				},
			},
		]);
	});

	// Only a caller whose own membership has gone since their role was read can get the last
	// owner as far as the batch: removing yourself is refused before it.
	const staleOwner = async (workspaceId: string) =>
		ctxFor(workspaceId, (await seedUser(email("stale"))).id);

	it("records nothing when removing the last owner is refused", async () => {
		const { workspace, owner } = await setup();
		await seedToken(workspace.id, owner.id);

		await expect(removeMember(await staleOwner(workspace.id), owner.id)).rejects.toThrow(
			"at least one owner"
		);

		expect(await logged(workspace.id)).toEqual([]);
	});

	it("records nothing when demoting the last owner is refused", async () => {
		const { workspace, owner } = await setup();

		await expect(
			updateMemberRole(await staleOwner(workspace.id), owner.id, { role: "admin" })
		).rejects.toThrow("at least one owner");

		expect(await logged(workspace.id)).toEqual([]);
	});

	it("records a change to who may create projects, once", async () => {
		const { workspace, owner, ctx } = await setup();
		const user = await seedUser(email("delegate"));
		await seedMember(workspace.id, user.id, "member");

		await updateMemberPermissions(ctx, user.id, { canCreateProjects: false });
		await updateMemberPermissions(ctx, user.id, { canCreateProjects: true });
		await updateMemberPermissions(ctx, user.id, { canCreateProjects: true });

		expect(await logged(workspace.id)).toEqual([
			{
				entityType: "workspace",
				entityId: workspace.id,
				...byHuman(owner.id),
				action: "updated",
				diff: { userId: user.id, canCreateProjects: true },
			},
		]);
	});
});

describe("member rows for automatic joins", () => {
	beforeEach(resetProvisioningCacheForTests);

	const provision = async (
		overrides: Partial<Env>,
		user: Readonly<{ id: string; email: string }>
	) => {
		const provisioningEnv = { ...(env as unknown as Env), ...overrides };
		await ensureUserProvisioned(provisioningEnv, user);
		resetProvisioningCacheForTests();
		await env.KV.delete(`provisioned:${user.id}`);
		await ensureUserProvisioned(provisioningEnv, user);
	};

	const joined = (user: { id: string; email: string }, role: string, reason: string) => ({
		entityType: "member",
		entityId: user.id,
		...bySystem,
		action: "created",
		diff: { email: user.email, role, reason },
	});

	it("records an auto-join once", async () => {
		const workspace = await seedWorkspace(`audit-auto-${crypto.randomUUID().slice(0, 8)}`);
		const user = await seedUser(email("auto"));

		await provision({ DEFAULT_WORKSPACE_SLUG: workspace.slug, AUTO_JOIN_ROLE: "viewer" }, user);

		expect(await logged(workspace.id)).toEqual([joined(user, "viewer", "auto_join")]);
	});

	it("records a domain-map join", async () => {
		const workspace = await seedWorkspace(`audit-domain-${crypto.randomUUID().slice(0, 8)}`);
		const user = await seedUser(email("domain"));

		await provision(
			{
				WORKSPACE_DOMAIN_MAP: JSON.stringify({
					"example.com": { slug: workspace.slug, role: "member" },
				}),
			},
			user
		);

		expect(await logged(workspace.id)).toEqual([joined(user, "member", "domain_map")]);
	});

	it("records the admin list adding an owner, and promoting an existing member", async () => {
		const added = await seedWorkspace(`audit-adm-${crypto.randomUUID().slice(0, 8)}`);
		const promoted = await seedWorkspace(`audit-adm-${crypto.randomUUID().slice(0, 8)}`);
		const admin = await seedUser(email("listed"));
		await seedMember(promoted.id, admin.id, "viewer");

		await provision({ ADMIN_EMAILS: admin.email, DEFAULT_WORKSPACE_SLUG: added.slug }, admin);

		expect(await logged(added.id)).toEqual([joined(admin, "owner", "admin_list")]);
		expect(await logged(promoted.id)).toEqual([
			{
				entityType: "member",
				entityId: admin.id,
				...bySystem,
				action: "updated",
				diff: {
					email: admin.email,
					role: { from: "viewer", to: "owner" },
					reason: "admin_list",
				},
			},
		]);
	});

	it("records the admin list creating the default workspace, with no actor", async () => {
		const slug = `audit-first-${crypto.randomUUID().slice(0, 8)}`;
		const admin = await seedUser(email("first"));

		await provision({ ADMIN_EMAILS: admin.email, DEFAULT_WORKSPACE_SLUG: slug }, admin);

		const workspace = await env.DB.prepare("SELECT id FROM workspaces WHERE slug = ?")
			.bind(slug)
			.first<{ id: string }>();
		expect(await logged(workspace?.id ?? "")).toEqual([joined(admin, "owner", "admin_list")]);
	});

	it("records the public viewer joining once", async () => {
		const workspace = await seedWorkspace(`audit-pub-${crypto.randomUUID().slice(0, 8)}`);
		const user = await seedUser(email("public"));
		const provisioningEnv = {
			...(env as unknown as Env),
			DEFAULT_WORKSPACE_SLUG: workspace.slug,
		};

		await provisionPublicViewer(provisioningEnv, user);
		resetProvisioningCacheForTests();
		await env.KV.delete(`provisioned:${user.id}:public-v2`);
		await provisionPublicViewer(provisioningEnv, user);

		expect(await logged(workspace.id)).toEqual([joined(user, "viewer", "public_viewer")]);
	});

	it("records the development bootstrap's owner and token once each", async () => {
		const run = async () => {
			const res = await SELF.fetch("http://localhost/bootstrap", {
				headers: { "X-Bootstrap-Secret": env.BOOTSTRAP_SECRET as string },
			});
			return res.json<{ workspace: { id: string }; user: { id: string; email: string } }>();
		};
		const first = await run();
		await run();

		const rows = await logged(first.workspace.id);
		expect(rows.filter((r) => r.entityType === "member")).toEqual([
			joined(first.user, "owner", "bootstrap"),
		]);
		const tokens = rows.filter((r) => r.entityType === "credential");
		expect(tokens).toHaveLength(2);
		expect(tokens[0]).toMatchObject({
			...bySystem,
			action: "created",
			diff: { name: "bootstrap", scopes: ["read", "write"], userId: first.user.id },
		});
	});
});

describe("credential rows", () => {
	it("records creating and revoking a workspace token", async () => {
		const { workspace, owner, ctx } = await setup();
		const { id } = await createToken(ctx, { name: "ci", scopes: ["read"] });

		await revokeToken(ctx, id);
		await revokeToken(ctx, id);

		const row = {
			entityType: "credential",
			entityId: id,
			...byHuman(owner.id),
			diff: {
				type: "token",
				name: "ci",
				scopes: ["read"],
				expiresAt: expect.any(Number),
				userId: owner.id,
				email: owner.email,
			},
		};
		expect(await logged(workspace.id)).toEqual([
			{ ...row, action: "created" },
			{ ...row, action: "deleted" },
		]);
	});

	it("records a user token that belongs to the workspace", async () => {
		const { workspace, owner } = await setup();
		const userCtx = { db: env.DB, userId: owner.id, authKind: "human" as const };
		await createUserToken(userCtx, { name: "mine", scopes: ["read"], workspaceId: workspace.id });
		const { results } = await env.DB.prepare("SELECT id, name FROM api_tokens WHERE user_id = ?")
			.bind(owner.id)
			.all<{ id: string; name: string }>();
		const id = (name: string) => results.find((t) => t.name === name)?.id as string;

		await deleteUserToken(userCtx, id("mine"));
		await deleteUserToken(userCtx, id("mine")).catch(() => {});

		const row = {
			entityType: "credential",
			entityId: id("mine"),
			...byHuman(owner.id),
			diff: {
				type: "token",
				name: "mine",
				scopes: ["read"],
				expiresAt: expect.any(Number),
				userId: owner.id,
				email: owner.email,
			},
		};
		expect(await logged(workspace.id)).toEqual([
			{ ...row, action: "created" },
			{ ...row, action: "deleted" },
		]);
	});

	it("never stores a token, its hash or its prefix", async () => {
		const { workspace, ctx } = await setup();
		const made = await createToken(ctx, { name: "secret-check", scopes: ["read"] });
		await revokeToken(ctx, made.id);
		const rows = JSON.stringify(await logged(workspace.id));

		expect(rows).not.toContain(await hashToken(made.token));
		expect(rows).not.toContain(made.token.slice(0, 8));
		expect(rows).not.toMatch(/hash|pk_/i);
	});
});

describe("group and project-grant rows record only real changes", () => {
	it("writes nothing for a no-op", async () => {
		const { workspace, owner, ctx } = await setup();
		const project = await seedProject(workspace.id);
		const user = await seedUser(email("grantee"));
		await seedMember(workspace.id, user.id, "member");
		const { id } = await createGroup(ctx, { name: "Team" });
		await env.DB.prepare("DELETE FROM activity WHERE workspace_id = ?").bind(workspace.id).run();

		await updateGroup(ctx, id, { name: "Team" });
		await removeGroupMember(ctx, id, user.id);
		await removeProjectAccess(ctx, { projectId: project.id, userId: user.id });
		expect(await logged(workspace.id)).toEqual([]);

		await setProjectAccess(ctx, { projectId: project.id, userId: user.id, role: "viewer" });
		await setProjectAccess(ctx, { projectId: project.id, userId: user.id, role: "viewer" });
		await deleteGroup(ctx, id);
		expect(await logged(workspace.id)).toMatchObject([
			{ entityType: "project", diff: { grant: { userId: user.id, role: "viewer" } } },
			{ entityType: "group", actorId: owner.id, action: "deleted", diff: { name: "Team" } },
		]);
	});
});

type Item = {
	id: string;
	entityType: string;
	entityName: string | null;
	actorName: string | null;
	diff: unknown;
	names: Record<string, string>;
	emails: Record<string, string>;
};

async function read(
	token: string,
	slug: string,
	query = ""
): Promise<{
	status: number;
	items: Item[];
	nextCursor: string | null;
	retentionDays?: number;
}> {
	const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/audit-log${query}`, {
		headers: authHeaders(token, slug),
	});
	const body = res.ok
		? await res.json<{ items: Item[]; nextCursor: string | null; retentionDays: number }>()
		: null;
	return { status: res.status, items: [], nextCursor: null, ...body };
}

async function callTool(workspaceId: string, token: string, args: unknown = {}) {
	const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "list_audit_log", arguments: args },
		}),
	});
	return res.json<{ result: { content: Array<{ text: string }> } }>();
}

async function insertActivity(
	workspaceId: string,
	row: Readonly<{ id: string; entityType: string; diff?: unknown; createdAt: number }>
) {
	await env.DB.prepare(
		`INSERT INTO activity (id, workspace_id, entity_type, entity_id, action, diff, created_at)
		 VALUES (?, ?, ?, 'subject', 'updated', ?, ?)`
	)
		.bind(
			row.id,
			workspaceId,
			row.entityType,
			row.diff ? JSON.stringify(row.diff) : null,
			row.createdAt
		)
		.run();
}

describe("list_audit_log", () => {
	afterEach(() => {
		env.PUBLIC_READ_ONLY = undefined;
		env.ACTIVITY_RETENTION_DAYS = undefined;
	});

	it("says how long rows are kept, on REST and MCP", async () => {
		const { workspace, owner } = await seedWorkspaceRoles();
		const kept = async () => {
			const token = await seedToken(workspace.id, owner.user.id);
			const rest = await read(token, workspace.slug);
			const { result } = await callTool(workspace.id, token);
			return [rest.retentionDays, JSON.parse(result.content[0].text).retentionDays];
		};

		expect(await kept()).toEqual([365, 365]);
		env.ACTIVITY_RETENTION_DAYS = "30";
		expect(await kept()).toEqual([30, 30]);
		env.ACTIVITY_RETENTION_DAYS = "not a number";
		expect(await kept()).toEqual([365, 365]);
	});

	it("lets owners and admins read, on REST and MCP, and nobody else", async () => {
		const { workspace, owner, member, viewer } = await seedWorkspaceRoles();
		const admin = await seedUser(email("admin"));
		await seedMember(workspace.id, admin.id, "admin");
		const adminToken = await seedToken(workspace.id, admin.id);
		const other = await seedWorkspaceRoles();
		await insertActivity(workspace.id, { id: "a1", entityType: "member", createdAt: 1 });

		for (const token of [owner.token, adminToken]) {
			expect((await read(token, workspace.slug)).items).toHaveLength(1);
			const { result } = await callTool(workspace.id, token);
			expect(JSON.parse(result.content[0].text).items).toHaveLength(1);
		}
		for (const token of [member.token, viewer.token]) {
			expect((await read(token, workspace.slug)).status).toBe(403);
			expect(toolError(await callTool(workspace.id, token))?.code).toBe("forbidden");
		}
		expect((await read(other.owner.token, workspace.slug)).status).toBe(403);
		expect((await callTool(workspace.id, other.owner.token)).result).toBeUndefined();
	});

	it("refuses a public visitor even if their row says owner", async () => {
		const { workspace, owner } = await setup();
		const publicCtx: ServiceCtx = {
			...ctxFor(workspace.id, owner.id),
			auth: { kind: "human", method: "public" },
		};
		await expect(listAuditLog(publicCtx, {})).rejects.toThrow();

		env.PUBLIC_READ_ONLY = "true";
		const res = await SELF.fetch(`http://localhost/api/workspaces/${workspace.slug}/audit-log`, {
			headers: { "X-Workspace-Slug": workspace.slug, "CF-Connecting-IP": "10.99.0.1" },
		});
		expect([401, 403]).toContain(res.status);
	});

	it("returns access rows only", async () => {
		const { workspace, owner } = await seedWorkspaceRoles();
		const rows: Array<[string, string, unknown?]> = [
			["member", "member"],
			["credential", "credential"],
			["group", "group"],
			["workspace", "workspace"],
			["grant", "project", { grant: { userId: "u", role: "viewer" } }],
			["revoked", "project", { revokedGrant: "u" }],
			["project-edit", "project", { name: "Renamed" }],
			["project-bare", "project"],
			["issue", "issue", { grant: "not a grant" }],
			["wiki", "wiki_page"],
		];
		for (const [id, entityType, diff] of rows) {
			await insertActivity(workspace.id, {
				id: `${workspace.slug}-${id}`,
				entityType,
				diff,
				createdAt: 1,
			});
		}

		const ids = (await read(owner.token, workspace.slug)).items.map((i) =>
			i.id.slice(workspace.slug.length + 1)
		);
		expect(ids.sort()).toEqual(["credential", "grant", "group", "member", "revoked", "workspace"]);

		const filtered = await read(owner.token, workspace.slug, "?entityType=project");
		expect(filtered.items).toHaveLength(2);
		expect((await read(owner.token, workspace.slug, "?entityType=issue")).status).toBe(400);
	});

	it("pages newest first across rows sharing a second, losing and repeating none", async () => {
		const { workspace, owner } = await seedWorkspaceRoles();
		const expected: string[] = [];
		for (const [createdAt, suffix] of [
			[200, "f"],
			[100, "e"],
			[100, "d"],
			[100, "c"],
			[100, "b"],
			[100, "a"],
		] as const) {
			const id = `${workspace.slug}-${suffix}`;
			await insertActivity(workspace.id, { id, entityType: "member", createdAt });
			expected.push(id);
		}

		const seen: string[] = [];
		let query = "?limit=2";
		for (;;) {
			const page = await read(owner.token, workspace.slug, query);
			seen.push(...page.items.map((i) => i.id));
			if (!page.nextCursor) break;
			query = `?limit=2&cursor=${encodeURIComponent(page.nextCursor)}`;
		}
		expect(seen).toEqual(expected);
		expect((await read(owner.token, workspace.slug, "?cursor=nonsense")).status).toBe(400);
	});

	it("names actors and subjects, and stays readable once they are deleted", async () => {
		const { workspace, owner, ctx } = await setup();
		const token = await seedToken(workspace.id, owner.id);
		const project = await seedProject(workspace.id);
		const user = await seedUser(email("leaver"));
		await seedMember(workspace.id, user.id, "member");
		const made = await createToken(ctxFor(workspace.id, user.id, "admin"), {
			name: "leaver-token",
			scopes: ["read"],
		});
		await setProjectAccess(ctx, { projectId: project.id, userId: user.id, role: "viewer" });

		const before = (await read(token, workspace.slug)).items;
		const grant = before.find((i) => i.entityType === "project");
		expect(grant).toMatchObject({ entityName: "Test Project", actorName: "Test User" });
		expect(grant?.names[user.id]).toBe("Test User");
		expect(grant?.emails).toEqual({ [owner.id]: owner.email, [user.id]: user.email });

		await revokeToken(ctx, made.id);
		await removeMember(ctx, user.id);
		await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id).run();

		const after = (await read(token, workspace.slug)).items;
		expect(after.filter((i) => i.entityType === "member")[0].entityName).toBe(user.email);
		expect(after.filter((i) => i.entityType === "credential").map((i) => i.entityName)).toEqual([
			"leaver-token",
			"leaver-token",
		]);
		expect(after.filter((i) => i.entityType === "credential").map((i) => i.actorName)).toContain(
			null
		);
	});

	it("does not leak into project activity or wiki changes for ordinary members", async () => {
		const { workspace, owner, member } = await seedWorkspaceRoles();
		const project = await seedProject(workspace.id);
		await seedGroupGrant(workspace.id, member.user.id, project.id, "member");
		await setProjectAccess(ctxFor(workspace.id, owner.user.id), {
			projectId: project.id,
			userId: member.user.id,
			role: "viewer",
		});
		await createToken(ctxFor(workspace.id, owner.user.id), { name: "x", scopes: ["read"] });

		for (const path of [`/api/projects/${project.id}/activity`, "/api/wiki/changes?since=0"]) {
			const res = await SELF.fetch(`http://localhost${path}`, {
				headers: authHeaders(member.token, workspace.slug),
			});
			expect(res.status).toBe(200);
			expect(await res.text()).not.toMatch(/credential|grant|"member"/);
		}
	});

	it("does not scan the workspace's other activity", async () => {
		const { workspace, owner } = await setup();
		const project = await seedProject(workspace.id);
		const issue = await seedIssue(workspace.id, project.id, owner.id);
		await env.DB.prepare(
			`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
			 INSERT INTO activity (id, workspace_id, entity_type, entity_id, action, created_at)
			 SELECT ? || i, ?, 'issue', ?, 'updated', i FROM n`
		)
			.bind(`${workspace.slug}-`, workspace.id, issue.id)
			.run();
		await insertActivity(workspace.id, {
			id: `${workspace.slug}-only`,
			entityType: "member",
			createdAt: 5000,
		});

		for (const filter of [{}, { entityType: "member", cursor: "9000:z" }]) {
			const query = auditLogQuery(workspace.id, { ...filter, limit: 50 });
			const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
				.bind(...query.params)
				.all<{ detail: string }>();
			const details = plan.results.map((r) => r.detail).join("; ");
			expect(details).toContain("USING INDEX activity_audit_idx (workspace_id=?");
			expect(details).not.toContain("TEMP B-TREE");

			const run = await env.DB.prepare(query.sql)
				.bind(...query.params)
				.all();
			expect(run.results).toHaveLength(1);
			expect(run.meta.rows_read).toBeLessThan(10);
		}
	});
});
