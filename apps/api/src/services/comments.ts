import { drizzle, schema } from "@projektor/db";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import {
	AddCommentSchema,
	DeleteCommentSchema,
	ListCommentsSchema,
	UpdateCommentSchema,
} from "../schemas/comments";
import { type AccessMode, assertProjectAccess } from "./access";
import { type ActionAttribution, resolveActionAttribution } from "./attribution";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { resolveIssueIdParam } from "./issue-ref";
import { broadcastWorkspaceEvent } from "./realtime";
import type { ServiceCtx } from "./types";

interface CommentRow {
	id: string;
	/** Present only when an agent session wrote the comment. */
	agent_session_id?: string;
	/** Immutable snapshot of the acting agent session or shareable token label, when present. */
	agent_name?: string;
	body: string;
	created_at: number;
	updated_at: number;
	author_id: string;
	author_name: string;
	author_email: string;
	author_kind: "human" | "agent" | null;
}

// PROJ-311: a comment is reachable only if its issue's project is visible to the
// user (owner/admin bypass). Throw the issue-not-found error to avoid leaking that
// an issue exists in a project the user was never granted.
async function assertIssueAccess(
	ctx: ServiceCtx,
	issueId: string,
	mode: AccessMode
): Promise<string> {
	const orm = drizzle(ctx.db, { schema });
	const issue = await orm
		.select({ projectId: schema.issues.projectId })
		.from(schema.issues)
		.where(and(eq(schema.issues.id, issueId), eq(schema.issues.workspaceId, ctx.workspaceId)))
		.get();
	if (!issue) throw new NotFoundError("Issue not found");
	await assertProjectAccess(ctx, issue.projectId, mode, {
		notFoundMessage: "Issue not found",
		projectLoadedFromWorkspaceRow: true,
	});
	return issue.projectId;
}

export async function listComments(
	ctx: ServiceCtx,
	input: unknown,
	options: Readonly<{ tail?: number }> = {}
): Promise<CommentRow[]> {
	const parsed = ListCommentsSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const issueId = await resolveIssueIdParam(ctx, parsed.data.issueId);

	await assertIssueAccess(ctx, issueId, "read");

	const orm = drizzle(ctx.db, { schema });
	const query = orm
		.select({
			id: schema.issueComments.id,
			body: schema.issueComments.body,
			// eslint-disable-next-line camelcase
			created_at: schema.issueComments.createdAt,
			// eslint-disable-next-line camelcase
			updated_at: schema.issueComments.updatedAt,
			// eslint-disable-next-line camelcase
			author_id: schema.users.id,
			// eslint-disable-next-line camelcase
			author_name: schema.users.name,
			// eslint-disable-next-line camelcase
			author_email: schema.users.email,
			// eslint-disable-next-line camelcase
			author_kind: schema.issueComments.authorKind,
			// eslint-disable-next-line camelcase
			agent_session_id: schema.issueComments.agentSessionId,
			// eslint-disable-next-line camelcase
			agent_name: schema.issueComments.agentName,
		})
		.from(schema.issueComments)
		.innerJoin(schema.users, eq(schema.issueComments.authorId, schema.users.id))
		.where(eq(schema.issueComments.issueId, issueId));
	// rowid breaks same-second ties in insertion order, so the order is stable across calls —
	// MCP list_comments pages by offset (PROJ-1053). `options.tail` is internal (the MCP
	// comments resource): reverse that same order and fetch at most `tail` newest rows from
	// SQL, still returned oldest-first. The public list_comments tool pages the whole thread
	// by offset and never sets it, so its behavior is unchanged.
	const rows =
		options.tail === undefined
			? await query.orderBy(asc(schema.issueComments.createdAt), sql`${schema.issueComments}.rowid`)
			: (
					await query
						.orderBy(desc(schema.issueComments.createdAt), sql`${schema.issueComments}.rowid DESC`)
						.limit(options.tail)
				).reverse();

	// Most comments have no session or agent label; omit null keys instead of sending nulls per row.
	return rows.map(({ agent_session_id, agent_name, ...row }) => ({
		...row,
		...(agent_session_id ? { agent_session_id } : {}),
		...(agent_name ? { agent_name } : {}),
	}));
}

