import { drizzle, schema } from "@projektor/db";
import { and, asc, eq, gt, or } from "drizzle-orm";
import { refusePublicCaller } from "../auth/public-viewer";
import {
	ApproveAccessRequestSchema,
	ListAccessRequestsSchema,
	RejectAccessRequestSchema,
	RequestWorkspaceAccessSchema,
} from "../schemas/workspaces";
import { recordActivity } from "./activity";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import type { ServiceCtx } from "./types";

const ALREADY_PENDING = "Access request already pending";
const NO_LONGER_PENDING = "Access request is no longer pending";

/**
 * A rejected requester must wait this long after the latest rejection before
 * submitting another request to the same workspace. The clock restarts on every
 * rejection, so an immediate re-request is refused. Owners can still invite the
 * person directly.
 */
export const ACCESS_REQUEST_REJECTION_COOLDOWN_SECONDS = 24 * 60 * 60;

// Calls only arrive after ListAccessRequestsSchema has validated the `<created_at>:<id>` shape.
function parseAccessRequestCursor(cursor: string): { createdAt: number; id: string } {
	const sep = cursor.indexOf(":");
	return { createdAt: Number(cursor.slice(0, sep)), id: cursor.slice(sep + 1) };
}

function isUniqueConstraintError(err: unknown): boolean {
	return err instanceof Error && /UNIQUE constraint failed/i.test(err.message);
}

/**
 * Submit an explicit access request for a target workspace by slug.
 * Never grants membership; refuses anonymous public visitors and workspace-confined credentials.
 */
export async function requestWorkspaceAccess(ctx: ServiceCtx, input: unknown) {
	refusePublicCaller(ctx);
	if (ctx.tokenWorkspaceId) {
		throw new ForbiddenError("This credential is confined to one workspace");
	}
	const parsed = RequestWorkspaceAccessSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { workspaceSlug, message } = parsed.data;
	const normalizedMessage = message && message.length > 0 ? message : null;

	const orm = drizzle(ctx.db, { schema });
	const ws = await orm
		.select({ id: schema.workspaces.id, slug: schema.workspaces.slug })
		.from(schema.workspaces)
		.where(eq(schema.workspaces.slug, workspaceSlug))
		.get();
	if (!ws) throw new NotFoundError("Workspace not found");

	const existingMember = await orm
		.select({ workspaceId: schema.workspaceMembers.workspaceId })
		.from(schema.workspaceMembers)
		.where(
			and(
				eq(schema.workspaceMembers.workspaceId, ws.id),
				eq(schema.workspaceMembers.userId, ctx.userId)
			)
		)
		.get();
	if (existingMember) throw new ConflictError("Already a member of this workspace");

	const existingPending = await orm
		.select({ id: schema.workspaceAccessRequests.id })
		.from(schema.workspaceAccessRequests)
		.where(
			and(
				eq(schema.workspaceAccessRequests.workspaceId, ws.id),
				eq(schema.workspaceAccessRequests.userId, ctx.userId),
				eq(schema.workspaceAccessRequests.status, "pending")
			)
		)
		.get();
	if (existingPending) throw new ConflictError(ALREADY_PENDING);

	const now = Math.floor(Date.now() / 1000);
	const lastRejected = await ctx.db
		.prepare(
			`SELECT COALESCE(MAX(COALESCE(reviewed_at, created_at)), 0) AS last_rejected_at
			 FROM workspace_access_requests
			 WHERE workspace_id = ?1 AND user_id = ?2 AND status = 'rejected'`
		)
		.bind(ws.id, ctx.userId)
		.first<{ last_rejected_at: number }>();
	const retryAt = (lastRejected?.last_rejected_at ?? 0) + ACCESS_REQUEST_REJECTION_COOLDOWN_SECONDS;
	if (now < retryAt) {
		throw new ConflictError(
			`Access request was rejected recently; try again after ${new Date(retryAt * 1000).toISOString()}`,
			{ retryAt, retryAfterSeconds: retryAt - now }
		);
	}

	const id = crypto.randomUUID();
	let inserted: D1Result;
	try {
		inserted = await ctx.db
			.prepare(
				`INSERT INTO workspace_access_requests (id, workspace_id, user_id, status, message, created_at)
				 SELECT ?1, ?2, ?3, 'pending', ?4, ?5
				 WHERE NOT EXISTS (
				   SELECT 1 FROM workspace_members WHERE workspace_id = ?2 AND user_id = ?3
				 )`
			)
			.bind(id, ws.id, ctx.userId, normalizedMessage, now)
			.run();
	} catch (err) {
		if (isUniqueConstraintError(err)) throw new ConflictError(ALREADY_PENDING);
		throw err;
	}
	if (inserted.meta.changes === 0) {
		throw new ConflictError("Already a member of this workspace");
	}

	return {
		id,
		workspaceId: ws.id,
		workspaceSlug: ws.slug,
		userId: ctx.userId,
		status: "pending" as const,
		message: normalizedMessage,
		createdAt: now,
	};
}

