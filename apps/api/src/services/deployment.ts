import { z } from "zod";
import { type Actor, memberActivityStatement, whenNotMember } from "./activity";
import { isDeploymentAdmin } from "./deployment-admins";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { normalizeEmail } from "./user-emails";
import { deleteDirectGrantsOfNonMember, deleteGroupRowsOfNonMember } from "./workspaces";

export interface DeploymentCtx {
	db: D1Database;
	env: Parameters<typeof isDeploymentAdmin>[0];
	userId: string;
	email: string;
}

const PAGE_SIZE = 50;

const AddSchema = z.object({ email: z.string().trim().max(320).includes("@") });

// Bound to the actor's address. Every change carries it, so that someone removed a moment
// ago changes nothing.
const ACTOR_IS_ADMIN = "EXISTS (SELECT 1 FROM deployment_admins WHERE email = ?)";

async function requireAdmin(ctx: DeploymentCtx) {
	if (!(await isDeploymentAdmin(ctx.env, ctx.email))) {
		throw new ForbiddenError("You are not a deployment administrator");
	}
}

function activityInsert(
	ctx: DeploymentCtx,
	action: "admin_added" | "admin_removed",
	target: string,
	where: string,
	...params: unknown[]
) {
	return ctx.db
		.prepare(
			`INSERT INTO deployment_activity (created_at, actor_id, actor_email, action, target_email)
			 SELECT unixepoch(), ?, ?, ?, ? WHERE ${where}`
		)
		.bind(ctx.userId, ctx.email, action, target, ...params);
}

export async function getDeploymentOverview(ctx: DeploymentCtx) {
	await requireAdmin(ctx);
	const [admins, workspaces, owners] = await ctx.db.batch<Record<string, unknown>>([
		ctx.db.prepare(
			`SELECT a.email, a.added_at AS addedAt, a.added_by AS addedBy,
			        EXISTS (SELECT 1 FROM users u WHERE lower(u.email) = lower(a.email)
			                AND u.last_sign_in_at IS NOT NULL) AS signedIn
			 FROM deployment_admins a ORDER BY a.email`
		),
		ctx.db
			.prepare(
				`SELECT w.id, w.name, w.slug, m.role AS yourRole FROM workspaces w
				 LEFT JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = ?
				 ORDER BY w.name, w.slug`
			)
			.bind(ctx.userId),
		ctx.db.prepare(
			`SELECT m.workspace_id AS workspaceId, u.email FROM workspace_members m
			 JOIN users u ON u.id = m.user_id WHERE m.role = 'owner' ORDER BY u.email`
		),
	]);
	const me = normalizeEmail(ctx.email);
	return {
		administrators: (
			admins.results as Array<{
				email: string;
				addedAt: number;
				addedBy: string | null;
				signedIn: number;
			}>
		).map((a) => ({ ...a, signedIn: !!a.signedIn, isYou: normalizeEmail(a.email) === me })),
		workspaces: (
			workspaces.results as Array<{
				id: string;
				name: string;
				slug: string;
				yourRole: string | null;
			}>
		).map((w) => ({
			...w,
			owners: (owners.results as Array<{ workspaceId: string; email: string }>)
				.filter((o) => o.workspaceId === w.id)
				.map((o) => o.email),
		})),
	};
}

export async function listDeploymentActivity(ctx: DeploymentCtx, before?: string) {
	await requireAdmin(ctx);
	const cursor = Number(before) || Number.MAX_SAFE_INTEGER;
	const { results } = await ctx.db
		.prepare(
			`SELECT id, created_at AS createdAt, actor_email AS actorEmail, action,
			        target_email AS targetEmail, workspace_slug AS workspaceSlug
			 FROM deployment_activity WHERE id < ? ORDER BY id DESC LIMIT ?`
		)
		.bind(cursor, PAGE_SIZE + 1)
		.all<{ id: number }>();
	const items = results.slice(0, PAGE_SIZE);
	return { items, nextCursor: results.length > PAGE_SIZE ? (items.at(-1)?.id ?? null) : null };
}

export async function addAdministrator(ctx: DeploymentCtx, input: unknown) {
	await requireAdmin(ctx);
	const parsed = AddSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const email = normalizeEmail(parsed.data.email);
	const where = `${ACTOR_IS_ADMIN} AND NOT EXISTS (SELECT 1 FROM deployment_admins WHERE email = ?)`;
	await ctx.db.batch([
		activityInsert(ctx, "admin_added", email, where, ctx.email, email),
		ctx.db
			.prepare(
				`INSERT INTO deployment_admins (email, added_at, added_by)
				 SELECT ?, unixepoch(), ? WHERE ${where}`
			)
			.bind(email, ctx.email, ctx.email, email),
	]);
	await requireAdmin(ctx);
	return { ok: true };
}

