import type { WorkspaceBrand } from "@projektor/db";
import { drizzle, schema } from "@projektor/db";
import { buildMcpAddCommand } from "@projektor/types";
import { and, asc, desc, eq, ne, or, sql } from "drizzle-orm";
import { refusePublicCaller } from "../auth/public-viewer";
import { IdSchema } from "../schemas/common";
import {
	CreateTokenSchema,
	CreateWorkspaceSchema,
	InviteMemberSchema,
	UpdateMemberPermissionsSchema,
	UpdateRoleSchema,
	UpdateWorkspaceBrandSchema,
	UpdateWorkspaceSchema,
} from "../schemas/workspaces";
import { canCreateProjects, isWorkspaceAdmin } from "./access";
import {
	type Actor,
	activityStatement,
	actorOf,
	memberActivityStatement,
	type Sql,
	tokenActivityStatement,
} from "./activity";
import {
	DAY_SECONDS,
	DEFAULT_TOKEN_LIFETIME_DAYS,
	readCredentialLimits,
	resolveTokenExpiry,
} from "./credential-limits";
import { seedDefaultCustomFields } from "./custom-fields";
import {
	ConflictError,
	ForbiddenError,
	NotFoundError,
	PayloadTooLargeError,
	UnsupportedMediaTypeError,
	ValidationError,
} from "./errors";
import { recordGrantActivity } from "./oauth";
import { revalidateRealtimeAccess } from "./realtime";
import { seedDefaultTaskStatuses } from "./task-statuses";
import { seedDefaultTaskTypes } from "./task-types";
import type { ServiceCtx } from "./types";

async function sha256hex(s: string): Promise<string> {
	const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
	return Array.from(new Uint8Array(buf))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

export async function listWorkspaces(db: D1Database, userId: string, onlyWorkspaceId?: string) {
	const orm = drizzle(db, { schema });
	const rows = await orm
		.select({
			id: schema.workspaces.id,
			name: schema.workspaces.name,
			slug: schema.workspaces.slug,
			createdAt: schema.workspaces.createdAt,
			role: schema.workspaceMembers.role,
			canCreateProjects: schema.workspaceMembers.canCreateProjects,
		})
		.from(schema.workspaces)
		.innerJoin(
			schema.workspaceMembers,
			eq(schema.workspaceMembers.workspaceId, schema.workspaces.id)
		)
		.where(
			and(
				eq(schema.workspaceMembers.userId, userId),
				onlyWorkspaceId ? eq(schema.workspaces.id, onlyWorkspaceId) : undefined
			)
		)
		.orderBy(asc(schema.workspaces.name));
	return rows.map((row) => ({
		...row,
		canCreateProjects: isWorkspaceAdmin(row.role) || row.canCreateProjects,
	}));
}

/**
 * Resolve a workspace by slug together with the caller's role, or null when the
 * workspace does not exist. A missing membership is a row with a null role, so
 * callers can tell a non-member apart from an unknown/non-effective workspace.
 */
export async function getWorkspaceMembership(db: D1Database, userId: string, slug: string) {
	const orm = drizzle(db, { schema });
	const row = await orm
		.select({
			id: schema.workspaces.id,
			name: schema.workspaces.name,
			slug: schema.workspaces.slug,
			role: schema.workspaceMembers.role,
		})
		.from(schema.workspaces)
		.leftJoin(
			schema.workspaceMembers,
			and(
				eq(schema.workspaceMembers.workspaceId, schema.workspaces.id),
				eq(schema.workspaceMembers.userId, userId)
			)
		)
		.where(eq(schema.workspaces.slug, slug))
		.get();
	return row ?? null;
}

// Not inside createWorkspace: provisioning calls that for the first login, before any membership.
export async function requireMayCreateWorkspace(ctx: ServiceCtx) {
	if (ctx.config?.deploymentAdmin) return;
	const membership = await ctx.db
		.prepare("SELECT 1 FROM workspace_members WHERE user_id = ? LIMIT 1")
		.bind(ctx.userId)
		.first();
	if (!membership) {
		throw new ForbiddenError(
			"You don't belong to a workspace, so you can't create one. Ask an administrator to invite you."
		);
	}
}

export async function createWorkspace(
	db: D1Database,
	userId: string,
	input: unknown,
	audit: Readonly<{ actor: Actor; reason?: "admin_list" }> = {
		actor: { userId, authorKind: null, agentName: null },
	}
) {
	const parsed = CreateWorkspaceSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { name, slug } = parsed.data;

	const orm = drizzle(db, { schema });
	const existing = await orm
		.select({ id: schema.workspaces.id })
		.from(schema.workspaces)
		.where(eq(schema.workspaces.slug, slug))
		.get();
	if (existing) throw new ConflictError("Slug already taken");

	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);
	const workspace = orm
		.insert(schema.workspaces)
		.values({ id, name, slug, createdAt: now })
		.toSQL();
	const owner = orm
		.insert(schema.workspaceMembers)
		.values({ workspaceId: id, userId, role: "owner", joinedAt: now })
		.toSQL();
	await db.batch([
		db.prepare(workspace.sql).bind(...workspace.params),
		db.prepare(owner.sql).bind(...owner.params),
		memberActivityStatement(db, audit.actor, {
			workspaceId: id,
			userId,
			action: "created",
			role: ["'owner'"],
			reason: audit.reason,
		}),
	]);
	await seedDefaultTaskTypes(db, id);
	await seedDefaultTaskStatuses(db, id);
	await seedDefaultCustomFields(db, id);

	return { id, name, slug };
}

