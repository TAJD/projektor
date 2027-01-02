import { drizzle, schema } from "@projektor/db";
import { and, eq } from "drizzle-orm";
import { newSearchRowid } from "../lib/search-rowid";
import { effectiveProjectRole, isWorkspaceAdmin } from "./access";
import type { ActionAttribution } from "./attribution";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import type { ServiceCtx } from "./types";

// PROJ-870: turns a drizzle-built query into a D1PreparedStatement without executing it, so
// it can be folded into a caller's own ctx.db.batch() array — same pattern as
// services/wiki.ts and services/file-claims.ts.
export function toD1Statement(
	ctx: ServiceCtx,
	query: Readonly<{ sql: string; params: unknown[] }>
): D1PreparedStatement {
	return ctx.db.prepare(query.sql).bind(...query.params);
}

// Validates a candidate sprintId: the sprint must exist in this workspace and
// belong to the issue's project — a sprint from another project (or another
// workspace) is a client error, not a silent cross-project assignment.
export async function validateSprintForProject(
	ctx: ServiceCtx,
	sprintId: string,
	projectId: string
): Promise<void> {
	const sprint = await drizzle(ctx.db, { schema })
		.select({ projectId: schema.sprints.projectId })
		.from(schema.sprints)
		.where(and(eq(schema.sprints.id, sprintId), eq(schema.sprints.workspaceId, ctx.workspaceId)))
		.get();
	if (!sprint || sprint.projectId !== projectId) {
		throw new ValidationError({
			formErrors: [],
			fieldErrors: { sprintId: ["Sprint not found in this project"] },
		});
	}
}

// Validates a candidate parentId: checks workspace scope, cycle prevention, and depth cap (max 5).
// Pass issueId=null on create (no cycle possible yet); pass the existing issue's id on update.
export async function validateParent(
	ctx: ServiceCtx,
	parentId: string,
	issueId: string | null
): Promise<void> {
	if (issueId && parentId === issueId) {
		throw new ValidationError({
			formErrors: ["An issue cannot be its own parent"],
			fieldErrors: {},
		});
	}

	// PROJ-870: one recursive CTE replaces the parent SELECT plus one SELECT per ancestor
	// level. Row depth 0 is the parent itself (existence + project for the visibility
	// check); depths 1..5 are its ancestors, nearest first, every step workspace-scoped.
	// `depth < 5` stops the recursion at the 5th ancestor — the most the checks below can
	// ever look at, and a hard bound should the stored tree ever contain a cycle.
	const { results: chain } = await ctx.db
		.prepare(
			`WITH RECURSIVE chain(id, parent_id, project_id, depth) AS (
				SELECT id, parent_id, project_id, 0 FROM issues WHERE id = ? AND workspace_id = ?
				UNION ALL
				SELECT i.id, i.parent_id, i.project_id, c.depth + 1
				FROM issues i
				JOIN chain c ON i.id = c.parent_id
				WHERE i.workspace_id = ? AND c.depth < 5
			)
			SELECT id, project_id, depth FROM chain ORDER BY depth ASC`
		)
		.bind(parentId, ctx.workspaceId, ctx.workspaceId)
		.all<{ id: string; project_id: string; depth: number }>();

	const parentRow = chain[0];
	if (!parentRow) throw new NotFoundError("Parent issue not found");
	if (
		!isWorkspaceAdmin(ctx.role) &&
		(await effectiveProjectRole(ctx, parentRow.project_id)) === null
	) {
		throw new NotFoundError("Parent issue not found");
	}

	// Same checks, in the same order, as the old per-level loop: for each ancestor of the
	// parent (nearest first) test for a cycle, then count it and test the cap. So when the
	// issue itself is the 5th ancestor, the cycle error still wins over the depth error.
	// If the parent already has 5 ancestors, the child would be at depth 6 — exceeds the cap.
	let ancestorCount = 0;
	for (const { id: ancestorId } of chain.slice(1)) {
		if (issueId && ancestorId === issueId) {
			throw new ValidationError({
				formErrors: ["Setting this parent would create a cycle"],
				fieldErrors: {},
			});
		}

		ancestorCount++;
		if (ancestorCount >= 5) {
			throw new ValidationError({
				formErrors: ["Maximum nesting depth (5) exceeded"],
				fieldErrors: {},
			});
		}
	}
}

// Normalize the two accepted assignee inputs into one ordered set.
// assigneeIds governs when present; a lone assigneeId is a one-element set;
// neither key means "not provided" (undefined) — distinct from an empty set,
// which clears all assignees. Duplicates are dropped, order kept.
export function normalizeAssigneeIds(data: {
	assigneeId?: string | null;
	assigneeIds?: string[];
}): string[] | undefined {
	if (data.assigneeIds !== undefined) return [...new Set(data.assigneeIds)];
	if ("assigneeId" in data) return data.assigneeId ? [data.assigneeId] : [];
	return undefined;
}

