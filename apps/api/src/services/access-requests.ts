import { drizzle, schema } from "@projektor/db";
import { and, asc, eq } from "drizzle-orm";
import { refusePublicCaller } from "../auth/public-viewer";
import {
	ApproveAccessRequestSchema,
	ListAccessRequestsSchema,
	RejectAccessRequestSchema,
	RequestWorkspaceAccessSchema,
} from "../schemas/workspaces";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import type { ServiceCtx } from "./types";
import { deleteGroupRowsOfNonMember } from "./workspaces";

const ALREADY_PENDING = "Access request already pending";
const NO_LONGER_PENDING = "Access request is no longer pending";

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

	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);
	try {
		await orm.insert(schema.workspaceAccessRequests).values({
			id,
			workspaceId: ws.id,
			userId: ctx.userId,
			status: "pending",
			message: normalizedMessage,
			createdAt: now,
		});
	} catch (err) {
		if (isUniqueConstraintError(err)) throw new ConflictError(ALREADY_PENDING);
		throw err;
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
 */
export async function listAccessRequests(ctx: ServiceCtx, input: unknown = {}) {
	refusePublicCaller(ctx);
	if (ctx.role !== "owner") {
		throw new ForbiddenError("Only workspace owners can view access requests");
	}
	const parsed = ListAccessRequestsSchema.safeParse(input ?? {});
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { status } = parsed.data;

	const orm = drizzle(ctx.db, { schema });
	return orm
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
		})
		.from(schema.workspaceAccessRequests)
		.innerJoin(schema.users, eq(schema.users.id, schema.workspaceAccessRequests.userId))
		.where(
			and(
				eq(schema.workspaceAccessRequests.workspaceId, ctx.workspaceId),
				eq(schema.workspaceAccessRequests.status, status)
			)
		)
		.orderBy(asc(schema.workspaceAccessRequests.createdAt));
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
			 SET status = 'approved', reviewed_by = ?1, reviewed_at = ?2, assigned_role = ?3
			 WHERE id = ?4 AND workspace_id = ?5 AND status = 'pending'`
		)
		.bind(ctx.userId, now, role, id, ctx.workspaceId)
		.run();
	if (updated.meta.changes === 0) throw new ConflictError(NO_LONGER_PENDING);

	await ctx.db.batch([
		deleteGroupRowsOfNonMember(ctx.db, ctx.workspaceId, req.userId),
		ctx.db
			.prepare(
				`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)
				 ON CONFLICT (workspace_id, user_id) DO NOTHING`
			)
			.bind(ctx.workspaceId, req.userId, role, now),
		ctx.db
			.prepare("DELETE FROM provisioning_removals WHERE workspace_id = ? AND user_id = ?")
			.bind(ctx.workspaceId, req.userId),
	]);

	return {
		id,
		workspaceId: ctx.workspaceId,
		userId: req.userId,
		status: "approved" as const,
		role,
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