export async function getWorkspaceWithMembers(
	ctx: ServiceCtx,
	workspace: Readonly<{ id: string; name: string; slug: string }>
) {
	const orm = drizzle(ctx.db, { schema });
	const members = await orm
		.select({
			id: schema.users.id,
			email: schema.users.email,
			name: schema.users.name,
			avatarUrl: schema.users.avatarUrl,
			role: schema.workspaceMembers.role,
			canCreateProjects: schema.workspaceMembers.canCreateProjects,
			joinedAt: schema.workspaceMembers.joinedAt,
		})
		.from(schema.workspaceMembers)
		.innerJoin(schema.users, eq(schema.users.id, schema.workspaceMembers.userId))
		.where(eq(schema.workspaceMembers.workspaceId, ctx.workspaceId))
		.orderBy(asc(schema.workspaceMembers.joinedAt));
	return {
		...workspace,
		members,
		currentUserRole: ctx.role,
		currentUserCanCreateProjects: await canCreateProjects(ctx),
	};
}

export async function updateWorkspace(ctx: ServiceCtx, input: unknown) {
	if (ctx.role === "member" || ctx.role === "viewer") throw new ForbiddenError();
	const parsed = UpdateWorkspaceSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const orm = drizzle(ctx.db, { schema });
	await orm
		.update(schema.workspaces)
		.set({ name: parsed.data.name })
		.where(eq(schema.workspaces.id, ctx.workspaceId));
	return { ok: true };
}

export async function inviteMember(ctx: ServiceCtx, input: unknown) {
	if (ctx.role === "member" || ctx.role === "viewer") throw new ForbiddenError();
	const parsed = InviteMemberSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { email, role: newRole } = parsed.data;
	// PROJ-1199: role changes are owner-only, so an invite can't hand out what an admin
	// couldn't grant through updateMemberRole.
	if (ctx.role !== "owner" && newRole !== "member" && newRole !== "viewer") {
		throw new ForbiddenError("Only an owner can invite an admin or an owner");
	}
	const now = Math.floor(Date.now() / 1000);

	const orm = drizzle(ctx.db, { schema });
	let user = await orm
		.select({ id: schema.users.id })
		.from(schema.users)
		.where(eq(schema.users.email, email))
		.get();
	if (!user) {
		const newId = crypto.randomUUID();
		await orm.insert(schema.users).values({
			id: newId,
			email,
			name: email.split("@")[0],
			nameSource: "fallback",
			createdAt: now,
		});
		user = { id: newId };
	}

	const existing = await orm
		.select({ workspaceId: schema.workspaceMembers.workspaceId })
		.from(schema.workspaceMembers)
		.where(
			and(
				eq(schema.workspaceMembers.workspaceId, ctx.workspaceId),
				eq(schema.workspaceMembers.userId, user.id)
			)
		)
		.get();
	if (existing) throw new ConflictError("Already a member");

	// PROJ-436: an owner re-inviting a previously-removed user clears their removal tombstone,
	// so provisioning can re-add them again if config (ADMIN_EMAILS etc) says it should.
	// PROJ-1199: that can make them an owner again, so an admin may not do it.
	const tombstone = and(
		eq(schema.provisioningRemovals.workspaceId, ctx.workspaceId),
		eq(schema.provisioningRemovals.userId, user.id)
	);
	if (ctx.role !== "owner" && (await orm.$count(schema.provisioningRemovals, tombstone)) > 0) {
		throw new ForbiddenError("An owner removed this person; only an owner can invite them again");
	}

	// PROJ-1226: group rows left by an earlier removal must not restore access.
	// Resolve any pending access request for this user in the same workspace.
	await ctx.db.batch([
		deleteGroupRowsOfNonMember(ctx.db, ctx.workspaceId, user.id),
		deleteDirectGrantsOfNonMember(ctx.db, ctx.workspaceId, user.id),
		ctx.db
			.prepare(
				"INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)"
			)
			.bind(ctx.workspaceId, user.id, newRole, now),
		ctx.db
			.prepare(
				`UPDATE workspace_access_requests
				 SET status = 'approved', reviewed_by = ?1, reviewed_at = ?2, assigned_role = ?3
				 WHERE workspace_id = ?4 AND user_id = ?5 AND status = 'pending'`
			)
			.bind(ctx.userId, now, newRole, ctx.workspaceId, user.id),
		memberActivityStatement(ctx.db, await actorOf(ctx), {
			workspaceId: ctx.workspaceId,
			userId: user.id,
			action: "created",
			role: ["?", newRole],
		}),
	]);
	if (ctx.role === "owner") await orm.delete(schema.provisioningRemovals).where(tombstone);
	return { ok: true };
}