// Replace an issue's whole assignee set inside the caller's batch: delete the
// old join rows, insert the new ones in order. issues.assignee_id is kept as
// the first element by the caller's own INSERT/UPDATE — this helper only owns
// the join rows, so the two can never drift apart mid-batch.
export function buildAssigneeSetStatements(
	ctx: ServiceCtx,
	issueId: string,
	assigneeIds: readonly string[]
): D1PreparedStatement[] {
	const statements: D1PreparedStatement[] = [
		ctx.db
			.prepare("DELETE FROM issue_assignees WHERE issue_id = ? AND workspace_id = ?")
			.bind(issueId, ctx.workspaceId),
	];
	const nowTs = now();
	for (const [position, userId] of assigneeIds.entries()) {
		statements.push(
			ctx.db
				.prepare(
					"INSERT INTO issue_assignees (issue_id, user_id, workspace_id, position, created_at) VALUES (?, ?, ?, ?, ?)"
				)
				.bind(issueId, userId, ctx.workspaceId, position, nowTs)
		);
	}
	return statements;
}

export async function resolveTypeId(
	ctx: ServiceCtx,
	typeId: string | null | undefined
): Promise<string | null> {
	if (typeId === null) return null;
	const orm = drizzle(ctx.db, { schema });
	if (typeId) {
		const found = await orm
			.select({ id: schema.taskTypes.id })
			.from(schema.taskTypes)
			.where(
				and(eq(schema.taskTypes.id, typeId), eq(schema.taskTypes.workspaceId, ctx.workspaceId))
			)
			.get();
		if (!found)
			throw new ValidationError({
				formErrors: ["Task type not found in this workspace"],
				fieldErrors: {},
			});
		return typeId;
	}
	const def = await orm
		.select({ id: schema.taskTypes.id })
		.from(schema.taskTypes)
		.where(
			and(eq(schema.taskTypes.workspaceId, ctx.workspaceId), eq(schema.taskTypes.isDefault, 1))
		)
		.get();
	return def?.id ?? null;
}

export const FTS_ROWID_OF_ISSUE =
	"(SELECT search_rowid FROM issues WHERE id = ? AND workspace_id = ?)";

export function buildFtsInsertStatements(
	ctx: ServiceCtx,
	id: string,
	title: string,
	body: string
): D1PreparedStatement[] {
	return [
		ctx.db
			.prepare(
				"UPDATE issues SET search_rowid = ? WHERE id = ? AND workspace_id = ? AND search_rowid IS NULL"
			)
			.bind(newSearchRowid(), id, ctx.workspaceId),
		ctx.db
			.prepare(
				`INSERT INTO issues_fts (rowid, issue_id, workspace_id, title, body)
				 VALUES (${FTS_ROWID_OF_ISSUE}, ?, ?, ?, ?)`
			)
			.bind(id, ctx.workspaceId, id, ctx.workspaceId, title, body),
	];
}

// PROJ-870: build (without executing) an activity-log INSERT identical in shape to
// recordActivity's, so it can be folded into the caller's own ctx.db.batch() instead of
// being a separate awaited round trip. recordActivity itself is left unchanged for its
// other (non-batched) callers (wiki_page, project, group).
export function buildActivityInsertStatement(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	opts: Readonly<{
		entityType: "issue";
		entityId: string;
		action: "created" | "updated";
		diff?: Record<string, unknown>;
		id?: string;
		attribution: ActionAttribution;
	}>
): D1PreparedStatement {
	const query = orm
		.insert(schema.activity)
		.values({
			id: opts.id ?? crypto.randomUUID(),
			workspaceId: ctx.workspaceId,
			entityType: opts.entityType,
			entityId: opts.entityId,
			actorId: ctx.userId,
			authorKind: opts.attribution.authorKind,
			agentName: opts.attribution.agentName,
			action: opts.action,
			diff: opts.diff ?? null,
			createdAt: now(),
		})
		.toSQL();
	return ctx.db.prepare(query.sql).bind(...query.params);
}

export type ExistingIssue = {
	id: string;
	parentId: string | null;
	typeId: string | null;
	title: string;
	body: string;
	status: string;
	statusCategory: string | null;
	readyAt: number | null;
	claimedAt: number | null;
	doneAt: number | null;
	completionReportAt: number | null;
	inReviewAt: number | null;
	reviewBounceCount: number;
	// PROJ-749: whether the issue's current status is a designated review step.
	statusIsReviewStep: boolean;
};

// biome-ignore lint/suspicious/noExplicitAny: Drizzle set() requires typed columns; setValues is safe
export type SetValues = Record<string, any>;

export function now(): number {
	return Math.floor(Date.now() / 1000);
}

// PROJ-1018: resolveStatus may answer from a cached status list that is up to 60 s stale.
// If the status was deleted in that window, issues.status_id's foreign key rejects the
// write; report it like any other unknown status rather than as an internal error.
export const STALE_BODY_MARKER = "__projektor_stale_issue_body__";

export async function runIssueWriteBatch(
	ctx: ServiceCtx,
	statements: D1PreparedStatement[],
	bodyGuarded = false
) {
	try {
		return await ctx.db.batch(statements);
	} catch (err) {
		if (bodyGuarded && /malformed JSON|__projektor_stale_issue_body__/i.test(String(err))) {
			throw new ConflictError(
				"The issue body changed while this edit was being applied; nothing was written. Retry the call"
			);
		}
		if (String(err).includes("FOREIGN KEY constraint failed")) {
			throw new ValidationError({
				formErrors: ["A referenced record no longer exists (e.g. a task status just deleted)"],
				fieldErrors: {},
			});
		}
		throw err;
	}
}