/**
 * List access requests for the current workspace. Owner-only and strictly scoped to ctx.workspaceId.
 * Defaults to pending requests so resolved requests drop out of the review queue.
 * Paged oldest-first; each row carries `previouslyRemovedAt` when the requester was
 * explicitly removed from this workspace before, so owners can see that history.
 */
export async function listAccessRequests(ctx: ServiceCtx, input: unknown = {}) {
	refusePublicCaller(ctx);
	if (ctx.role !== "owner") {
		throw new ForbiddenError("Only workspace owners can view access requests");
	}
	const parsed = ListAccessRequestsSchema.safeParse(input ?? {});
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { status, cursor, limit } = parsed.data;

	const parsedCursor = cursor === undefined ? null : parseAccessRequestCursor(cursor);
	const cursorFilter = parsedCursor
		? or(
				gt(schema.workspaceAccessRequests.createdAt, parsedCursor.createdAt),
				and(
					eq(schema.workspaceAccessRequests.createdAt, parsedCursor.createdAt),
					gt(schema.workspaceAccessRequests.id, parsedCursor.id)
				)
			)
		: undefined;

	const orm = drizzle(ctx.db, { schema });
	const rows = await orm
		.select({
			id: schema.workspaceAccessRequests.id,
			workspaceId: schema.workspaceAccessRequests.workspaceId,
			userId: schema.workspaceAccessRequests.userId,
			email: schema.users.email,
			name: schema.users.name,
			avatarUrl: schema.users.avatarUrl,
			status: schema.workspaceAccessRequests.status,
			message: schema.workspaceAccessRequests.message,
			createdAt: schema.workspaceAccessRequests.createdAt,
			reviewedBy: schema.workspaceAccessRequests.reviewedBy,
			reviewedAt: schema.workspaceAccessRequests.reviewedAt,
			assignedRole: schema.workspaceAccessRequests.assignedRole,
			previouslyRemovedAt: schema.provisioningRemovals.removedAt,
		})
		.from(schema.workspaceAccessRequests)
		.innerJoin(schema.users, eq(schema.users.id, schema.workspaceAccessRequests.userId))
		.leftJoin(
			schema.provisioningRemovals,
			and(
				eq(schema.provisioningRemovals.workspaceId, schema.workspaceAccessRequests.workspaceId),
				eq(schema.provisioningRemovals.userId, schema.workspaceAccessRequests.userId)
			)
		)
		.where(
			and(
				eq(schema.workspaceAccessRequests.workspaceId, ctx.workspaceId),
				eq(schema.workspaceAccessRequests.status, status),
				cursorFilter
			)
		)
		.orderBy(asc(schema.workspaceAccessRequests.createdAt), asc(schema.workspaceAccessRequests.id))
		.limit(limit + 1);

	const hasMore = rows.length > limit;
	const items = hasMore ? rows.slice(0, limit) : rows;
	const last = items[items.length - 1];
	const nextCursor = hasMore && last ? `${last.createdAt}:${last.id}` : null;
	return { items, nextCursor };
}

/**
 * Approve a pending access request in the current workspace and add the requester as a member.
 * Owner-only; clears any stale group rows and removal tombstone for this workspace.
 */