function memberRow(ctx: ServiceCtx, userId: string) {
	return and(
		eq(schema.workspaceMembers.workspaceId, ctx.workspaceId),
		eq(schema.workspaceMembers.userId, userId)
	);
}

// PROJ-1199: goes in the WHERE of the write itself. ctx.role was read at auth time, so two
// owners acting on each other at once would both pass a separate check.
function keepsAnOwner(ctx: ServiceCtx, userId: string) {
	return or(
		ne(schema.workspaceMembers.role, "owner"),
		sql`EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = ${ctx.workspaceId} AND o.role = 'owner' AND o.user_id != ${userId})`
	);
}

// keepsAnOwner for the raw audit statement that runs ahead of the guarded write.
function keepsAnOwnerSql(ctx: ServiceCtx, userId: string): Sql {
	return [
		`(role != 'owner' OR EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = ? AND o.role = 'owner' AND o.user_id != ?))`,
		ctx.workspaceId,
		userId,
	];
}

const LAST_OWNER = "A workspace must keep at least one owner";

// Guarded on the membership row, so a refused removal in the same batch deletes nothing.
export function deleteGroupRowsOfNonMember(db: D1Database, workspaceId: string, userId: string) {
	return db
		.prepare(
			`DELETE FROM user_group_members
			 WHERE user_id = ?1
			   AND group_id IN (SELECT id FROM user_groups WHERE workspace_id = ?2)
			   AND NOT EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id = ?2 AND user_id = ?1)`
		)
		.bind(userId, workspaceId);
}

// Direct project grants end with workspace membership, like group rows (PROJ-1226),
// so a removed member cannot regain project access on re-invite.
export function deleteDirectGrantsOfNonMember(
	db: D1Database,
	workspaceId: string,
	userId: string,
	options?: Readonly<{ gateOnChanges?: boolean }>
) {
	return db
		.prepare(
			`DELETE FROM project_access_grants
			 WHERE user_id = ?1
			   AND project_id IN (SELECT id FROM projects WHERE workspace_id = ?2)
			   AND NOT EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id = ?2 AND user_id = ?1)
			   ${options?.gateOnChanges ? "AND changes() > 0" : ""}`
		)
		.bind(userId, workspaceId);
}

// Workspace-scoped tokens only: a user-scoped token may serve other workspaces.
function deleteTokensOfNonMember(ctx: ServiceCtx, actor: Actor, userId: string) {
	const theirs = `SELECT id FROM api_tokens
		 WHERE user_id = ?1 AND workspace_id = ?2
		   AND NOT EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id = ?2 AND user_id = ?1)`;
	const remove = [
		`UPDATE agent_sessions SET token_id = NULL WHERE token_id IN (${theirs})`,
		`DELETE FROM api_tokens WHERE id IN (${theirs})`,
	].map((statement) => ctx.db.prepare(statement).bind(userId, ctx.workspaceId));
	const record = tokenActivityStatement(ctx.db, actor, "deleted", [
		`user_id = ? AND workspace_id = ?
		   AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = ? AND m.user_id = ?)`,
		userId,
		ctx.workspaceId,
		ctx.workspaceId,
		userId,
	]);
	return [record, ...remove];
}

const CONNECTORS_NOT_REVOKED =
	"The member was removed, but their connected apps for this workspace could not be disconnected. Remove them again to retry.";