export async function removeAdministrator(ctx: DeploymentCtx, address: string) {
	await requireAdmin(ctx);
	const email = normalizeEmail(address);
	const self = email === normalizeEmail(ctx.email) ? 1 : 0;
	// Another administrator has to remain; for your own removal, one who has signed in, so
	// that a mistyped address can't be all that is left.
	const where = `${ACTOR_IS_ADMIN}
		AND EXISTS (SELECT 1 FROM deployment_admins WHERE email = ?)
		AND EXISTS (SELECT 1 FROM deployment_admins a WHERE a.email != ?
			AND (? = 0 OR EXISTS (SELECT 1 FROM users u
				WHERE lower(u.email) = lower(a.email) AND u.last_sign_in_at IS NOT NULL)))`;
	const params = [ctx.email, email, email, self];
	const [, removed] = await ctx.db.batch([
		activityInsert(ctx, "admin_removed", email, where, ...params),
		ctx.db
			.prepare(`DELETE FROM deployment_admins WHERE email = ? AND ${where}`)
			.bind(email, ...params),
	]);
	if (removed.meta.changes > 0) return { ok: true };

	if (self) {
		const others = await ctx.db
			.prepare("SELECT COUNT(*) AS n FROM deployment_admins WHERE email != ?")
			.bind(email)
			.first<{ n: number }>();
		await requireAdmin(ctx);
		throw new ConflictError(
			others?.n
				? "Another administrator has to sign in before you can remove yourself"
				: "You are the last administrator"
		);
	}
	await requireAdmin(ctx);
	return { ok: true };
}

export async function takeOwnership(ctx: DeploymentCtx, workspaceId: string) {
	await requireAdmin(ctx);
	const workspace = await ctx.db
		.prepare("SELECT slug FROM workspaces WHERE id = ?")
		.bind(workspaceId)
		.first<{ slug: string }>();
	if (!workspace) throw new NotFoundError("Workspace not found");

	const { db, userId } = ctx;
	// Only a browser session reaches this.
	const actor: Actor = { userId, authorKind: "human", agentName: null };
	const notOwner = `NOT EXISTS (SELECT 1 FROM workspace_members
		WHERE workspace_id = ? AND user_id = ? AND role = 'owner')`;
	const [notMember, ...notMemberParams] = whenNotMember(workspaceId, userId);
	await db.batch([
		db
			.prepare(
				`INSERT INTO deployment_activity
				   (created_at, actor_id, actor_email, action, workspace_id, workspace_slug)
				 SELECT unixepoch(), ?, ?, 'ownership_taken', ?, ?
				 WHERE ${ACTOR_IS_ADMIN} AND ${notOwner}`
			)
			.bind(userId, ctx.email, workspaceId, workspace.slug, ctx.email, workspaceId, userId),
		db
			.prepare(
				`DELETE FROM provisioning_removals WHERE workspace_id = ?
				 AND user_id IN (SELECT id FROM users WHERE lower(email) = lower(?))
				 AND ${ACTOR_IS_ADMIN} AND ${notOwner}`
			)
			.bind(workspaceId, ctx.email, ctx.email, workspaceId, userId),
		// Both only delete for someone who isn't a member: a current member keeps their access.
		deleteGroupRowsOfNonMember(db, workspaceId, userId),
		deleteDirectGrantsOfNonMember(db, workspaceId, userId),
		memberActivityStatement(db, actor, {
			workspaceId,
			userId,
			action: "created",
			role: ["'owner'"],
			reason: "ownership_taken",
			from: [`${notMember} AND ${ACTOR_IS_ADMIN}`, ...notMemberParams, ctx.email],
		}),
		memberActivityStatement(db, actor, {
			workspaceId,
			userId,
			action: "updated",
			role: ["json_object('from', role, 'to', 'owner')"],
			reason: "ownership_taken",
			from: [
				`FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND role != 'owner'
				 AND ${ACTOR_IS_ADMIN}`,
				workspaceId,
				userId,
				ctx.email,
			],
		}),
		db
			.prepare(
				`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
				 SELECT ?, ?, 'owner', unixepoch() WHERE ${ACTOR_IS_ADMIN}
				 ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = 'owner'`
			)
			.bind(workspaceId, userId, ctx.email),
	]);
	await requireAdmin(ctx);
	return { ok: true };
}