export async function approveAccessRequest(ctx: ServiceCtx, input: unknown) {
	refusePublicCaller(ctx);
	if (ctx.role !== "owner") {
		throw new ForbiddenError("Only workspace owners can approve access requests");
	}
	const parsed = ApproveAccessRequestSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { id, role } = parsed.data;

	const orm = drizzle(ctx.db, { schema });
	const req = await orm
		.select({
			id: schema.workspaceAccessRequests.id,
			userId: schema.workspaceAccessRequests.userId,
			status: schema.workspaceAccessRequests.status,
			previouslyRemovedAt: schema.provisioningRemovals.removedAt,
		})
		.from(schema.workspaceAccessRequests)
		.leftJoin(
			schema.provisioningRemovals,
			and(
				eq(schema.provisioningRemovals.workspaceId, schema.workspaceAccessRequests.workspaceId),
				eq(schema.provisioningRemovals.userId, schema.workspaceAccessRequests.userId)
			)
		)
		.where(
			and(
				eq(schema.workspaceAccessRequests.id, id),
				eq(schema.workspaceAccessRequests.workspaceId, ctx.workspaceId)
			)
		)
		.get();
	if (!req) throw new NotFoundError("Access request not found");
	if (req.status !== "pending") throw new ConflictError(NO_LONGER_PENDING);

	const now = Math.floor(Date.now() / 1000);
	// Execute decision + membership changes in a single atomic D1 batch.
	// - Statement 1 records the actual role: if the user already became a member while
	//   pending, preserve their existing role instead of recording a role change that
	//   ON CONFLICT DO NOTHING will not apply.
	// - Statements 2–3 gate on changes() > 0 so a lost race (0 rows updated by statement 1)
	//   or a pre-existing membership (0 rows inserted by statement 2) never creates a
	//   membership or wipes active group rows.
	const [updateResult, , , , memberResult] = await ctx.db.batch([
		ctx.db
			.prepare(
				`UPDATE workspace_access_requests
				 SET status = 'approved',
				     reviewed_by = ?1,
				     reviewed_at = ?2,
				     assigned_role = COALESCE(
				       (SELECT role FROM workspace_members WHERE workspace_id = ?5 AND user_id = ?6),
				       ?3
				     )
				 WHERE id = ?4 AND workspace_id = ?5 AND status = 'pending'`
			)
			.bind(ctx.userId, now, role, id, ctx.workspaceId, req.userId),
		ctx.db
			.prepare(
				`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
				 SELECT ?1, ?2, ?3, ?4
				 WHERE changes() > 0
				 ON CONFLICT (workspace_id, user_id) DO NOTHING`
			)
			.bind(ctx.workspaceId, req.userId, role, now),
		ctx.db
			.prepare(
				`DELETE FROM user_group_members
				 WHERE user_id = ?1
				   AND group_id IN (SELECT id FROM user_groups WHERE workspace_id = ?2)
				   AND changes() > 0`
			)
			.bind(req.userId, ctx.workspaceId),
		ctx.db
			.prepare(
				`DELETE FROM provisioning_removals
				 WHERE workspace_id = ?1
				   AND user_id = ?2
				   AND EXISTS (
				     SELECT 1 FROM workspace_members WHERE workspace_id = ?1 AND user_id = ?2
				   )`
			)
			.bind(ctx.workspaceId, req.userId),
		ctx.db
			.prepare("SELECT role FROM workspace_members WHERE workspace_id = ?1 AND user_id = ?2")
			.bind(ctx.workspaceId, req.userId),
	]);
	if (updateResult.meta.changes === 0) throw new ConflictError(NO_LONGER_PENDING);

	const actualRole =
		(memberResult.results as Array<{ role: "owner" | "admin" | "member" | "viewer" }>)[0]?.role ??
		role;

	// Record the approval in the workspace activity log (actorId is the reviewer and
	// createdAt is when it happened). A prior removal is carried into the diff so
	// deleting the removal tombstone above never silently erases that history.
	await recordActivity(ctx, {
		entityType: "workspace",
		entityId: ctx.workspaceId,
		action: "updated",
		diff: {
			addedMember: req.userId,
			role: actualRole,
			via: "access_request",
			requestId: id,
			...(req.previouslyRemovedAt != null ? { previouslyRemovedAt: req.previouslyRemovedAt } : {}),
		},
	});

	return {
		id,
		workspaceId: ctx.workspaceId,
		userId: req.userId,
		status: "approved" as const,
		role: actualRole,
		reviewedBy: ctx.userId,
		reviewedAt: now,
	};
}

/**
 * Reject a pending access request in the current workspace without granting membership.
 * Owner-only; removes the request from the pending queue.
 */
export async function rejectAccessRequest(ctx: ServiceCtx, input: unknown) {
	refusePublicCaller(ctx);
	if (ctx.role !== "owner") {
		throw new ForbiddenError("Only workspace owners can reject access requests");
	}
	const parsed = RejectAccessRequestSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { id } = parsed.data;

	const orm = drizzle(ctx.db, { schema });
	const req = await orm
		.select({
			id: schema.workspaceAccessRequests.id,
			userId: schema.workspaceAccessRequests.userId,
			status: schema.workspaceAccessRequests.status,
		})
		.from(schema.workspaceAccessRequests)
		.where(
			and(
				eq(schema.workspaceAccessRequests.id, id),
				eq(schema.workspaceAccessRequests.workspaceId, ctx.workspaceId)
			)
		)
		.get();
	if (!req) throw new NotFoundError("Access request not found");
	if (req.status !== "pending") throw new ConflictError(NO_LONGER_PENDING);

	const now = Math.floor(Date.now() / 1000);
	const updated = await ctx.db
		.prepare(
			`UPDATE workspace_access_requests
			 SET status = 'rejected', reviewed_by = ?1, reviewed_at = ?2
			 WHERE id = ?3 AND workspace_id = ?4 AND status = 'pending'`
		)
		.bind(ctx.userId, now, id, ctx.workspaceId)
		.run();
	if (updated.meta.changes === 0) throw new ConflictError(NO_LONGER_PENDING);

	return {
		id,
		workspaceId: ctx.workspaceId,
		userId: req.userId,
		status: "rejected" as const,
		reviewedBy: ctx.userId,
		reviewedAt: now,
	};
}