export async function removeMember(ctx: ServiceCtx, targetUserId: string) {
	const idCheck = IdSchema.safeParse(targetUserId);
	if (!idCheck.success)
		throw new ValidationError({ formErrors: idCheck.error.flatten().formErrors, fieldErrors: {} });
	if (ctx.role !== "owner") throw new ForbiddenError();
	if (ctx.userId === targetUserId) {
		throw new ValidationError({ formErrors: ["Cannot remove yourself as owner"], fieldErrors: {} });
	}
	const orm = drizzle(ctx.db, { schema });
	const target = memberRow(ctx, targetUserId);
	const removal = orm
		.delete(schema.workspaceMembers)
		.where(and(target, keepsAnOwner(ctx, targetUserId)))
		.toSQL();
	const actor = await actorOf(ctx);
	const [ownerGuard, ...ownerParams] = keepsAnOwnerSql(ctx, targetUserId);
	const [, result] = await ctx.db.batch([
		memberActivityStatement(ctx.db, actor, {
			workspaceId: ctx.workspaceId,
			userId: targetUserId,
			action: "deleted",
			role: ["role"],
			from: [
				`FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND ${ownerGuard}`,
				ctx.workspaceId,
				targetUserId,
				...ownerParams,
			],
		}),
		ctx.db.prepare(removal.sql).bind(...removal.params),
		deleteGroupRowsOfNonMember(ctx.db, ctx.workspaceId, targetUserId),
		deleteDirectGrantsOfNonMember(ctx.db, ctx.workspaceId, targetUserId),
		...deleteTokensOfNonMember(ctx, actor, targetUserId),
	]);
	if (result.meta.changes === 0 && (await orm.$count(schema.workspaceMembers, target)) > 0) {
		throw new ConflictError(LAST_OWNER);
	}
	await revalidateRealtimeAccess(ctx);
	// PROJ-436: tombstone the removal so ensureUserProvisioned (ADMIN_EMAILS / AUTO_JOIN_ROLE /
	// WORKSPACE_DOMAIN_MAP) doesn't silently re-add this user once their provisioning cache
	// expires. Cleared when an owner re-invites them (inviteMember above).
	await orm
		.insert(schema.provisioningRemovals)
		.values({
			workspaceId: ctx.workspaceId,
			userId: targetUserId,
			removedAt: Math.floor(Date.now() / 1000),
		})
		.onConflictDoUpdate({
			target: [schema.provisioningRemovals.workspaceId, schema.provisioningRemovals.userId],
			set: { removedAt: Math.floor(Date.now() / 1000) },
		});
	try {
		await ctx.revokeUserConnectors?.(targetUserId, (grant) =>
			recordGrantActivity(ctx.db, actor, "deleted", {
				...grant,
				workspaceId: ctx.workspaceId,
				userId: targetUserId,
			})
		);
	} catch (err) {
		console.error("removeMember: revoking OAuth grants failed", { err: String(err) });
		throw new ConflictError(CONNECTORS_NOT_REVOKED);
	}
	return { ok: true };
}

export async function updateMemberRole(ctx: ServiceCtx, targetUserId: string, input: unknown) {
	if (ctx.role !== "owner") throw new ForbiddenError();
	const parsed = UpdateRoleSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const newRole = parsed.data.role;
	const orm = drizzle(ctx.db, { schema });
	const target = memberRow(ctx, targetUserId);
	const update = orm
		.update(schema.workspaceMembers)
		.set({ role: newRole })
		.where(and(target, newRole === "owner" ? undefined : keepsAnOwner(ctx, targetUserId)))
		.toSQL();
	const [ownerGuard, ...ownerParams] =
		newRole === "owner" ? (["1"] as Sql) : keepsAnOwnerSql(ctx, targetUserId);
	const [, result] = await ctx.db.batch([
		memberActivityStatement(ctx.db, await actorOf(ctx), {
			workspaceId: ctx.workspaceId,
			userId: targetUserId,
			action: "updated",
			role: ["json_object('from', role, 'to', ?)", newRole],
			from: [
				`FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND role != ? AND ${ownerGuard}`,
				ctx.workspaceId,
				targetUserId,
				newRole,
				...ownerParams,
			],
		}),
		ctx.db.prepare(update.sql).bind(...update.params),
	]);
	if (result.meta.changes === 0) {
		if ((await orm.$count(schema.workspaceMembers, target)) === 0) {
			throw new NotFoundError("Member not found");
		}
		throw new ConflictError(LAST_OWNER);
	}
	await revalidateRealtimeAccess(ctx);
	return { ok: true };
}