export async function addComment(ctx: ServiceCtx, input: unknown): Promise<{ id: string }> {
	const parsed = AddCommentSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { body, agentSessionId } = parsed.data;
	const issueId = await resolveIssueIdParam(ctx, parsed.data.issueId);

	const projectId = await assertIssueAccess(ctx, issueId, "edit");
	const attribution = await resolveActionAttribution(ctx, agentSessionId);

	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);
	const orm = drizzle(ctx.db, { schema });

	await buildAddCommentInsertStatement(ctx, orm, { id, issueId, body, now, attribution }).run();

	await broadcastWorkspaceEvent(ctx, {
		type: "comment.created",
		projectId,
		data: { id, issueId, authorId: ctx.userId },
	});

	return { id };
}

// PROJ-870: build (without executing) the comment INSERT, for a caller that has already
// validated issue visibility/permissions itself (e.g. updateIssue, recording a completion
// report) and wants to fold this insert into its own ctx.db.batch() instead of paying for
// addComment's separate assertIssueAccess re-check and its own round trip. addComment
// runs the same statement, so the row shape (incl. attribution) has one source of truth.
export function buildAddCommentInsertStatement(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	opts: Readonly<{
		id: string;
		issueId: string;
		body: string;
		now: number;
		attribution: ActionAttribution;
	}>
) {
	const query = orm
		.insert(schema.issueComments)
		.values({
			id: opts.id,
			issueId: opts.issueId,
			authorId: ctx.userId,
			body: opts.body,
			createdAt: opts.now,
			updatedAt: opts.now,
			// PROJ-328: stamped from the authenticated principal type, not a caller-supplied
			// field — see ServiceCtx.authKind.
			authorKind: opts.attribution.authorKind,
			agentSessionId: opts.attribution.agentSessionId,
			agentName: opts.attribution.agentName,
		})
		.toSQL();
	return ctx.db.prepare(query.sql).bind(...query.params);
}

export async function updateComment(ctx: ServiceCtx, input: unknown): Promise<{ ok: true }> {
	const parsed = UpdateCommentSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { commentId, body } = parsed.data;
	const issueId = await resolveIssueIdParam(ctx, parsed.data.issueId);

	const projectId = await assertIssueAccess(ctx, issueId, "edit");

	const orm = drizzle(ctx.db, { schema });
	const comment = await orm
		.select({ id: schema.issueComments.id, authorId: schema.issueComments.authorId })
		.from(schema.issueComments)
		.where(and(eq(schema.issueComments.id, commentId), eq(schema.issueComments.issueId, issueId)))
		.get();

	if (!comment) throw new NotFoundError("Comment not found");
	if (comment.authorId !== ctx.userId) throw new ForbiddenError("Forbidden");

	await orm
		.update(schema.issueComments)
		.set({ body, updatedAt: Math.floor(Date.now() / 1000) })
		.where(eq(schema.issueComments.id, commentId));

	await broadcastWorkspaceEvent(ctx, {
		type: "comment.updated",
		projectId,
		data: { id: commentId, issueId },
	});

	return { ok: true };
}

export async function deleteComment(ctx: ServiceCtx, input: unknown): Promise<{ ok: true }> {
	const parsed = DeleteCommentSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { commentId } = parsed.data;
	const issueId = await resolveIssueIdParam(ctx, parsed.data.issueId);

	const projectId = await assertIssueAccess(ctx, issueId, "edit");

	const orm = drizzle(ctx.db, { schema });
	const comment = await orm
		.select({ id: schema.issueComments.id, authorId: schema.issueComments.authorId })
		.from(schema.issueComments)
		.where(and(eq(schema.issueComments.id, commentId), eq(schema.issueComments.issueId, issueId)))
		.get();

	if (!comment) throw new NotFoundError("Comment not found");

	const canDelete = comment.authorId === ctx.userId || ctx.role === "admin" || ctx.role === "owner";
	if (!canDelete) throw new ForbiddenError("Forbidden");

	await orm.delete(schema.issueComments).where(eq(schema.issueComments.id, commentId));

	await broadcastWorkspaceEvent(ctx, {
		type: "comment.deleted",
		projectId,
		data: { id: commentId, issueId },
	});

	return { ok: true };
}