export async function updateMemberPermissions(
	ctx: ServiceCtx,
	targetUserId: string,
	input: unknown
) {
	refusePublicCaller(ctx);
	if (!isWorkspaceAdmin(ctx.role)) throw new ForbiddenError();
	const parsed = UpdateMemberPermissionsSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const orm = drizzle(ctx.db, { schema });
	const target = memberRow(ctx, targetUserId);
	const { canCreateProjects: allowed } = parsed.data;
	const update = orm
		.update(schema.workspaceMembers)
		.set({ canCreateProjects: allowed })
		.where(target)
		.toSQL();
	const [, result] = await ctx.db.batch([
		activityStatement(ctx.db, await actorOf(ctx), {
			workspaceId: ["?", ctx.workspaceId],
			entityType: "workspace",
			entityId: ["?", ctx.workspaceId],
			action: "updated",
			diff: [
				"json_object('userId', ?, 'canCreateProjects', json(?))",
				targetUserId,
				String(allowed),
			],
			from: [
				"FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND can_create_projects != ?",
				ctx.workspaceId,
				targetUserId,
				allowed ? 1 : 0,
			],
		}),
		ctx.db.prepare(update.sql).bind(...update.params),
	]);
	if (result.meta.changes === 0) throw new NotFoundError("Member not found");
	return { ok: true };
}

export async function createToken(ctx: ServiceCtx, input: unknown) {
	if (ctx.role === "member" || ctx.role === "viewer") throw new ForbiddenError();
	const parsed = CreateTokenSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { name, scopes, expiresInDays } = parsed.data;

	const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
	const token =
		"pk_" +
		Array.from(tokenBytes)
			.map((b) => b.toString(16).padStart(2, "0"))
			.join("");
	const hash = await sha256hex(token);

	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);
	const { maxTokenLifetimeDays } = await readCredentialLimits(ctx.db, ctx.workspaceId);
	const expiresAt = resolveTokenExpiry(
		expiresInDays === undefined ? undefined : now + expiresInDays * DAY_SECONDS,
		maxTokenLifetimeDays,
		"expiresInDays"
	);

	const orm = drizzle(ctx.db, { schema });
	const insert = orm
		.insert(schema.apiTokens)
		.values({
			id,
			workspaceId: ctx.workspaceId,
			userId: ctx.userId,
			name,
			tokenHash: hash,
			scopes,
			expiresAt,
			createdAt: now,
		})
		.toSQL();
	await ctx.db.batch([
		ctx.db.prepare(insert.sql).bind(...insert.params),
		tokenActivityStatement(ctx.db, await actorOf(ctx), "created", ["id = ?", id]),
	]);

	return { id, token, name, scopes, expiresAt };
}

export async function listTokens(ctx: ServiceCtx, enforceLapse = false) {
	if (ctx.role === "member" || ctx.role === "viewer") throw new ForbiddenError();
	const { credentialLapseDays } = await readCredentialLimits(ctx.db, ctx.workspaceId);
	const orm = drizzle(ctx.db, { schema });
	const rows = await orm
		.select({
			id: schema.apiTokens.id,
			name: schema.apiTokens.name,
			scopes: schema.apiTokens.scopes,
			lastUsedAt: schema.apiTokens.lastUsedAt,
			expiresAt: schema.apiTokens.expiresAt,
			createdAt: schema.apiTokens.createdAt,
			lastSignInAt: schema.users.lastSignInAt,
			ownerCreatedAt: schema.users.createdAt,
		})
		.from(schema.apiTokens)
		.leftJoin(schema.users, eq(schema.users.id, schema.apiTokens.userId))
		.where(eq(schema.apiTokens.workspaceId, ctx.workspaceId))
		.orderBy(desc(schema.apiTokens.createdAt));
	return rows.map(({ lastSignInAt, ownerCreatedAt, expiresAt, ...token }) => {
		const signedInAt = lastSignInAt ?? ownerCreatedAt;
		return {
			...token,
			expiresAt: expiresAt ?? token.createdAt + DEFAULT_TOKEN_LIFETIME_DAYS * DAY_SECONDS,
			// When the token stops working unless its owner signs in first.
			lapsesAt:
				enforceLapse && signedInAt !== null ? signedInAt + credentialLapseDays * DAY_SECONDS : null,
		};
	});
}

export async function revokeToken(ctx: ServiceCtx, tokenId: string) {
	if (ctx.role === "member" || ctx.role === "viewer") throw new ForbiddenError();
	// PROJ-923: agent_sessions.token_id is ON DELETE SET NULL, which D1 doesn't
	// guarantee (PROJ-407) — null it explicitly in the same batch.
	await ctx.db.batch([
		tokenActivityStatement(ctx.db, await actorOf(ctx), "deleted", [
			"id = ? AND workspace_id = ?",
			tokenId,
			ctx.workspaceId,
		]),
		ctx.db
			.prepare(
				`UPDATE agent_sessions SET token_id = NULL WHERE token_id IN (
				   SELECT id FROM api_tokens WHERE id = ? AND workspace_id = ?)`
			)
			.bind(tokenId, ctx.workspaceId),
		ctx.db
			.prepare("DELETE FROM api_tokens WHERE id = ? AND workspace_id = ?")
			.bind(tokenId, ctx.workspaceId),
	]);
	await revalidateRealtimeAccess(ctx);
	return { ok: true };
}

// PROJ-923: ?1 = workspace id. Children before parents.
const WS_PAGES = "SELECT id FROM wiki_pages WHERE workspace_id = ?1";
const WS_GROUPS = "SELECT id FROM user_groups WHERE workspace_id = ?1";
const WORKSPACE_CLEANUP_SQL: readonly string[] = [
	"DELETE FROM wiki_fts WHERE workspace_id = ?1",
	"DELETE FROM issues_fts WHERE workspace_id = ?1",
	"DELETE FROM issue_tags WHERE workspace_id = ?1",
	"DELETE FROM project_tags WHERE workspace_id = ?1",
	"DELETE FROM issue_assignees WHERE workspace_id = ?1",
	"DELETE FROM project_views WHERE workspace_id = ?1",
	"DELETE FROM share_tokens WHERE workspace_id = ?1",
	"DELETE FROM wiki_share_tokens WHERE workspace_id = ?1",
	`DELETE FROM wiki_revisions WHERE page_id IN (${WS_PAGES})`,
	"DELETE FROM wiki_drafts WHERE workspace_id = ?1",
	"DELETE FROM wiki_watchers WHERE workspace_id = ?1",
	"DELETE FROM wiki_notifications WHERE workspace_id = ?1",
	"DELETE FROM wiki_redirects WHERE workspace_id = ?1",
	"DELETE FROM wiki_links WHERE workspace_id = ?1",
	"DELETE FROM attachments WHERE workspace_id = ?1",
	"DELETE FROM wiki_pages WHERE workspace_id = ?1",
	"DELETE FROM agent_messages WHERE workspace_id = ?1",
	"DELETE FROM claim_conflicts WHERE workspace_id = ?1",
	"DELETE FROM issue_file_claims WHERE workspace_id = ?1",
	"DELETE FROM issue_leases WHERE workspace_id = ?1",
	"DELETE FROM wip_cap_denials WHERE workspace_id = ?1",
	"DELETE FROM issue_gate_rejections WHERE workspace_id = ?1",
	"DELETE FROM issue_links WHERE workspace_id = ?1",
	"DELETE FROM agent_sessions WHERE workspace_id = ?1",
	"DELETE FROM custom_field_values WHERE field_id IN (SELECT id FROM custom_field_definitions WHERE workspace_id = ?1)",
	"DELETE FROM custom_field_definitions WHERE workspace_id = ?1",
	"DELETE FROM feedback WHERE workspace_id = ?1",
	"DELETE FROM feedback_sources WHERE workspace_id = ?1",
	"DELETE FROM sprints WHERE workspace_id = ?1",
	`DELETE FROM user_group_members WHERE group_id IN (${WS_GROUPS})`,
	`DELETE FROM group_project_grants WHERE group_id IN (${WS_GROUPS})`,
	"DELETE FROM user_groups WHERE workspace_id = ?1",
	"DELETE FROM task_statuses WHERE workspace_id = ?1",
	"DELETE FROM task_types WHERE workspace_id = ?1",
	"DELETE FROM enabled_plugins WHERE workspace_id = ?1",
	"DELETE FROM activity WHERE workspace_id = ?1",
	"DELETE FROM api_tokens WHERE workspace_id = ?1",
	"DELETE FROM workspace_access_requests WHERE workspace_id = ?1",
	"DELETE FROM provisioning_removals WHERE workspace_id = ?1",
	"DELETE FROM rank_rebalances WHERE workspace_id = ?1",
	"DELETE FROM workspace_members WHERE workspace_id = ?1",
	"DELETE FROM workspaces WHERE id = ?1",
];

export async function deleteWorkspace(
	ctx: ServiceCtx,
	pathSlug: string,
	defaultWorkspaceSlug: string
): Promise<{ ok: true }> {
	if (ctx.role !== "owner") {
		throw new ForbiddenError("Only workspace owners can delete a workspace");
	}

	const orm = drizzle(ctx.db, { schema });
	const ws = await orm
		.select({ slug: schema.workspaces.slug })
		.from(schema.workspaces)
		.where(eq(schema.workspaces.id, ctx.workspaceId))
		.get();

	if (!ws) throw new NotFoundError("Workspace not found");

	// PROJ-437: ctx.workspaceId is resolved from the X-Workspace-Slug header (or Host
	// subdomain), not the URL's :slug — without this check a caller whose header names
	// workspace A but whose URL names workspace B would silently delete A instead of B.
	if (ws.slug !== pathSlug) {
		throw new NotFoundError("Workspace not found");
	}

	if (ws.slug === defaultWorkspaceSlug) {
		throw new ValidationError({
			formErrors: ["Cannot delete the default workspace"],
			fieldErrors: {},
		});
	}

	const projectCount = await orm.$count(
		schema.projects,
		eq(schema.projects.workspaceId, ctx.workspaceId)
	);

	if (projectCount > 0) {
		throw new ConflictError("Delete all projects before deleting the workspace");
	}

	const brand = await readBrand(ctx);
	// PROJ-923: every table hanging off the workspace is cleaned up explicitly — D1
	// doesn't guarantee the FK cascades (PROJ-407), and FTS mirrors / R2 objects have no
	// FK at all. Projects are already gone (checked above), so this is workspace-level
	// data only. Set-based, constant statement count, one atomic batch; R2 after commit.
	const r2Keys = (
		await ctx.db
			.prepare(
				"SELECT r2_key AS k FROM attachments WHERE workspace_id = ?1 AND kind = 'file' AND r2_key IS NOT NULL"
			)
			.bind(ctx.workspaceId)
			.all<{ k: string }>()
	).results.map((r) => r.k);
	await ctx.db.batch(WORKSPACE_CLEANUP_SQL.map((sql) => ctx.db.prepare(sql).bind(ctx.workspaceId)));
	await revalidateRealtimeAccess(ctx);
	for (let i = 0; i < r2Keys.length; i += 1000) {
		try {
			await ctx.r2.delete(r2Keys.slice(i, i + 1000));
		} catch (err) {
			console.error("deleteWorkspace: R2 cleanup failed", { err: String(err) });
		}
	}
	if (brand.logoR2Key) {
		try {
			await ctx.r2.delete(brand.logoR2Key);
		} catch {}
	}
	return { ok: true };
}

export async function getWorkspaceMcpInfo(
	_ctx: ServiceCtx,
	workspace: Readonly<{ id: string; slug: string }>,
	origin: string
): Promise<{
	mcpUrl: string;
	workspaceId: string;
	workspaceSlug: string;
	mcpAddCommandTemplate: string;
}> {
	const mcpUrl = `${origin}/mcp/${workspace.id}`;
	const mcpAddCommandTemplate = buildMcpAddCommand({
		workspaceSlug: workspace.slug,
		mcpUrl,
		token: "{{TOKEN}}",
	});
	return {
		mcpUrl,
		workspaceId: workspace.id,
		workspaceSlug: workspace.slug,
		mcpAddCommandTemplate,
	};
}

export interface WorkspaceBrandDto {
	displayName: string | null;
	accent: string | null;
	onAccent: string | null;
	fontFamily: string | null;
	fontUrl: string | null;
	logoUrl: string | null;
}

function requireBrandWrite(ctx: ServiceCtx): void {
	if (ctx.role !== "owner" && ctx.role !== "admin") throw new ForbiddenError();
}

async function readBrand(ctx: ServiceCtx): Promise<WorkspaceBrand> {
	const orm = drizzle(ctx.db, { schema });
	const row = await orm
		.select({ brand: schema.workspaces.brand })
		.from(schema.workspaces)
		.where(eq(schema.workspaces.id, ctx.workspaceId))
		.get();
	return row?.brand ?? {};
}

async function writeBrand(ctx: ServiceCtx, brand: WorkspaceBrand): Promise<void> {
	const orm = drizzle(ctx.db, { schema });
	await orm
		.update(schema.workspaces)
		.set({ brand })
		.where(eq(schema.workspaces.id, ctx.workspaceId));
}

function toBrandDto(brand: WorkspaceBrand, workspaceSlug: string): WorkspaceBrandDto {
	return {
		displayName: brand.displayName ?? null,
		accent: brand.accent ?? null,
		onAccent: brand.onAccent ?? null,
		fontFamily: brand.fontFamily ?? null,
		fontUrl: brand.fontUrl ?? null,
		logoUrl: brand.logoR2Key ? `/api/workspaces/${workspaceSlug}/brand/logo` : null,
	};
}

export async function getWorkspaceBrand(
	ctx: ServiceCtx,
	workspaceSlug: string
): Promise<WorkspaceBrandDto> {
	return toBrandDto(await readBrand(ctx), workspaceSlug);
}

export async function getWorkspaceBrandForShare(
	db: D1Database,
	workspaceId: string,
	workspaceSlug: string
): Promise<WorkspaceBrandDto> {
	const orm = drizzle(db, { schema });
	const row = await orm
		.select({ brand: schema.workspaces.brand })
		.from(schema.workspaces)
		.where(eq(schema.workspaces.id, workspaceId))
		.get();
	return toBrandDto(row?.brand ?? {}, workspaceSlug);
}

export async function getWorkspaceBrandLogoR2Key(
	db: D1Database,
	workspaceId: string
): Promise<string | null> {
	const orm = drizzle(db, { schema });
	const row = await orm
		.select({ brand: schema.workspaces.brand })
		.from(schema.workspaces)
		.where(eq(schema.workspaces.id, workspaceId))
		.get();
	return row?.brand?.logoR2Key ?? null;
}

const BRAND_FIELDS = ["displayName", "accent", "onAccent", "fontFamily", "fontUrl"] as const;

export async function updateWorkspaceBrand(
	ctx: ServiceCtx,
	workspaceSlug: string,
	input: unknown
): Promise<WorkspaceBrandDto> {
	requireBrandWrite(ctx);
	const parsed = UpdateWorkspaceBrandSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());

	const current = await readBrand(ctx);
	const next: WorkspaceBrand = { ...current };
	for (const key of BRAND_FIELDS) {
		if (!(key in parsed.data)) continue;
		const value = parsed.data[key];
		if (value === null || value === undefined) delete next[key];
		else next[key] = value;
	}

	await writeBrand(ctx, next);
	return toBrandDto(next, workspaceSlug);
}

const MAX_LOGO_SIZE = 2 * 1024 * 1024;
const ALLOWED_LOGO_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

export async function uploadWorkspaceLogo(
	ctx: ServiceCtx,
	file: Readonly<{ size: number; type: string; arrayBuffer: () => Promise<ArrayBuffer> }>
): Promise<{ ok: true }> {
	requireBrandWrite(ctx);
	if (file.size > MAX_LOGO_SIZE) throw new PayloadTooLargeError("Logo too large (max 2 MB)");
	const contentType = file.type || "";
	if (!ALLOWED_LOGO_TYPES.has(contentType)) {
		throw new UnsupportedMediaTypeError("Logo must be PNG, JPEG or WebP");
	}

	const current = await readBrand(ctx);
	const r2Key = `${ctx.workspaceId}/brand-logo/${crypto.randomUUID()}`;
	await ctx.r2.put(r2Key, await file.arrayBuffer(), { httpMetadata: { contentType } });

	try {
		await writeBrand(ctx, { ...current, logoR2Key: r2Key });
	} catch (e) {
		await ctx.r2.delete(r2Key);
		throw e;
	}
	if (current.logoR2Key) {
		try {
			await ctx.r2.delete(current.logoR2Key);
		} catch {}
	}

	return { ok: true };
}

export async function deleteWorkspaceLogo(ctx: ServiceCtx): Promise<{ ok: true }> {
	requireBrandWrite(ctx);
	const current = await readBrand(ctx);
	if (current.logoR2Key) {
		const next = { ...current };
		delete next.logoR2Key;
		await writeBrand(ctx, next);
		await ctx.r2.delete(current.logoR2Key);
	}
	return { ok: true };
}

function ownsLogoKey(workspaceId: string, r2Key: string): boolean {
	return r2Key.startsWith(`${workspaceId}/brand-logo/`);
}

export async function getWorkspaceLogoObject(ctx: ServiceCtx): Promise<R2ObjectBody | null> {
	const current = await readBrand(ctx);
	if (!current.logoR2Key || !ownsLogoKey(ctx.workspaceId, current.logoR2Key)) return null;
	return ctx.r2.get(current.logoR2Key);
}
