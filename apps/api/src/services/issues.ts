import { drizzle, schema } from "@projektor/db";
import { parseRank, rankBetween, ranksBetween } from "@projektor/types";
import { and, asc, desc, eq, gte, inArray, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import type { z } from "zod";
import { newSearchRowid } from "../lib/search-rowid";
import { issuePath } from "../lib/urls";
import { AddCommentSchema } from "../schemas/comments";
import { BooleanQueryParam, IdSchema, PriorityEnum } from "../schemas/common";
import {
	CreateIssueSchema,
	CreateIssuesSchema,
	GetIssueSchema,
	GetIssuesBatchSchema,
	type IssueListCursor,
	issueListCursor,
	ListIssuesSchema,
	parseIssueListCursor,
	RankIssueSchema,
	SearchIssuesInputSchema,
	UpdateIssueSchema,
} from "../schemas/issues";
import { TAG_NAME_MAX, trimTagName } from "../schemas/project-tags";
import {
	canWriteProject,
	effectiveProjectRole,
	isWorkspaceAdmin,
	requireProjectInWorkspace,
	requireWorkspaceMembers,
	visibleProjectPredicate,
	visibleProjectSqlFragment,
} from "./access";
import { recordActivity } from "./activity";
import { SESSION_TTL_SECONDS } from "./agent-identity";
import { type ActionAttribution, resolveActionAttribution } from "./attribution";
import { buildAddCommentInsertStatement } from "./comments";
import {
	batchLoadCustomFields,
	buildCustomFieldClearStatements,
	buildCustomFieldUpsertStatements,
	validateCustomFields,
} from "./custom-fields";
import { dorColumns } from "./definition-of-ready";
import {
	ConflictError,
	ForbiddenError,
	flattenWithPaths,
	NotFoundError,
	toItemError,
	ValidationError,
} from "./errors";
import { isExternallyVerifiableEvidence } from "./evidence-classification";
import { buildReleaseClaimsForClosedIssueStatement } from "./file-claims";
import { buildIssueFeedbackStatement, mapIssueFeedback } from "./issue-feedback";
import {
	type AgentWorkFlags,
	buildReleaseLeaseForClosedIssueStatement,
	buildTouchAgentHeartbeatStatement,
	readAgentWorkFlags,
} from "./issue-leases";
import {
	buildLinksForIssueStatement,
	createLink,
	mapLinksForIssue,
	type ProjectRoleCache,
	prepareNewIssueLinks,
} from "./issue-links";
import {
	ISSUE_REF_PATTERN,
	issueRefConditions,
	resolveIssueIdParam,
	resolveVisibleIssueIdParam,
	workspaceScopeNoIndex,
} from "./issue-ref";
import { buildIssueTagStatements, foldTagName, loadTagsByIssue, type TagRef } from "./project-tags";
import { resolveProjectIdParam, resolveVisibleProjectIdParam } from "./projects";
import {
	healUnrankedIssues,
	isRankRace,
	RANK_WRITE_ATTEMPTS,
	rankBackoff,
	readTopRank,
	topBucketGuard,
} from "./rank-rebalance";
import { broadcastWorkspaceEvent } from "./realtime";
import { inChunks, sanitizeFtsQuery } from "./sql";
import { resolveStatus } from "./task-statuses";
import type { ServiceCtx } from "./types";

// PROJ-870: turns a drizzle-built query into a D1PreparedStatement without executing it, so
// it can be folded into a caller's own ctx.db.batch() array — same pattern as
// services/wiki.ts and services/file-claims.ts.
function toD1Statement(
	ctx: ServiceCtx,
	query: Readonly<{ sql: string; params: unknown[] }>
): D1PreparedStatement {
	return ctx.db.prepare(query.sql).bind(...query.params);
}

// biome-ignore lint/suspicious/noExplicitAny: Drizzle SQL condition array; typed condition union is unwieldy
type Condition = any;

// Validates a candidate sprintId: the sprint must exist in this workspace and
// belong to the issue's project — a sprint from another project (or another
// workspace) is a client error, not a silent cross-project assignment.
async function validateSprintForProject(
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
async function validateParent(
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

type ListIssuesFilters = z.infer<typeof ListIssuesSchema>;

type LabelFilter = Readonly<{ labels?: string[]; labelsMode?: "all" | "any" }>;

function labelMatch(filter: LabelFilter): { folds: string[]; having: string } | null {
	const folds = [...new Set((filter.labels ?? []).map(foldTagName))];
	if (folds.length === 0) return null;
	const having =
		filter.labelsMode === "any" ? "" : ` GROUP BY it.issue_id HAVING COUNT(*) = ${folds.length}`;
	return { folds, having };
}

function labelFilterSql(
	idCol: string,
	workspaceId: string,
	filter: LabelFilter
): { sql: string; params: string[] } {
	const match = labelMatch(filter);
	if (!match) return { sql: "", params: [] };
	const marks = match.folds.map(() => "?").join(", ");
	return {
		sql: ` AND ${idCol} IN (SELECT it.issue_id FROM project_tags t
			CROSS JOIN issue_tags it ON it.workspace_id = t.workspace_id AND it.tag_id = t.id
			WHERE t.workspace_id = ? AND t.name_fold IN (${marks})${match.having})`,
		params: [workspaceId, ...match.folds],
	};
}

function addLabelFilter(conditions: Condition[], workspaceId: string, filters: LabelFilter): void {
	const match = labelMatch(filters);
	if (!match) return;
	const values = sql.join(
		match.folds.map((f) => sql`${f}`),
		sql`, `
	);
	conditions.push(
		sql`${schema.issues.id} IN (SELECT it.issue_id FROM project_tags t
			CROSS JOIN issue_tags it ON it.workspace_id = t.workspace_id AND it.tag_id = t.id
			WHERE t.workspace_id = ${workspaceId} AND t.name_fold IN (${values})${sql.raw(match.having)})`
	);
}

const MAX_STATUS_IDS_FILTER = 50;

function addStatusFilters(conditions: Condition[], filters: ListIssuesFilters): void {
	const { status, statusId, statusIds, category, priority, priorities } = filters;

	if (status)
		conditions.push(
			eq(
				schema.issues.status,
				status as "backlog" | "todo" | "in_progress" | "in_review" | "done" | "cancelled"
			)
		);
	if (statusId) conditions.push(eq(schema.issues.statusId, statusId));
	if (statusIds) {
		const ids = statusIds
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);
		if (ids.length > MAX_STATUS_IDS_FILTER) {
			throw new ValidationError({
				formErrors: [`statusIds accepts at most ${MAX_STATUS_IDS_FILTER} ids`],
				fieldErrors: {},
			});
		}
		if (ids.length) conditions.push(inArray(schema.issues.statusId, ids));
	}
	if (category) conditions.push(eq(schema.issues.statusCategory, category));
	if (filters.open) {
		if (category) {
			throw new ValidationError({
				formErrors: [],
				fieldErrors: { open: ["open cannot be combined with category"] },
			});
		}
		conditions.push(
			notInArray(schema.issues.status, ["done", "cancelled"]),
			or(
				isNull(schema.issues.statusCategory),
				notInArray(schema.issues.statusCategory, ["done", "cancelled"])
			)
		);
	}
	if (filters.needsAudit !== undefined) {
		conditions.push(eq(schema.issues.needsAudit, filters.needsAudit));
	}
	if (priority)
		conditions.push(
			eq(schema.issues.priority, priority as "urgent" | "high" | "medium" | "low" | "none")
		);
	if (priorities) {
		const requested = priorities
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);
		// Keep only known priorities, de-duplicated, so the bound-parameter count can't
		// grow with the caller's string (D1 caps a query at 100). An unknown value never
		// matched a row, so a filter made up only of unknown values still matches nothing.
		const vals = PriorityEnum.options.filter((p) => requested.includes(p));
		if (vals.length) conditions.push(inArray(schema.issues.priority, vals));
		else if (requested.length) conditions.push(sql`0 = 1`);
	}
}

function addAssociationFilters(
	conditions: Condition[],
	ctx: ServiceCtx,
	filters: ListIssuesFilters
): void {
	const { projectId, assignee, parentId, noParent, typeId, excludeTypeIds, sprintId } = filters;

	if (projectId) conditions.push(eq(schema.issues.projectId, projectId));
	// PROJ-444: "me" resolves to the calling user, so a caller never needs its own id.
	// Multiple assignees (Dec 2026): an issue matches if the user is ANY of its
	// assignees, so the filter reads the join table, not issues.assignee_id.
	if (assignee)
		conditions.push(
			sql`${schema.issues.id} IN (SELECT issue_id FROM issue_assignees
				WHERE workspace_id = ${ctx.workspaceId}
				AND user_id = ${assignee === "me" ? ctx.userId : assignee})`
		);
	if (parentId) conditions.push(eq(schema.issues.parentId, parentId));
	if (noParent) conditions.push(isNull(schema.issues.parentId));
	if (typeId) conditions.push(eq(schema.issues.typeId, typeId));
	if (excludeTypeIds) {
		const ids = excludeTypeIds
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);
		// Exclude issues of these types (e.g. epics). Type ids come from workspace config, so the
		// array is bounded — no D1 chunking needed. Keep untyped issues (NULL type_id): SQL
		// `type_id NOT IN (...)` is NULL for a NULL type_id, which would otherwise drop them.
		if (ids.length)
			conditions.push(or(isNull(schema.issues.typeId), notInArray(schema.issues.typeId, ids)));
	}
	if (sprintId) conditions.push(eq(schema.issues.sprintId, sprintId));
}

async function addCustomFieldFilter(
	orm: ReturnType<typeof drizzle>,
	ctx: ServiceCtx,
	conditions: Condition[],
	filters: ListIssuesFilters
): Promise<void> {
	const { cfKey, cfOp, cfValue } = filters;
	if (!cfKey) return;

	// PROJ-1046: a key can be defined by several projects. The other conditions already
	// scope the issues, so match whichever definition of the key holds the value.
	const fieldDefs = await orm
		.select({ id: schema.customFieldDefinitions.id })
		.from(schema.customFieldDefinitions)
		.where(
			and(
				eq(schema.customFieldDefinitions.workspaceId, ctx.workspaceId),
				eq(schema.customFieldDefinitions.appliesTo, "issue"),
				eq(schema.customFieldDefinitions.key, cfKey)
			)
		);
	if (fieldDefs.length === 0)
		throw new ValidationError({
			formErrors: [`Unknown custom field key: ${cfKey}`],
			fieldErrors: {},
		});
	const fieldIds = JSON.stringify(fieldDefs.map((d) => d.id));

	const op = cfOp ?? "eq";
	if (op === "eq") {
		conditions.push(
			sql`EXISTS (SELECT 1 FROM custom_field_values
				WHERE issue_id = ${schema.issues.id} AND field_id IN (SELECT value FROM json_each(${fieldIds}))
				AND value = ${cfValue ?? ""})`
		);
	} else {
		const sqlOp = { gt: ">", gte: ">=", lt: "<", lte: "<=" }[op] ?? ">";
		conditions.push(
			sql`EXISTS (SELECT 1 FROM custom_field_values
				WHERE issue_id = ${schema.issues.id} AND field_id IN (SELECT value FROM json_each(${fieldIds}))
				AND CAST(value AS REAL) ${sql.raw(sqlOp)} ${parseFloat(cfValue ?? "0")})`
		);
	}
}

// Date-range filters (PROJ-212) — inclusive bounds, index-backed.
function addDateRangeFilters(conditions: Condition[], filters: ListIssuesFilters): void {
	const { completedAfter, completedBefore, updatedAfter, updatedBefore } = filters;

	if (completedAfter) conditions.push(gte(schema.issues.completedAt, completedAfter));
	if (completedBefore) conditions.push(lte(schema.issues.completedAt, completedBefore));
	if (updatedAfter) conditions.push(gte(schema.issues.updatedAt, updatedAfter));
	if (updatedBefore) conditions.push(lte(schema.issues.updatedAt, updatedBefore));
}

async function buildListIssuesConditions(
	orm: ReturnType<typeof drizzle>,
	ctx: ServiceCtx,
	filters: ListIssuesFilters
): Promise<Condition[]> {
	const conditions: Condition[] = [
		filters.assignee
			? sql`+${schema.issues.workspaceId} = ${ctx.workspaceId}`
			: eq(schema.issues.workspaceId, ctx.workspaceId),
	];
	// PROJ-311: default-deny — a non-admin only sees issues in projects their groups grant.
	const visible = visibleProjectPredicate(ctx, schema.issues.projectId);
	if (visible) conditions.push(visible);
	addStatusFilters(conditions, filters);
	addAssociationFilters(conditions, ctx, filters);
	addLabelFilter(conditions, ctx.workspaceId, filters);
	await addCustomFieldFilter(orm, ctx, conditions, filters);
	addDateRangeFilters(conditions, filters);
	return conditions;
}

function cursorConditions(cursor: IssueListCursor, workspaceId: string): Condition[] {
	if (cursor.kind === "rank") {
		// Start after the cursor row's current rank only when a rebalance has moved it to
		// another bucket. A rebalance migrates rows in order from one end, so until it reaches
		// the cursor row every migrated row stays on the same side of it, and the stored rank
		// still splits the order correctly. Following a row the user moved would repeat or
		// skip rows.
		const from = sql`COALESCE((SELECT c.rank FROM issues AS c WHERE c.id = ${cursor.id} AND c.workspace_id = ${workspaceId} AND substr(c.rank, 1, 1) <> substr(${cursor.rank}, 1, 1)), ${cursor.rank})`;
		return [sql`(${schema.issues.rank}, ${schema.issues.id}) > (${from}, ${cursor.id})`];
	}
	if (cursor.id === undefined) return [sql`${schema.issues.createdAt} < ${cursor.createdAt}`];
	return [
		sql`${schema.issues.createdAt} <= ${cursor.createdAt}`,
		sql`(${schema.issues.createdAt} < ${cursor.createdAt} OR ${schema.issues.id} < ${cursor.id})`,
	];
}

export async function listIssues(
	ctx: ServiceCtx,
	raw: unknown,
	opts: { customFields?: boolean } = {}
) {
	const result = ListIssuesSchema.safeParse(raw);
	if (!result.success) throw new ValidationError(result.error.flatten());
	const filters = {
		...result.data,
		projectId: result.data.projectId
			? await resolveVisibleProjectIdParam(ctx, result.data.projectId)
			: result.data.projectId,
		parentId: result.data.parentId
			? await resolveVisibleIssueIdParam(ctx, result.data.parentId)
			: result.data.parentId,
	};
	const { limit } = filters;

	const orm = drizzle(ctx.db, { schema });

	// Conditions exclude the pagination cursor, so they represent the full filtered set —
	// used as-is for the total count, and extended with the cursor below for the page query.
	const conditions = await buildListIssuesConditions(orm, ctx, filters);
	const orderBy = filters.orderBy ?? "created";
	const cursor =
		filters.cursor === undefined ? null : parseIssueListCursor(filters.cursor, orderBy);
	if (filters.cursor !== undefined && !cursor)
		throw new ValidationError({
			formErrors: [],
			fieldErrors: { cursor: [`Cursor does not match orderBy "${orderBy}"`] },
		});
	const pageConditions = cursor
		? [...conditions, ...cursorConditions(cursor, ctx.workspaceId)]
		: conditions;

	// PROJ-857: the filtered total only changes the header count, which the first page
	// already set — later pages skip the COUNT(*) and return total: null.
	const rowsQuery = orm
		.select({
			id: schema.issues.id,
			workspace_id: schema.issues.workspaceId,
			project_id: schema.issues.projectId,
			number: schema.issues.number,
			title: schema.issues.title,
			body: schema.issues.body,
			status: schema.issues.status,
			priority: schema.issues.priority,
			assignee_id: schema.issues.assigneeId,
			parent_id: schema.issues.parentId,
			type_id: schema.issues.typeId,
			status_id: schema.issues.statusId,
			sprint_id: schema.issues.sprintId,
			created_by_id: schema.issues.createdById,
			author_kind: schema.issues.authorKind,
			created_at: schema.issues.createdAt,
			updated_at: schema.issues.updatedAt,
			completed_at: schema.issues.completedAt,
			needs_audit: schema.issues.needsAudit,
			rank: schema.issues.rank,
		})
		.from(schema.issues)
		.where(and(...pageConditions))
		.orderBy(
			...(orderBy === "rank"
				? [asc(schema.issues.rank), asc(schema.issues.id)]
				: [desc(schema.issues.createdAt), desc(schema.issues.id)])
		)
		.limit(limit + 1);

	let total: number | null = null;
	let rows: Awaited<typeof rowsQuery>;
	if (cursor) {
		rows = await rowsQuery;
	} else {
		const countQuery = orm
			.select({ n: sql<number>`count(*)` })
			.from(schema.issues)
			.where(and(...conditions));
		const [countRows, pageRows] = await Promise.all([countQuery, rowsQuery]);
		total = Number(countRows[0]?.n ?? 0);
		rows = pageRows;
	}

	const hasMore = rows.length > limit;
	const items = hasMore ? rows.slice(0, limit) : rows;
	const lastItem = items[items.length - 1];
	const nextCursor = hasMore && lastItem ? issueListCursor(lastItem, orderBy) : null;

	const issueIds = (items as Array<{ id: string }>).map((i) => i.id);
	const tagsRead = startedEarly(loadTagsByIssue(ctx, issueIds));
	const [customFieldsByIssue, rollupsByParent, joined, assigneesByIssue] = await Promise.all([
		opts.customFields === false ? null : batchLoadCustomFields(ctx.db, ctx.workspaceId, issueIds),
		// PROJ-441: computed in one grouped query for the whole page, rather than the
		// frontend fanning out a getIssue call per row.
		filters.includeRollups ? computeChildRollupsForParents(ctx, orm, issueIds) : null,
		loadPageLookups(ctx, orm, items),
		loadAssigneesByIssue(ctx, orm, issueIds),
	]);
	const tagsByIssue = await tagsRead;

	const itemsWithFields = (items as Array<Record<string, unknown>>).map((i) => {
		// PROJ-442: body is omitted by default — callers that need it pass includeBody=1.
		const { body: _body, ...rest } = i;
		const project = joined.projects.get(i.project_id as string);
		const type = i.type_id ? joined.types.get(i.type_id as string) : undefined;
		const status = i.status_id ? joined.statuses.get(i.status_id as string) : undefined;
		const item: Record<string, unknown> = {
			...rest,
			assignee_name: i.assignee_id ? (joined.users.get(i.assignee_id as string) ?? null) : null,
			// Multiple assignees (Dec 2026): the full set, in display order.
			// assignee_id/assignee_name stay as the first assignee for old readers.
			assignees: assigneesByIssue.get(i.id as string) ?? [],
			...tagFields(tagsByIssue.get(i.id as string)),
			project_key: project?.key ?? null,
			project_name: project?.name ?? null,
			type_key: type?.key ?? null,
			type_name: type?.name ?? null,
			status_category: status?.category ?? null,
			status_key: status?.key ?? null,
			status_name: status?.name ?? null,
			parent_ref: i.parent_id ? (joined.parentRefs.get(i.parent_id as string) ?? null) : null,
			...(filters.includeBody ? { body: i.body } : {}),
			...(customFieldsByIssue ? { customFields: customFieldsByIssue[i.id as string] ?? [] } : {}),
			url: project ? issuePath(project.key, i.number as number, i.title as string) : null,
		};
		if (rollupsByParent) item.rollup = rollupsByParent[i.id as string] ?? computeChildRollup([]);
		return item;
	});

	return { items: itemsWithFields, nextCursor, total };
}

// PROJ-441: batched sibling of the single-issue rollup in getIssue below — one grouped
// query for every parent id on the page instead of N getIssue-shaped queries. Groups by
// the raw `status` column, exactly like getIssue's child query, so the two surfaces
// return identical rollups for the same parent — byStatus keys and the done/remaining
// derivation in computeChildRollup must never diverge between them. Workspace-scoped
// like every query, and (PROJ-1029) counting only children in projects the caller can
// see, like getIssue's child rollup: a child may live in another project than its parent.
async function computeChildRollupsForParents(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	parentIds: string[]
): Promise<Record<string, ReturnType<typeof computeChildRollup>>> {
	if (parentIds.length === 0) return {};

	type ChildRow = { parent_id: string; status: string; count: number };
	const rows = (await inChunks(parentIds, (chunk) =>
		orm
			.select({
				parent_id: schema.issues.parentId,
				status: schema.issues.status,
				count: sql<number>`count(*)`,
			})
			.from(schema.issues)
			.where(
				and(
					eq(schema.issues.workspaceId, ctx.workspaceId),
					inArray(schema.issues.parentId, chunk),
					visibleProjectPredicate(ctx, schema.issues.projectId)
				)
			)
			.groupBy(schema.issues.parentId, schema.issues.status)
	)) as ChildRow[];

	const rowsByParent: Record<string, Array<{ status: string; count: number }>> = {};
	for (const row of rows) {
		if (!rowsByParent[row.parent_id]) rowsByParent[row.parent_id] = [];
		rowsByParent[row.parent_id].push({ status: row.status, count: row.count });
	}

	const result: Record<string, ReturnType<typeof computeChildRollup>> = {};
	for (const parentId of parentIds) {
		result[parentId] = computeChildRollup(rowsByParent[parentId] ?? []);
	}
	return result;
}

async function loadPageLookups(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	items: ReadonlyArray<unknown>
) {
	const rows = items as Array<{
		assignee_id: string | null;
		project_id: string;
		type_id: string | null;
		status_id: string | null;
		parent_id: string | null;
	}>;
	const distinct = (pick: (r: (typeof rows)[number]) => string | null) => [
		...new Set(rows.map(pick).filter((v): v is string => !!v)),
	];

	const [users, projects, types, statuses, parents] = await Promise.all([
		inChunks(
			distinct((r) => r.assignee_id),
			(chunk) =>
				orm
					.select({ id: schema.users.id, name: schema.users.name })
					.from(schema.users)
					.where(inArray(schema.users.id, chunk))
		),
		inChunks(
			distinct((r) => r.project_id),
			(chunk) =>
				orm
					.select({
						id: schema.projects.id,
						key: schema.projects.key,
						name: schema.projects.name,
					})
					.from(schema.projects)
					.where(inArray(schema.projects.id, chunk))
		),
		inChunks(
			distinct((r) => r.type_id),
			(chunk) =>
				orm
					.select({
						id: schema.taskTypes.id,
						key: schema.taskTypes.key,
						name: schema.taskTypes.name,
					})
					.from(schema.taskTypes)
					.where(inArray(schema.taskTypes.id, chunk))
		),
		inChunks(
			distinct((r) => r.status_id),
			(chunk) =>
				orm
					.select({
						id: schema.taskStatuses.id,
						key: schema.taskStatuses.key,
						name: schema.taskStatuses.name,
						category: schema.taskStatuses.category,
					})
					.from(schema.taskStatuses)
					.where(inArray(schema.taskStatuses.id, chunk))
		),
		inChunks(
			distinct((r) => r.parent_id),
			(chunk) =>
				orm
					.select({
						id: schema.issues.id,
						number: schema.issues.number,
						key: schema.projects.key,
					})
					.from(schema.issues)
					.innerJoin(schema.projects, eq(schema.projects.id, schema.issues.projectId))
					.where(
						and(
							inArray(schema.issues.id, chunk),
							eq(schema.issues.workspaceId, ctx.workspaceId),
							visibleProjectPredicate(ctx, schema.issues.projectId)
						)
					)
		),
	]);

	return {
		users: new Map(users.map((u) => [u.id, u.name])),
		projects: new Map(projects.map((p) => [p.id, p])),
		types: new Map(types.map((t) => [t.id, t])),
		statuses: new Map(statuses.map((s) => [s.id, s])),
		parentRefs: new Map(parents.map((p) => [p.id, `${p.key}-${p.number}`])),
	};
}

// Multiple assignees (Dec 2026) — the set for one issue, in the display order
// the caller chose. Serialized as-is on issue rows (list/get/batch).
export type AssigneeRef = { id: string; name: string | null };

function issueTagsJsonColumn(ctx: ServiceCtx) {
	return sql<string>`(SELECT json_group_array(json_object('id', t.id, 'name', t.name, 'color', t.color))
		FROM issue_tags it JOIN project_tags t ON t.id = it.tag_id AND +t.workspace_id = it.workspace_id
		WHERE it.issue_id = ${schema.issues.id} AND +it.workspace_id = ${ctx.workspaceId})`;
}

function parseTagsJson(json: unknown): TagRef[] {
	const tags = JSON.parse(typeof json === "string" ? json : "[]") as TagRef[];
	return tags
		.map((t) => ({ tag: t, fold: foldTagName(t.name) }))
		.sort((a, b) => (a.fold < b.fold ? -1 : a.fold > b.fold ? 1 : 0))
		.map((x) => x.tag);
}

function resolvedLabelsIntoActivityStatement(
	ctx: ServiceCtx,
	activityId: string,
	issueId: string
): D1PreparedStatement {
	return ctx.db
		.prepare(
			`UPDATE activity SET diff = json_set(diff, '$.labels', json((
			   SELECT json_group_array(name) FROM (
			     SELECT t.name FROM issue_tags it
			     JOIN project_tags t ON t.id = it.tag_id AND +t.workspace_id = it.workspace_id
			     WHERE it.issue_id = ? AND +it.workspace_id = ? ORDER BY t.name_fold))))
			 WHERE id = ? AND workspace_id = ?
			 RETURNING json_extract(diff, '$.labels') AS labels`
		)
		.bind(issueId, ctx.workspaceId, activityId, ctx.workspaceId);
}

function tagFields(tags: readonly TagRef[] | undefined): { labels: string[]; tags: TagRef[] } {
	const list = [...(tags ?? [])];
	return { labels: list.map((t) => t.name), tags: list };
}

// Normalize the two accepted assignee inputs into one ordered set.
// assigneeIds governs when present; a lone assigneeId is a one-element set;
// neither key means "not provided" (undefined) — distinct from an empty set,
// which clears all assignees. Duplicates are dropped, order kept.
function normalizeAssigneeIds(data: {
	assigneeId?: string | null;
	assigneeIds?: string[];
}): string[] | undefined {
	if (data.assigneeIds !== undefined) return [...new Set(data.assigneeIds)];
	if ("assigneeId" in data) return data.assigneeId ? [data.assigneeId] : [];
	return undefined;
}

// Batched assignee lookup for a page of issues, in position order. Workspace
// scoped — a join row from another workspace can never leak in.
async function requireAddedAssigneesAreMembers(
	ctx: ServiceCtx,
	issueId: string,
	assigneeIds: readonly string[],
	field: string
): Promise<string[]> {
	const current = await ctx.db
		.prepare("SELECT user_id FROM issue_assignees WHERE issue_id = ? AND workspace_id = ?")
		.bind(issueId, ctx.workspaceId)
		.all<{ user_id: string }>();
	const currentIds = current.results.map((r) => r.user_id);
	const kept = new Set(currentIds);
	await requireWorkspaceMembers(
		ctx,
		assigneeIds.filter((uid) => !kept.has(uid)),
		field
	);
	return currentIds;
}

function assigneeSetChange(
	currentIds: readonly string[],
	nextIds: readonly string[]
): Record<string, string[]> {
	const current = new Set(currentIds);
	const next = new Set(nextIds);
	const added = [...next].filter((uid) => !current.has(uid));
	const removed = [...current].filter((uid) => !next.has(uid));
	return {
		...(added.length > 0 ? { addedAssigneeIds: added } : {}),
		...(removed.length > 0 ? { removedAssigneeIds: removed } : {}),
	};
}

async function loadAssigneesByIssue(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	issueIds: readonly string[]
): Promise<Map<string, AssigneeRef[]>> {
	const byIssue = new Map<string, AssigneeRef[]>();
	if (issueIds.length === 0) return byIssue;
	const rows = await inChunks([...issueIds], (chunk) =>
		orm
			.select({
				issueId: schema.issueAssignees.issueId,
				position: schema.issueAssignees.position,
				id: schema.users.id,
				name: schema.users.name,
			})
			.from(schema.issueAssignees)
			.innerJoin(schema.users, eq(schema.issueAssignees.userId, schema.users.id))
			.where(
				and(
					inArray(schema.issueAssignees.issueId, chunk),
					eq(schema.issueAssignees.workspaceId, ctx.workspaceId)
				)
			)
	);
	// Rows arrive grouped by issue in position order within each issue (the
	// global sort only orders positions, it never reorders inside one issue).
	for (const row of rows.sort((a, b) => a.position - b.position)) {
		const list = byIssue.get(row.issueId) ?? [];
		list.push({ id: row.id, name: row.name });
		byIssue.set(row.issueId, list);
	}
	return byIssue;
}

// Replace an issue's whole assignee set inside the caller's batch: delete the
// old join rows, insert the new ones in order. issues.assignee_id is kept as
// the first element by the caller's own INSERT/UPDATE — this helper only owns
// the join rows, so the two can never drift apart mid-batch.
function buildAssigneeSetStatements(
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

function parentRefColumn(ctx: ServiceCtx) {
	const visible = visibleProjectPredicate(ctx, sql.raw("pi.project_id"));
	return sql<string | null>`(SELECT pp.key || '-' || pi.number FROM issues pi
		JOIN projects pp ON pp.id = pi.project_id
		WHERE pi.id = ${schema.issues.parentId} AND pi.workspace_id = ${ctx.workspaceId}
		${visible ? sql`AND ${visible}` : sql``})`;
}

const issueColumns = (ctx: ServiceCtx) => ({
	parent_ref: parentRefColumn(ctx),
	id: schema.issues.id,
	workspace_id: schema.issues.workspaceId,
	project_id: schema.issues.projectId,
	number: schema.issues.number,
	title: schema.issues.title,
	body: schema.issues.body,
	status: schema.issues.status,
	priority: schema.issues.priority,
	assignee_id: schema.issues.assigneeId,
	parent_id: schema.issues.parentId,
	type_id: schema.issues.typeId,
	status_id: schema.issues.statusId,
	status_category: schema.taskStatuses.category,
	sprint_id: schema.issues.sprintId,
	created_by_id: schema.issues.createdById,
	author_kind: schema.issues.authorKind,
	created_at: schema.issues.createdAt,
	updated_at: schema.issues.updatedAt,
	completed_at: schema.issues.completedAt,
	needs_audit: schema.issues.needsAudit,
	project_key: schema.projects.key,
	project_name: schema.projects.name,
	type_key: schema.taskTypes.key,
	type_name: schema.taskTypes.name,
	status_key: schema.taskStatuses.key,
	status_name: schema.taskStatuses.name,
});

type FetchIssueOpts = { visibleOnly?: boolean };

async function fetchIssueById(
	orm: ReturnType<typeof drizzle>,
	ctx: ServiceCtx,
	id: string,
	opts: FetchIssueOpts = {}
) {
	return (
		(await orm
			.select({ ...issueColumns(ctx), tags_json: issueTagsJsonColumn(ctx) })
			.from(schema.issues)
			.leftJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
			.leftJoin(schema.taskTypes, eq(schema.issues.typeId, schema.taskTypes.id))
			.leftJoin(schema.taskStatuses, eq(schema.issues.statusId, schema.taskStatuses.id))
			.where(
				and(
					eq(schema.issues.id, id),
					eq(schema.issues.workspaceId, ctx.workspaceId),
					opts.visibleOnly ? visibleProjectPredicate(ctx, schema.issues.projectId) : undefined
				)
			)
			.get()) ?? null
	);
}

// PROJ-959: the ref pattern and resolver moved to services/issue-ref.ts so services that
// issues.ts itself imports (comments, leases, file claims) can resolve refs without an
// import cycle. Re-exported here so existing callers keep their import path.
export { ISSUE_REF_PATTERN, resolveIssueIdParam };

async function fetchIssueByRef(
	orm: ReturnType<typeof drizzle>,
	ctx: ServiceCtx,
	ref: string,
	opts: FetchIssueOpts = {}
) {
	const m = ref.match(ISSUE_REF_PATTERN);
	if (!m)
		throw new ValidationError({
			formErrors: ["ref must be in format KEY-NUMBER"],
			fieldErrors: {},
		});
	return (
		(await orm
			.select({ ...issueColumns(ctx), tags_json: issueTagsJsonColumn(ctx) })
			.from(schema.issues)
			.innerJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
			.leftJoin(schema.taskTypes, eq(schema.issues.typeId, schema.taskTypes.id))
			.leftJoin(schema.taskStatuses, eq(schema.issues.statusId, schema.taskStatuses.id))
			.where(
				and(
					...issueRefConditions(ctx, m[1], eq(schema.issues.number, parseInt(m[2], 10))),
					opts.visibleOnly ? visibleProjectPredicate(ctx, schema.issues.projectId) : undefined
				)
			)
			.get()) ?? null
	);
}

function computeChildRollup(childRows: ReadonlyArray<{ status: string; count: number }>) {
	const byStatus: Record<string, number> = {};
	let total = 0;
	for (const r of childRows) {
		byStatus[r.status] = r.count;
		total += r.count;
	}
	const done = (byStatus.done ?? 0) + (byStatus.cancelled ?? 0);
	const remaining = total - done;
	return { total, byStatus, done, remaining };
}

async function fetchIssueByIdOrRef(
	orm: ReturnType<typeof drizzle>,
	ctx: ServiceCtx,
	id: string | undefined,
	ref: string | undefined,
	opts: FetchIssueOpts = {}
) {
	if (id) {
		return ISSUE_REF_PATTERN.test(id)
			? fetchIssueByRef(orm, ctx, id, opts)
			: fetchIssueById(orm, ctx, id, opts);
	}
	if (ref) return fetchIssueByRef(orm, ctx, ref, opts);
	return null;
}

function buildIssueUrl(issueRecord: Record<string, unknown>): string | null {
	return issueRecord.project_key
		? issuePath(
				issueRecord.project_key as string,
				issueRecord.number as number,
				issueRecord.title as string
			)
		: null;
}

// PROJ-1018: getIssue is two D1 round trips. The first reads the issue row, scoped by
// project visibility so an issue the caller can't see reads as not found. The second is
// one batch: child rollup, custom field values, links with the other end's metadata, the
// assignees and the source feedback (folded in here, not separate queries, so the count
// stays at two).
// Nothing is cached: the per-issue KV cache (PROJ-863) cost a KV get, put and deletes
// on every read and write, and had served stale data before.
export async function getIssue(ctx: ServiceCtx, raw: unknown) {
	const result = GetIssueSchema.safeParse(raw);
	if (!result.success) throw new ValidationError(result.error.flatten());
	const { id, ref } = result.data;

	const orm = drizzle(ctx.db, { schema });

	const issue = await fetchIssueByIdOrRef(orm, ctx, id, ref, { visibleOnly: true });
	if (!issue) throw new NotFoundError("Issue not found");

	const { tags_json, ...issueRecord } = issue as Record<string, unknown>;
	const issueId = issueRecord.id as string;

	const childVisible = visibleProjectSqlFragment(ctx, "c.project_id");
	const [childResult, customFieldResult, linkResult, assigneeResult, feedbackResult] =
		await ctx.db.batch([
			// PROJ-1029: only children in projects the caller can see are counted.
			ctx.db
				.prepare(
					// PROJ-1099: pinned to issues_parent_idx. Without stats SQLite picks a
					// workspace_id index; with stats it sees that most issues share parent_id NULL
					// and scans. Either way it walked every issue in the workspace.
					`SELECT c.status, COUNT(*) AS count FROM issues c INDEXED BY issues_parent_idx
				WHERE c.parent_id = ? AND c.workspace_id = ? ${childVisible ? `AND ${childVisible.sql}` : ""}
				GROUP BY c.status`
				)
				.bind(issueId, ctx.workspaceId, ...(childVisible?.params ?? [])),
			ctx.db
				.prepare(
					`SELECT d.key, d.label, d.type, v.value FROM custom_field_values v
				JOIN custom_field_definitions d ON d.id = v.field_id
				WHERE v.issue_id = ? AND d.workspace_id = ? AND d.applies_to = 'issue'`
				)
				.bind(issueId, ctx.workspaceId),
			buildLinksForIssueStatement(ctx, issueId),
			// Multiple assignees (Dec 2026): folded into this batch (PROJ-1018) —
			// a separate query here would make getIssue a 3-round-trip read.
			ctx.db
				.prepare(
					`SELECT a.user_id AS id, u.name AS name FROM issue_assignees a
				JOIN users u ON u.id = a.user_id
				WHERE a.issue_id = ? AND a.workspace_id = ? ORDER BY a.position`
				)
				.bind(issueId, ctx.workspaceId),
			buildIssueFeedbackStatement(ctx, issueId),
		]);

	const feedback = mapIssueFeedback(ctx, feedbackResult.results);

	return {
		...issueRecord,
		...tagFields(parseTagsJson(tags_json)),
		...(feedback ? { feedback } : {}),
		rollup: computeChildRollup(childResult.results as Array<{ status: string; count: number }>),
		links: mapLinksForIssue(issueId, linkResult.results as Parameters<typeof mapLinksForIssue>[1]),
		customFields: customFieldResult.results,
		// Multiple assignees (Dec 2026): the full set, in display order.
		assignees: assigneeResult.results as AssigneeRef[],
		url: buildIssueUrl(issueRecord),
	} as Record<string, unknown>;
}

// PROJ-931: fetch up to 50 issues in one call, by ref (KEY-NUMBER) and/or id, for agents
// triaging many issues at once. Refs are resolved to ids first — one query per distinct
// project key (batching the numbers for that key via inChunks) since a tuple IN
// (project_id, number) isn't expressible through drizzle's inArray. The resolved ids are
// then merged with any explicit ids and fetched in one inChunks-batched query, scoped by
// workspace and project visibility like every other issue read. Shape matches listIssues'
// items (customFields, no rollup/links) rather than getIssue's full shape, since loading
// rollup/links per issue here would be an N+1 the batch is meant to avoid.
export async function getIssuesBatch(ctx: ServiceCtx, raw: unknown) {
	const result = GetIssuesBatchSchema.safeParse(raw);
	if (!result.success) throw new ValidationError(result.error.flatten());
	const { refs = [], ids = [], includeBody } = result.data;

	const orm = drizzle(ctx.db, { schema });

	// PROJ-931 review: preserve the caller's request order (refs first, then ids, exactly
	// as given) and remember which literal string ("PROJ-42" or a raw id) each resolved id
	// came from, so an id that fails the visibility check below can still be reported back
	// under the identifier the caller actually used.
	const order: Array<{ requested: string; id: string | undefined }> = [];

	const refLike = [...refs, ...ids.filter((id) => ISSUE_REF_PATTERN.test(id))];
	const numbersByKey = new Map<string, number[]>();
	for (const ref of refLike) {
		const m = ref.match(ISSUE_REF_PATTERN);
		if (!m)
			throw new ValidationError({
				formErrors: [`Invalid ref: ${ref} (expected KEY-NUMBER)`],
				fieldErrors: {},
			});
		const nums = numbersByKey.get(m[1]) ?? [];
		nums.push(parseInt(m[2], 10));
		numbersByKey.set(m[1], nums);
	}
	// Canonical lookup key for a ref, so a zero-padded "PROJ-042" matches the resolved
	// "PROJ-42" the same way single get_issue does.
	const canonicalRef = (ref: string) => {
		const m = ref.match(ISSUE_REF_PATTERN) as RegExpMatchArray;
		return `${m[1]}-${parseInt(m[2], 10)}`;
	};

	// ref -> resolved id, filled in per project key below.
	const refToId = new Map<string, string>();
	for (const [key, numbers] of numbersByKey) {
		const rows = await inChunks(numbers, (chunk) =>
			orm
				.select({ id: schema.issues.id, number: schema.issues.number })
				.from(schema.issues)
				.innerJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
				.where(and(...issueRefConditions(ctx, key, inArray(schema.issues.number, chunk))))
		);
		for (const row of rows) refToId.set(`${key}-${row.number}`, row.id);
	}
	for (const ref of refs) order.push({ requested: ref, id: refToId.get(canonicalRef(ref)) });
	for (const id of ids) {
		order.push({
			requested: id,
			id: ISSUE_REF_PATTERN.test(id) ? refToId.get(canonicalRef(id)) : id,
		});
	}

	const allIds = Array.from(new Set(order.map((o) => o.id).filter((id): id is string => !!id)));

	let rowsById = new Map<string, Record<string, unknown>>();
	if (allIds.length > 0) {
		const visible = visibleProjectPredicate(ctx, schema.issues.projectId);
		const rows = await inChunks(allIds, (chunk) => {
			const conditions = [
				inArray(schema.issues.id, chunk),
				// PROJ-1099: scoped, but not index-driving (see workspaceScopeNoIndex).
				workspaceScopeNoIndex(schema.issues.workspaceId, ctx.workspaceId),
			];
			if (visible) conditions.push(visible);
			return orm
				.select(issueColumns(ctx))
				.from(schema.issues)
				.leftJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
				.leftJoin(schema.taskTypes, eq(schema.issues.typeId, schema.taskTypes.id))
				.leftJoin(schema.taskStatuses, eq(schema.issues.statusId, schema.taskStatuses.id))
				.where(and(...conditions));
		});

		const issueIds = (rows as Array<{ id: string }>).map((r) => r.id);
		const [customFieldsByIssue, assigneesByIssue, tagsByIssue] = await Promise.all([
			batchLoadCustomFields(ctx.db, ctx.workspaceId, issueIds),
			loadAssigneesByIssue(ctx, orm, issueIds),
			loadTagsByIssue(ctx, issueIds),
		]);
		rowsById = new Map(
			(rows as Array<Record<string, unknown>>).map((r) => {
				// Match list_issues: body only on request (PROJ-442) — 50 full bodies would
				// defeat the point of a token-saving batch call.
				const { body, ...withoutBody } = r;
				const base = includeBody ? { ...withoutBody, body } : withoutBody;
				return [
					r.id as string,
					{
						...base,
						customFields: customFieldsByIssue[r.id as string] ?? [],
						// Multiple assignees (Dec 2026): the full set, in display order.
						assignees: assigneesByIssue.get(r.id as string) ?? [],
						...tagFields(tagsByIssue.get(r.id as string)),
						url: buildIssueUrl(r),
					},
				];
			})
		);
	}

	// One item per distinct resolved+visible id, in first-requested order; every requested
	// ref/id that didn't resolve to an issue or isn't visible goes to `missing` instead —
	// under the identifier the caller used, never a resolved-but-invisible id.
	const items: Record<string, unknown>[] = [];
	const missing: string[] = [];
	const seen = new Set<string>();
	for (const entry of order) {
		const row = entry.id ? rowsById.get(entry.id) : undefined;
		if (!row) {
			if (!missing.includes(entry.requested)) missing.push(entry.requested);
			continue;
		}
		if (seen.has(entry.id as string)) continue;
		seen.add(entry.id as string);
		items.push(row);
	}

	return { items, missing };
}

async function resolveTypeId(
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

type CreateIssueData = z.infer<typeof CreateIssueSchema>;

// PROJ-870: build (without executing) the single INSERT that creates the issue row.
// status_category is bound directly from the category resolveStatus already read (no
// separate post-insert UPDATE re-looking it up), and RETURNING number hands back the
// atomically-allocated number without a follow-up SELECT. Kept as a raw ctx.db.prepare
// (like the pre-PROJ-870 version) since the number subquery isn't expressible through
// drizzle's insert builder.
function buildInsertIssueStatement(
	ctx: ServiceCtx,
	params: Readonly<{
		id: string;
		projectId: string;
		title: string;
		resolvedBody: string;
		resolvedStatusKey: string;
		resolvedStatusId: string | null;
		resolvedStatusCategory: string | null;
		priority: CreateIssueData["priority"];
		assigneeId: string | null;
		sprintId: string | null;
		parentId: string | null;
		resolvedTypeId: string | null;
		// PROJ-921: set when the issue is created straight into a ready status.
		readyAt: number | null;
		rank: string;
		now: number;
		attribution: ActionAttribution;
	}>
): D1PreparedStatement {
	// Atomic number allocation: the subquery for MAX(number) and the INSERT run as
	// a single SQLite statement, eliminating the read-then-write race that existed
	// when they were two separate operations. The UNIQUE index on (project_id, number)
	// is a hard safety net — see migration 0002_issue_number_unique.sql.
	return ctx.db
		.prepare(
			`INSERT INTO issues
			   (id, workspace_id, project_id, number, title, body, status, status_id,
			    status_category, priority, assignee_id, sprint_id, parent_id, type_id,
			    created_by_id, author_kind, agent_name, created_at, updated_at, dor_ready, dor_missing, ready_at,
			    rank)
			 VALUES
			   (?, ?, ?, (SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = ?),
			    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 RETURNING number`
		)
		.bind(
			params.id,
			ctx.workspaceId,
			params.projectId,
			params.projectId,
			params.title,
			params.resolvedBody,
			params.resolvedStatusKey,
			params.resolvedStatusId ?? null,
			params.resolvedStatusCategory ?? "",
			params.priority ?? "none",
			params.assigneeId ?? null,
			params.sprintId ?? null,
			params.parentId ?? null,
			params.resolvedTypeId,
			ctx.userId,
			// PROJ-396: stamped from the authenticated principal type, not a caller-supplied
			// field — see ServiceCtx.authKind and the issueComments.authorKind precedent (PROJ-328).
			params.attribution.authorKind,
			params.attribution.agentName,
			params.now,
			params.now,
			...dorColumns(params.resolvedBody),
			params.readyAt,
			params.rank
		);
}

const FTS_ROWID_OF_ISSUE = "(SELECT search_rowid FROM issues WHERE id = ? AND workspace_id = ?)";

function buildFtsInsertStatements(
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
function buildActivityInsertStatement(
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

async function resolveCreateIssueDeps(ctx: ServiceCtx, data: CreateIssueData, projectId: string) {
	const [parentCheck, typeRead, statusRead, cfRead] = await Promise.allSettled([
		data.parentId ? validateParent(ctx, data.parentId, null) : undefined,
		resolveTypeId(ctx, data.typeId),
		resolveStatus(ctx, data.statusId, data.status),
		data.customFields
			? validateCustomFields(ctx.db, ctx.workspaceId, { projectId }, data.customFields)
			: { writes: [], clears: [] },
	]);
	settledValue(parentCheck);
	const resolvedTypeId = settledValue(typeRead);
	const {
		id: resolvedStatusId,
		key: resolvedStatusKey,
		category: resolvedStatusCategory,
		isReviewStep: resolvedIsReviewStep,
	} = settledValue(statusRead);
	const { writes: cfWrites } = settledValue(cfRead);

	return {
		resolvedTypeId,
		resolvedStatusId,
		resolvedStatusKey,
		resolvedStatusCategory,
		resolvedIsReviewStep,
		cfWrites,
	};
}

async function resolveTypeNameParam(
	ctx: ServiceCtx,
	type: string | undefined,
	typeId: string | null | undefined
): Promise<string | null | undefined> {
	if (type === undefined) return typeId;
	const orm = drizzle(ctx.db, { schema });
	const types = await orm
		.select({ id: schema.taskTypes.id, key: schema.taskTypes.key, name: schema.taskTypes.name })
		.from(schema.taskTypes)
		.where(eq(schema.taskTypes.workspaceId, ctx.workspaceId));
	const wanted = type.trim().toLowerCase();
	const match =
		types.find((t) => t.key.toLowerCase() === wanted) ??
		types.find((t) => t.name.toLowerCase() === wanted);
	if (!match) {
		const valid = types.map((t) => t.key).sort();
		throw new ValidationError({
			formErrors: [],
			fieldErrors: { type: [`Unknown type "${type}". Valid: ${valid.join(", ")}`] },
		});
	}
	if (typeId && typeId !== match.id) {
		throw new ValidationError({
			formErrors: [],
			fieldErrors: { type: [`type "${type}" conflicts with typeId; pass only one`] },
		});
	}
	return match.id;
}

export async function createIssue(ctx: ServiceCtx, raw: unknown) {
	const prepared = await prepareCreateIssue(ctx, raw);
	const { results, ranks } = await writeAtTop(ctx, 1, ([rank]) => prepared.statements(rank));
	return { ...(await prepared.finish(insertedNumber(results[0]))), rank: ranks[0] };
}

export async function createIssues(ctx: ServiceCtx, raw: unknown) {
	const parsed = CreateIssuesSchema.safeParse(raw);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const projectId = await resolveProjectIdParam(ctx, parsed.data.projectId);
	await requireProjectWrite(ctx, projectId);
	const project = await drizzle(ctx.db, { schema })
		.select({ key: schema.projects.key })
		.from(schema.projects)
		.where(and(eq(schema.projects.id, projectId), eq(schema.projects.workspaceId, ctx.workspaceId)))
		.get();
	if (!project) throw new NotFoundError("Project not found");

	const roles: ProjectRoleCache = new Map();
	const prepared = await Promise.all(
		parsed.data.items.map((item) =>
			prepareCreateIssue(ctx, { ...item, projectId }, projectId, roles).then(
				(ok) => ({ ok }),
				(e) => ({ error: toItemError(e) })
			)
		)
	);
	// Later items land higher, as if each were created at the top after the one before.
	const okCount = prepared.filter((p) => "ok" in p).length;
	let insertAt: number[] = [];
	let rankOf: string[] = [];
	const written =
		okCount === 0
			? []
			: (
					await writeAtTop(ctx, okCount, (ranks) => {
						const statements: D1PreparedStatement[] = [];
						let k = 0;
						rankOf = [];
						insertAt = prepared.map((p, i) => {
							if (!("ok" in p)) return -1;
							const at = statements.length;
							rankOf[i] = ranks[okCount - 1 - k++];
							statements.push(...p.ok.statements(rankOf[i]));
							return at;
						});
						return statements;
					})
				).results;
	const results = await Promise.all(
		prepared.map(async (p, i) => {
			if (!("ok" in p)) return p;
			const created = await p.ok.finish(insertedNumber(written[insertAt[i]]));
			return { ref: `${project.key}-${created.number}`, ...created, rank: rankOf[i] };
		})
	);
	return { results };
}

function insertedNumber(result: D1Result | undefined): number | undefined {
	return (result?.results as Array<{ number: number }> | undefined)?.[0]?.number;
}

type CreatedIssue = {
	id: string;
	number: number | undefined;
	commentId?: string;
	linkIds?: string[];
	needsAudit?: boolean;
	followUp?: { id: string; ref: string };
	followUpError?: string;
};

async function prepareCreateIssue(
	ctx: ServiceCtx,
	raw: unknown,
	checkedProjectId?: string,
	roles?: ProjectRoleCache
): Promise<{
	statements: (rank: string) => D1PreparedStatement[];
	finish: (number: number | undefined) => Promise<CreatedIssue>;
}> {
	const result = CreateIssueSchema.safeParse(raw);
	if (!result.success) throw new ValidationError(result.error.flatten());
	const projectId = await resolveProjectIdParam(ctx, result.data.projectId);
	const parentId = result.data.parentId
		? await resolveIssueIdParam(ctx, result.data.parentId)
		: result.data.parentId;
	const typeId = await resolveTypeNameParam(ctx, result.data.type, result.data.typeId);
	const data = { ...result.data, projectId, parentId, typeId };
	const { title, body, priority, labels, agentSessionId, completionReport, comment } = data;
	// Multiple assignees (Dec 2026): assigneeIds governs when present; a lone
	// assigneeId is a one-element set. issues.assignee_id stores the first.
	const assigneeIds = normalizeAssigneeIds(data);

	if (projectId !== checkedProjectId) await requireProjectWrite(ctx, projectId);

	// PROJ-785: every assignee must be a member of this workspace — otherwise we'd
	// persist a dangling or wrong-workspace user reference. One chunked query for
	// the whole set (see requireWorkspaceMembers).
	if (assigneeIds && assigneeIds.length > 0) {
		await requireWorkspaceMembers(
			ctx,
			assigneeIds,
			data.assigneeIds !== undefined ? "assigneeIds" : "assigneeId"
		);
	}

	// A sprint must belong to the issue's project — a sprint from another project
	// would silently file the issue under the wrong plan.
	if (data.sprintId) {
		await validateSprintForProject(ctx, data.sprintId, projectId);
	}

	const {
		resolvedTypeId,
		resolvedStatusId,
		resolvedStatusKey,
		resolvedStatusCategory,
		resolvedIsReviewStep,
		cfWrites,
	} = await resolveCreateIssueDeps(ctx, data, projectId);

	const id = crypto.randomUUID();
	const nowTs = now();
	const resolvedBody = body ?? "";
	const readyAt = isOpenPastBacklog(resolvedStatusKey, resolvedStatusCategory) ? nowTs : null;
	const enteringDone = isDoneState(resolvedStatusCategory, resolvedStatusKey);
	const reporting = resolvedIsReviewStep || enteringDone;
	if (completionReport && !reporting) {
		throw new ValidationError({
			formErrors: [],
			fieldErrors: {
				completionReport: ["completionReport only applies when creating in in_review or done"],
			},
		});
	}
	if (agentSessionId && reporting && !completionReport) {
		throw new ValidationError({
			formErrors: [],
			fieldErrors: {
				completionReport: [
					"A create with agentSessionId into in_review or done requires completionReport (summary and verification)",
				],
			},
		});
	}

	const [linkPlan, agentWork, attribution] = await Promise.all([
		data.links ? prepareNewIssueLinks(ctx, id, data.links, roles) : undefined,
		agentSessionId && reporting ? readAgentWorkFlags(ctx, id, agentSessionId) : undefined,
		resolveActionAttribution(ctx, agentSessionId),
	]);

	const blank: ExistingIssue = {
		id,
		parentId: parentId ?? null,
		typeId: resolvedTypeId,
		title,
		body: resolvedBody,
		status: "",
		statusCategory: null,
		readyAt,
		claimedAt: null,
		doneAt: null,
		completionReportAt: null,
		inReviewAt: null,
		reviewBounceCount: 0,
		statusIsReviewStep: false,
	};
	const category = resolvedStatusCategory ?? undefined;
	const stamps: SetValues = {
		...buildCompletedAtTransition(blank, resolvedStatusKey, category),
		...buildFlowTimestampTransitions(blank, resolvedStatusKey, category, resolvedIsReviewStep),
		...buildReviewTransitions(blank, {
			resolvedStatusKey,
			newStatusCategory: category,
			newIsReviewStep: resolvedIsReviewStep,
			enteringInReview: resolvedIsReviewStep,
			enteringDone,
		}).setValues,
	};
	if (completionReport) stamps.completionReportAt = nowTs;
	// Same rule as computeNeedsAudit: a live session, or an agent credential supplying a
	// report (a new issue has never been leased).
	const agentInitiated =
		agentWork?.sessionLive || (isAgentCredential(ctx) && Boolean(completionReport));
	if (agentInitiated && enteringDone) {
		stamps.needsAudit =
			!completionReport || !isExternallyVerifiableEvidence(completionReport.verification);
	}

	const orm = drizzle(ctx.db, { schema });
	const reportCommentId = completionReport ? crypto.randomUUID() : undefined;
	const commentId = comment ? crypto.randomUUID() : undefined;

	// PROJ-870: everything below is independent of everything above it having already
	// happened (all validation/resolution reads are done), so the issue INSERT (with its
	// status_category computed inline and its allocated number returned), the FTS mirror
	// insert, the custom-field upserts, and the activity-log insert all go in one
	// ctx.db.batch() — one D1 round trip instead of up to 6 sequential ones. The rank is
	// bound last (PROJ-1188): it comes from a MIN(rank) read the caller retries on a race.
	const insertWithRank = (rank: string) =>
		buildInsertIssueStatement(ctx, {
			id,
			projectId,
			title,
			resolvedBody,
			resolvedStatusKey,
			resolvedStatusId,
			resolvedStatusCategory,
			priority,
			assigneeId: assigneeIds?.[0] ?? null,
			sprintId: data.sprintId ?? null,
			parentId: parentId ?? null,
			resolvedTypeId,
			readyAt,
			rank,
			now: nowTs,
			attribution,
		});
	const statements: D1PreparedStatement[] = [
		...buildFtsInsertStatements(ctx, id, title, resolvedBody),
		...buildIssueTagStatements(ctx, {
			issueId: id,
			projectId,
			names: labels ?? [],
			replace: false,
		}),
		...(assigneeIds !== undefined ? buildAssigneeSetStatements(ctx, id, assigneeIds) : []),
		...buildCustomFieldUpsertStatements(ctx.db, id, cfWrites),
		buildActivityInsertStatement(ctx, orm, {
			entityType: "issue",
			entityId: id,
			action: "created",
			attribution,
		}),
	];
	if (Object.keys(stamps).length > 0) {
		statements.push(
			toD1Statement(
				ctx,
				orm
					.update(schema.issues)
					.set(stamps)
					.where(and(eq(schema.issues.id, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
					.toSQL()
			)
		);
	}
	if (reportCommentId && completionReport) {
		statements.push(
			buildAddCommentInsertStatement(ctx, orm, {
				id: reportCommentId,
				issueId: id,
				body: completionReportCommentBody(completionReport, false),
				now: nowTs,
				attribution,
			})
		);
	}
	if (commentId && comment) {
		statements.push(
			buildAddCommentInsertStatement(ctx, orm, {
				id: commentId,
				issueId: id,
				body: comment,
				now: nowTs,
				attribution,
			})
		);
	}
	if (linkPlan) statements.push(...linkPlan.statements);
	if (agentSessionId) statements.push(buildTouchAgentHeartbeatStatement(ctx, agentSessionId));

	return { statements: (rank: string) => [insertWithRank(rank), ...statements], finish };

	async function finish(number: number | undefined) {
		await broadcastWorkspaceEvent(ctx, {
			type: "issue.created",
			projectId: data.projectId,
			data: { id, number, title: data.title, status: resolvedStatusKey ?? "todo" },
		});
		for (const cid of [reportCommentId, commentId]) {
			if (!cid) continue;
			await broadcastWorkspaceEvent(ctx, {
				type: "comment.created",
				projectId,
				data: { id: cid, issueId: id, authorId: ctx.userId },
			});
		}

		let followUp: { id: string; ref: string } | undefined;
		let followUpError: string | undefined;
		if (enteringDone && completionReport?.remainder) {
			try {
				followUp = await createRemainderFollowUp(
					ctx,
					orm,
					{ ...blank, projectId },
					completionReport.remainder
				);
			} catch (e) {
				followUpError = `Issue created as done, but the follow-up for the remainder could not be created: ${
					e instanceof Error ? e.message : String(e)
				}. Create it manually.`;
			}
		}

		return {
			id,
			number,
			...(commentId ? { commentId } : {}),
			...(linkPlan ? { linkIds: linkPlan.ids } : {}),
			...(stamps.needsAudit ? { needsAudit: true } : {}),
			...(followUp ? { followUp } : {}),
			...(followUpError ? { followUpError } : {}),
		};
	}
}

async function requireProjectWrite(ctx: ServiceCtx, projectId: string): Promise<void> {
	await requireProjectInWorkspace(ctx, projectId);
	if (!isWorkspaceAdmin(ctx.role)) {
		const projRole = await effectiveProjectRole(ctx, projectId);
		if (projRole === null) throw new NotFoundError("Project not found");
		if (!canWriteProject(projRole)) throw new ForbiddenError("Insufficient permissions");
	}
}

type UpdateIssueData = z.infer<typeof UpdateIssueSchema>;
type ExistingIssue = {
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
type SetValues = Record<string, any>;

function buildSimpleFields(data: UpdateIssueData): SetValues {
	const setValues: SetValues = {};
	if (data.title !== undefined) setValues.title = data.title;
	if (data.body !== undefined) {
		setValues.body = data.body;
		// PROJ-859: keep the stored definition-of-ready result in step with the body.
		const [dorReady, dorMissing] = dorColumns(data.body);
		setValues.dorReady = dorReady;
		setValues.dorMissing = dorMissing;
	}
	if (data.priority !== undefined) setValues.priority = data.priority;
	if ("assigneeId" in data) setValues.assigneeId = data.assigneeId ?? null;
	if ("sprintId" in data) setValues.sprintId = data.sprintId ?? null;
	if ("parentId" in data) setValues.parentId = data.parentId ?? null;
	return setValues;
}

// PROJ-212: stamp completed_at when an issue first enters a done-category
// status, clear it when it leaves. We keep the original completion time if
// the issue was already done and is merely re-saved. Done is detected from
// either the configured status category or the legacy `status` enum, so it
// works whether or not the workspace uses custom task statuses.
function buildCompletedAtTransition(
	existing: ExistingIssue,
	resolvedStatusKey: string,
	newStatusCategory: string | undefined
): SetValues {
	const wasDone = existing.statusCategory === "done" || existing.status === "done";
	const isDone = newStatusCategory === "done" || resolvedStatusKey === "done";
	if (isDone && !wasDone) return { completedAt: now() };
	if (!isDone && wasDone) return { completedAt: null };
	return {};
}

// PROJ-252 flow metrics: stamp ready_at/claimed_at/done_at the first time an issue
// enters the corresponding state, using the same category-or-legacy-key detection as
// applyCompletedAtTransition. Unlike completed_at these are write-once — never cleared
// on re-entry — so lead/cycle time still reflects rework after a reopen. "Ready" isn't
// its own status_category (backlog and todo share category 'todo'), so it's detected
// from the legacy `status` key instead: any status other than 'backlog'.
function isClaimedState(
	category: string | null | undefined,
	key: string | null | undefined,
	isReviewStep: boolean
): boolean {
	return category === "in_progress" || key === "in_progress" || isReviewStep;
}

function isDoneState(category: string | null | undefined, key: string | null | undefined): boolean {
	return category === "done" || key === "done";
}

function isCancelledState(
	category: string | null | undefined,
	key: string | null | undefined
): boolean {
	return category === "cancelled" || key === "cancelled";
}

// PROJ-921: an issue becomes "ready" when it leaves backlog for an open status —
// todo/ready, or straight into in_progress (PROJ-252: a fast-tracked issue was ready the
// moment it was picked up, so its lead time equals its cycle time). Going straight from
// backlog to done or cancelled in one update is NOT a ready transition: that issue never
// waited to be worked, and used to get ready_at = done_at, a 0s lead time that dragged
// the median to zero. Issues created in an open non-backlog status are ready from creation.
function isOpenPastBacklog(key: string, category: string | null | undefined): boolean {
	if (key === "backlog" || key === "cancelled" || category === "cancelled") return false;
	return !isDoneState(category, key);
}

function buildFlowTimestampTransitions(
	existing: ExistingIssue,
	resolvedStatusKey: string,
	newStatusCategory: string | undefined,
	newIsReviewStep: boolean
): SetValues {
	const setValues: SetValues = {};

	if (existing.readyAt == null && isOpenPastBacklog(resolvedStatusKey, newStatusCategory)) {
		setValues.readyAt = now();
	}

	const wasClaimed = isClaimedState(
		existing.statusCategory,
		existing.status,
		existing.statusIsReviewStep
	);
	const isClaimed = isClaimedState(newStatusCategory, resolvedStatusKey, newIsReviewStep);
	if (isClaimed && !wasClaimed && existing.claimedAt == null) setValues.claimedAt = now();

	const wasDone = isDoneState(existing.statusCategory, existing.status);
	const isDone = isDoneState(newStatusCategory, resolvedStatusKey);
	if (isDone && !wasDone && existing.doneAt == null) setValues.doneAt = now();

	return setValues;
}

// PROJ-328 (collaboration-shape metrics): stamp in_review_at the first time an issue
// enters a review status (write-once, same rule as applyFlowTimestampTransitions), and
// count a bounce every time it leaves review back to non-review, non-done — the "a human
// sent it back for more work" signal for the human-interventions metric. "Entering
// review" is detected the same way the review gate (PROJ-292) detects it: isReviewStatusKey,
// not status_category (there is no dedicated in_review category).
//
// PROJ-334: also reports whether this specific transition is a "gate rejection" —
// in_review -> in_progress, narrower than reviewBounceCount above (which also counts
// review -> cancelled as a bounce). The factory-health tile wants the literal rework
// signal the ticket names ("in_review -> in_progress bounces"), not "left review for any
// reason", so review -> cancelled (the issue was killed, not sent back for more work)
// must not count here even though it still increments the aggregate.
function buildReviewTransitions(
	existing: ExistingIssue,
	transition: Readonly<{
		resolvedStatusKey: string;
		newStatusCategory: string | undefined;
		newIsReviewStep: boolean;
		enteringInReview: boolean;
		enteringDone: boolean;
	}>
): { setValues: SetValues; isGateRejection: boolean } {
	const { resolvedStatusKey, newStatusCategory, newIsReviewStep, enteringInReview, enteringDone } =
		transition;
	const setValues: SetValues = {};
	if (enteringInReview && existing.inReviewAt == null) setValues.inReviewAt = now();

	const wasInReview = existing.statusIsReviewStep;
	const leavingReviewNotDone = wasInReview && !newIsReviewStep && !enteringDone;
	if (leavingReviewNotDone) setValues.reviewBounceCount = existing.reviewBounceCount + 1;

	const isGateRejection =
		leavingReviewNotDone &&
		(newStatusCategory === "in_progress" || resolvedStatusKey === "in_progress");
	return { setValues, isGateRejection };
}

function assertCompletionReportPresent(data: UpdateIssueData): void {
	if (!data.completionReport) {
		throw new ValidationError({
			formErrors: [],
			fieldErrors: {
				completionReport: [
					"completionReport.summary and completionReport.verification are required for an agent to enter review (PROJ-254)",
				],
			},
		});
	}
}

// Pure classification of what this status change is entering, shared by the gate
// (what to enforce) and the completion-report stamp (PROJ-293 — stamp/post only on a
// real transition, not on any update that happens to carry a completionReport).
//
// PROJ-749 (supersedes PROJ-292's /review/i key match): a review step is the status's
// explicit task_statuses.is_review_step flag. Matching the key let any status merely
// *named* like a review ("contract_review", "legal_review") acquire the completion-report
// gate and pollute review flow metrics. Migration 0061 backfilled the flag from the old
// rule, so existing custom review statuses ("code_review", "peer_review") keep the gate.
function classifyStatusTransition(
	existing: ExistingIssue,
	resolvedStatusKey: string,
	newStatusCategory: string | undefined,
	newIsReviewStep: boolean
): { enteringInReview: boolean; enteringDone: boolean } {
	const wasInReview = existing.statusIsReviewStep;
	const enteringInReview = newIsReviewStep && !wasInReview;

	const wasDone = existing.statusCategory === "done" || existing.status === "done";
	const enteringDone = (newStatusCategory === "done" || resolvedStatusKey === "done") && !wasDone;
	return { enteringInReview, enteringDone };
}

// PROJ-254/287/289/292, relaxed by PROJ-375: entering review while an agent holds a
// live lease requires a completion report; the done-report requirement applies only
// to issues an agent has actually worked, so ordinary human closes (duplicates,
// won't-fix, chores) aren't blocked. PROJ-375 removed the old hard block on an agent
// (live lease) transitioning to done — agents can close freely now; see
// computeNeedsAudit below for the audit-after-the-fact replacement.
async function assertReviewGate(
	data: UpdateIssueData,
	existing: ExistingIssue,
	transition: Readonly<{ enteringInReview: boolean; enteringDone: boolean }>,
	reads: StatusReads
): Promise<void> {
	const { enteringInReview, enteringDone } = transition;
	if (!enteringInReview && !enteringDone) return;

	if (enteringInReview) {
		const hasLiveAgentLease = (await agentFlags(reads)).liveLease;
		if (hasLiveAgentLease) {
			assertCompletionReportPresent(data);
		}
	}

	if (enteringDone) {
		const everAgentWorked = (await agentFlags(reads)).everLeased;
		if (everAgentWorked && existing.completionReportAt == null && !data.completionReport) {
			throw new ValidationError({
				formErrors: [
					"A completion report is required before an agent-worked issue can be marked done (PROJ-254)",
				],
				fieldErrors: {},
			});
		}
	}
}

// PROJ-375: audit-after-the-fact replacement for the removed done-gate block. Only
// flags a call that's actually agent-initiated. Two things make it so:
//   - a live agent session: `sessionLive` checks the session is real and live, not just
//     a self-declared string; or
//   - an agent credential (a token or OAuth grant, never a browser login) that either
//     closes an issue an agent has worked or supplies a completion report. This is what
//     stops a caller dodging the flag by leaving agentSessionId out: the credential type
//     comes from the auth middleware, not from the caller.
// A browser (human) close is never flagged, and neither is an agent credential closing a
// never-leased issue with no report (duplicates, chores).
function isAgentCredential(ctx: ServiceCtx): boolean {
	return ctx.authKind === "agent";
}

async function computeNeedsAudit(
	ctx: ServiceCtx,
	data: UpdateIssueData,
	reads: StatusReads
): Promise<boolean> {
	const agentCredential = isAgentCredential(ctx);
	if (!data.agentSessionId && !agentCredential) return false;
	const flags = await agentFlags(reads);
	const agentInitiated =
		(Boolean(data.agentSessionId) && flags.sessionLive) ||
		(agentCredential && (flags.everLeased || Boolean(data.completionReport)));
	if (!agentInitiated) return false;
	if (!data.completionReport) return true;
	return !isExternallyVerifiableEvidence(data.completionReport.verification);
}

type StatusReads = {
	status?: ReturnType<typeof resolveStatus>;
	flags?: Promise<AgentWorkFlags | undefined>;
};

function startedEarly<T>(p: Promise<T>): Promise<T> {
	p.catch(() => {});
	return p;
}

async function agentFlags(reads: StatusReads): Promise<AgentWorkFlags> {
	const flags = await reads.flags;
	if (!flags) throw new Error("updateIssue: agent work flags were not read");
	return flags;
}

async function applyStatusFields(
	ctx: ServiceCtx,
	data: UpdateIssueData,
	existing: ExistingIssue,
	reads: StatusReads
): Promise<{
	setValues: SetValues;
	reviewOrDoneTransition: boolean;
	enteringDone: boolean;
	// PROJ-962: closed (done/cancelled) now and not before — unlike `closing`, a re-save of an
	// already-closed issue doesn't count, so it can't re-trigger the parent-epic check.
	enteringClosed: boolean;
	gateRejectionStatement: D1PreparedStatement | null;
	// PROJ-928: resolved to done/cancelled by category OR legacy key — a workspace with
	// no custom task_statuses row backing this key has category === null (see
	// resolveStatus), so status_category alone would miss the legacy-key case.
	closing: boolean;
	// PROJ-1177: the status linked feedback moves to, or null when done/cancelled/open is unchanged.
	feedbackStatus: string | null;
}> {
	if (data.status === undefined && !("statusId" in data)) {
		return {
			setValues: {},
			reviewOrDoneTransition: false,
			enteringDone: false,
			enteringClosed: false,
			gateRejectionStatement: null,
			closing: false,
			feedbackStatus: null,
		};
	}

	// PROJ-870: resolveStatus returns the category from the same row lookup that resolves
	// the status id/key, replacing the separate fetchStatusCategory re-query of that id and
	// the COALESCE((SELECT category ...)) subquery that used to sit in the UPDATE.
	const resolved = await (reads.status ??
		resolveStatus(ctx, "statusId" in data ? data.statusId : undefined, data.status));
	const { id: resolvedStatusId, key: resolvedStatusKey } = resolved;
	const newStatusCategory = resolved.category ?? undefined;

	const newIsReviewStep = resolved.isReviewStep;
	const transition = classifyStatusTransition(
		existing,
		resolvedStatusKey,
		newStatusCategory,
		newIsReviewStep
	);
	await assertReviewGate(data, existing, transition, reads);

	const setValues: SetValues = {
		status: resolvedStatusKey,
		statusId: resolvedStatusId,
		statusCategory: resolved.category ?? "",
	};
	if (transition.enteringDone) {
		setValues.needsAudit = await computeNeedsAudit(ctx, data, reads);
	}

	Object.assign(
		setValues,
		buildCompletedAtTransition(existing, resolvedStatusKey, newStatusCategory)
	);
	Object.assign(
		setValues,
		buildFlowTimestampTransitions(existing, resolvedStatusKey, newStatusCategory, newIsReviewStep)
	);
	const { setValues: reviewSetValues, isGateRejection } = buildReviewTransitions(existing, {
		resolvedStatusKey,
		newStatusCategory,
		newIsReviewStep,
		enteringInReview: transition.enteringInReview,
		enteringDone: transition.enteringDone,
	});
	Object.assign(setValues, reviewSetValues);
	// PROJ-334/PROJ-870: recorded as its own event, built here but not executed — folded
	// into the caller's single ctx.db.batch() alongside the issue UPDATE. Batching it
	// (rather than the pre-PROJ-870 stray extra await) is strictly safer than before: the
	// batch is one atomic transaction, so the rejection row and the status change can no
	// longer disagree (either both land or neither does), whereas the old comment's "a
	// stray extra row on a later failure is harmless" was tolerating exactly the gap this
	// closes.
	const gateRejectionStatement = isGateRejection
		? ctx.db
				.prepare(
					"INSERT INTO issue_gate_rejections (id, workspace_id, issue_id, occurred_at) VALUES (?, ?, ?, ?)"
				)
				.bind(crypto.randomUUID(), ctx.workspaceId, existing.id, now())
		: null;

	return {
		setValues,
		reviewOrDoneTransition: transition.enteringInReview || transition.enteringDone,
		enteringDone: transition.enteringDone,
		enteringClosed:
			(isDoneState(newStatusCategory, resolvedStatusKey) ||
				isCancelledState(newStatusCategory, resolvedStatusKey)) &&
			!isDoneState(existing.statusCategory, existing.status) &&
			!isCancelledState(existing.statusCategory, existing.status),
		gateRejectionStatement,
		closing:
			isDoneState(newStatusCategory, resolvedStatusKey) ||
			isCancelledState(newStatusCategory, resolvedStatusKey),
		feedbackStatus: feedbackStatusForChange(
			closeState(existing.statusCategory, existing.status),
			closeState(newStatusCategory, resolvedStatusKey)
		),
	};
}

function closeState(
	category: string | null | undefined,
	key: string | null | undefined
): "done" | "cancelled" | "open" {
	if (isDoneState(category, key)) return "done";
	return isCancelledState(category, key) ? "cancelled" : "open";
}

// PROJ-1177: not `enteringClosed`, which is false for done <-> cancelled.
function feedbackStatusForChange(
	from: ReturnType<typeof closeState>,
	to: ReturnType<typeof closeState>
): string | null {
	if (from === to) return null;
	if (to === "done") return "resolved";
	return to === "cancelled" ? "declined" : "actioned";
}

function now(): number {
	return Math.floor(Date.now() / 1000);
}

// The completion report is posted as a comment, so the formatted body has to satisfy the
// comment body limit. addComment used to enforce that (after the issue UPDATE had already
// been written); the batched insert doesn't re-validate, so check it here, before the
// batch, and fail the whole update with a 400 instead of storing an oversize comment.
function completionReportCommentBody(
	report: Parameters<typeof formatCompletionReportComment>[0],
	revised = false
): string {
	const body = formatCompletionReportComment(report, revised);
	const max = AddCommentSchema.shape.body.maxLength;
	if (max !== null && body.length > max) {
		throw new ValidationError({
			formErrors: [],
			fieldErrors: {
				completionReport: [
					`Completion report is too long: it is posted as a comment, which is limited to ${max} characters (this one formats to ${body.length})`,
				],
			},
		});
	}
	return body;
}

function formatCompletionReportComment(
	report: Readonly<{
		summary: string;
		verification: string;
		prLink?: string;
		remainder?: string;
	}>,
	revised = false
): string {
	const lines = [
		revised ? "**Completion report (revised)**" : "**Completion report**",
		"",
		`**Summary:** ${report.summary}`,
		"",
		`**Verification:** ${report.verification}`,
	];
	if (report.prLink) lines.push("", `**PR:** ${report.prLink}`);
	if (report.remainder) lines.push("", `**Remainder (not done):** ${report.remainder}`);
	return lines.join("\n");
}

// PROJ-571: changing an epic's type away from Epic silently orphans its children
// from the epic UI/rollups (parentId is untouched, but nothing surfaces the epic
// view for them anymore). Block it at the service layer so REST and MCP both get
// the guard, rather than only a frontend confirm dialog.
async function assertNotDemotingEpicWithChildren(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	existing: ExistingIssue,
	newTypeId: string | null
): Promise<void> {
	if (!existing.typeId || existing.typeId === newTypeId) return;

	const currentType = await orm
		.select({ key: schema.taskTypes.key })
		.from(schema.taskTypes)
		.where(
			and(
				eq(schema.taskTypes.id, existing.typeId),
				eq(schema.taskTypes.workspaceId, ctx.workspaceId)
			)
		)
		.get();
	if (currentType?.key !== "epic") return;

	const childCount = await orm.$count(
		schema.issues,
		and(eq(schema.issues.parentId, existing.id), eq(schema.issues.workspaceId, ctx.workspaceId))
	);
	if (childCount > 0) {
		throw new ValidationError({
			formErrors: [
				"Cannot change type: this epic still has child issues — move or remove them first",
			],
			fieldErrors: {},
		});
	}
}

async function buildUpdateSetValues(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	data: UpdateIssueData,
	existing: ExistingIssue,
	reads: StatusReads
): Promise<{
	setValues: SetValues;
	recordCompletionReport: boolean;
	reviseCompletionReport: boolean;
	enteringDone: boolean;
	enteringClosed: boolean;
	gateRejectionStatement: D1PreparedStatement | null;
	closing: boolean;
	feedbackStatus: string | null;
}> {
	const setValues: SetValues = { updatedAt: now(), ...buildSimpleFields(data) };
	const statusFields = await applyStatusFields(ctx, data, existing, reads);
	Object.assign(setValues, statusFields.setValues);
	const reviewOrDoneTransition = statusFields.reviewOrDoneTransition;
	if ("typeId" in data) {
		const resolvedTypeId = await resolveTypeId(ctx, data.typeId);
		await assertNotDemotingEpicWithChildren(ctx, orm, existing, resolvedTypeId);
		setValues.typeId = resolvedTypeId;
	}
	// PROJ-293: only stamp/post the report when the issue actually transitions into
	// review or done — a title-only update carrying a completionReport must not
	// pre-stamp completion_report_at (which would later satisfy the human-done gate).
	const recordCompletionReport = Boolean(data.completionReport) && reviewOrDoneTransition;
	if (recordCompletionReport) {
		setValues.completionReportAt = now();
	}
	const statusMoves =
		"statusId" in data || (data.status !== undefined && data.status !== existing.status);
	const reviseCompletionReport =
		Boolean(data.completionReport) &&
		!reviewOrDoneTransition &&
		!statusMoves &&
		(isDoneState(existing.statusCategory, existing.status) || existing.statusIsReviewStep);
	if (reviseCompletionReport && (data.agentSessionId || isAgentCredential(ctx))) {
		if (isDoneState(existing.statusCategory, existing.status)) {
			setValues.needsAudit = await computeNeedsAudit(ctx, data, reads);
		}
	}
	if (data.completionReport && !statusMoves && !reviseCompletionReport && !recordCompletionReport) {
		throw new ValidationError({
			formErrors: [],
			fieldErrors: {
				completionReport: [
					"completionReport only applies when entering in_review/done, or revising a finished issue",
				],
			},
		});
	}
	return {
		setValues,
		recordCompletionReport,
		reviseCompletionReport,
		enteringDone: statusFields.enteringDone,
		enteringClosed: statusFields.enteringClosed,
		gateRejectionStatement: statusFields.gateRejectionStatement,
		closing: statusFields.closing,
		feedbackStatus: statusFields.feedbackStatus,
	};
}

// PROJ-870: build (without executing) the FTS delete+insert pair using title/body already
// known from the caller (either the new value being written, or the existing row's value
// fetched alongside `existing` at the top of updateIssue) — no re-SELECT of the row that
// was just written, unlike the pre-PROJ-870 version.
function buildFtsReindexStatements(
	ctx: ServiceCtx,
	id: string,
	title: string,
	body: string
): D1PreparedStatement[] {
	return [
		ctx.db
			.prepare(`DELETE FROM issues_fts WHERE rowid = ${FTS_ROWID_OF_ISSUE}`)
			.bind(id, ctx.workspaceId),
		...buildFtsInsertStatements(ctx, id, title, body),
	];
}

// PROJ-869: body can be arbitrarily large and is already persisted on the issue row
// itself and re-indexed into issues_fts on every update — storing it again in `diff`
// (kept for the activity retention window) is the dominant source of the `activity`
// table's growth. Record just that body changed, not the text itself; every other field
// here is a small scalar, so those keep recording the actual (new) value.
function buildUpdateDiffCore(data: UpdateIssueData): Record<string, unknown> {
	const diff: Record<string, unknown> = {};
	if (data.title !== undefined) diff.title = data.title;
	if (data.body !== undefined) diff.bodyChanged = true;
	if (data.status !== undefined) diff.status = data.status;
	if (data.priority !== undefined) diff.priority = data.priority;
	if (data.labels !== undefined) diff.labels = data.labels;
	return diff;
}

function buildUpdateDiffRefs(data: UpdateIssueData): Record<string, unknown> {
	const diff: Record<string, unknown> = {};
	if ("statusId" in data) diff.statusId = data.statusId ?? null;
	if ("assigneeId" in data) diff.assigneeId = data.assigneeId ?? null;
	// Multiple assignees (Dec 2026): the whole set, in display order.
	if (data.assigneeIds !== undefined) diff.assigneeIds = data.assigneeIds;
	if ("sprintId" in data) diff.sprintId = data.sprintId ?? null;
	if ("parentId" in data) diff.parentId = data.parentId ?? null;
	if ("typeId" in data) diff.typeId = data.typeId ?? null;
	if (data.customFields !== undefined) diff.customFields = data.customFields;
	return diff;
}

// The issue fields updateIssue's checks and writes need, plus its current status's
// review-step flag.
function fetchExistingForUpdate(ctx: ServiceCtx, orm: ReturnType<typeof drizzle>, id: string) {
	return orm
		.select({
			id: schema.issues.id,
			projectId: schema.issues.projectId,
			parentId: schema.issues.parentId,
			typeId: schema.issues.typeId,
			title: schema.issues.title,
			body: schema.issues.body,
			status: schema.issues.status,
			statusCategory: schema.issues.statusCategory,
			readyAt: schema.issues.readyAt,
			claimedAt: schema.issues.claimedAt,
			doneAt: schema.issues.doneAt,
			completionReportAt: schema.issues.completionReportAt,
			inReviewAt: schema.issues.inReviewAt,
			reviewBounceCount: schema.issues.reviewBounceCount,
			statusReviewFlag: schema.taskStatuses.isReviewStep,
		})
		.from(schema.issues)
		.leftJoin(
			schema.taskStatuses,
			and(
				eq(schema.taskStatuses.id, schema.issues.statusId),
				eq(schema.taskStatuses.workspaceId, ctx.workspaceId)
			)
		)
		.where(and(eq(schema.issues.id, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
		.get();
}

// PROJ-1018: resolveStatus may answer from a cached status list that is up to 60 s stale.
// If the status was deleted in that window, issues.status_id's foreign key rejects the
// write; report it like any other unknown status rather than as an internal error.
const STALE_BODY_MARKER = "__projektor_stale_issue_body__";

function issueBodyGuard(ctx: ServiceCtx, id: string, body: string): D1PreparedStatement {
	return ctx.db
		.prepare(
			`SELECT CASE WHEN EXISTS (
			   SELECT 1 FROM issues WHERE id = ? AND workspace_id = ? AND body = ?
			 ) THEN 1 ELSE json('${STALE_BODY_MARKER}') END`
		)
		.bind(id, ctx.workspaceId, body);
}

function countOccurrences(text: string, find: string): number {
	let count = 0;
	for (let at = text.indexOf(find); at !== -1; at = text.indexOf(find, at + 1)) count++;
	return count;
}

function applyBodyEdits(
	body: string,
	edits: ReadonlyArray<{ find: string; replace: string }> | undefined,
	append: string | undefined
): string {
	let next = body;
	for (const [i, { find, replace }] of (edits ?? []).entries()) {
		const matches = countOccurrences(next, find);
		if (matches !== 1) {
			throw new ValidationError({
				formErrors: [],
				fieldErrors: {
					bodyEdits: [
						`bodyEdits[${i}].find matches ${matches} times; it must match exactly once. Nothing was written`,
					],
				},
			});
		}
		const at = next.indexOf(find);
		next = next.slice(0, at) + replace + next.slice(at + find.length);
	}
	if (append !== undefined)
		next = next.trim() === "" ? append : `${next.replace(/\s+$/, "")}\n\n${append}`;
	if (next.length > 50000) {
		throw new ValidationError({
			formErrors: [],
			fieldErrors: {
				[append !== undefined ? "appendBody" : "bodyEdits"]: [
					`The edited body is ${next.length} chars; the limit is 50000`,
				],
			},
		});
	}
	return next;
}

async function runIssueWriteBatch(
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

// A settled read's value, or its error rethrown. updateIssue settles its parallel reads
// first and unwraps them in the order the checks used to run one by one, so the error a
// caller gets when several checks fail is the same as before.
function settledValue<T>(r: PromiseSettledResult<T>): T {
	if (r.status === "rejected") throw r.reason;
	return r.value;
}

function startStatusReads(ctx: ServiceCtx, id: string, data: UpdateIssueData): StatusReads {
	const statusChange = data.status !== undefined || "statusId" in data;
	const statusRead = statusChange
		? startedEarly(resolveStatus(ctx, "statusId" in data ? data.statusId : undefined, data.status))
		: undefined;
	const readFlags = () => readAgentWorkFlags(ctx, id, data.agentSessionId);
	return {
		status: statusRead,
		flags:
			(data.agentSessionId || isAgentCredential(ctx)) && data.completionReport
				? startedEarly(readFlags())
				: statusRead &&
					startedEarly(
						statusRead.then((s) =>
							s.isReviewStep || s.category === "done" || s.key === "done" ? readFlags() : undefined
						)
					),
	};
}

/**
 * Reads the issue and everything the update is checked against, then reports the first failure
 * in a fixed order: parent, existence, permission, assignees. Custom fields come back settled,
 * because their error follows the sprint, body and status checks.
 */
async function readIssueForUpdate(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	id: string,
	data: UpdateIssueData,
	assigneeIds: string[] | undefined
) {
	// PROJ-1018: these reads don't depend on each other, so they run concurrently instead
	// of one round trip after another.
	const [parentCheck, existingRead, assigneeCheck, customFieldsRead] = await Promise.allSettled([
		"parentId" in data && data.parentId ? validateParent(ctx, data.parentId, id) : undefined,
		fetchExistingForUpdate(ctx, orm, id),
		// PROJ-785: every newly added assignee must be a member of this workspace; one
		// kept after their removal from it doesn't block reassigning the issue.
		assigneeIds
			? requireAddedAssigneesAreMembers(
					ctx,
					id,
					assigneeIds,
					"assigneeIds" in data ? "assigneeIds" : "assigneeId"
				)
			: undefined,
		// PROJ-870: custom-field writes are validated (read) before the batch; the upserts
		// themselves are built as statements and folded into it by buildUpdateStatements.
		data.customFields && Object.keys(data.customFields).length > 0
			? validateCustomFields(ctx.db, ctx.workspaceId, { issueId: id }, data.customFields)
			: { writes: [], clears: [] },
	]);
	settledValue(parentCheck);
	const existingRow = settledValue(existingRead);
	if (!existingRow) throw new NotFoundError("Issue not found");
	// PROJ-749: a status row's flag decides; without one only the built-in "in_review" counts.
	const { statusReviewFlag, ...existingFields } = existingRow;
	const existing = {
		...existingFields,
		statusIsReviewStep:
			statusReviewFlag == null ? existingRow.status === "in_review" : statusReviewFlag === 1,
	};

	// PROJ-311: gate the write on the effective project role (owner/admin bypass).
	// No grant → invisible → 404; a viewer grant is read-only → 403.
	if (!isWorkspaceAdmin(ctx.role)) {
		const projRole = await effectiveProjectRole(ctx, existing.projectId);
		if (projRole === null) throw new NotFoundError("Issue not found");
		if (!canWriteProject(projRole)) throw new ForbiddenError("Insufficient permissions");
	}

	return { existing, currentAssigneeIds: settledValue(assigneeCheck), customFieldsRead };
}

type IssueForUpdate = Awaited<ReturnType<typeof readIssueForUpdate>>["existing"];

// PROJ-870: the issue UPDATE (status_category included, from resolveStatus), the FTS
// delete+insert, the custom-field upserts, the completion-report comment insert, the
// gate-rejection insert, and the activity-log insert are all independent writes, built here
// for one ctx.db.batch() instead of up to ~10 sequential round trips.
function buildUpdateStatements(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	existing: IssueForUpdate,
	data: UpdateIssueData,
	plan: Awaited<ReturnType<typeof buildUpdateSetValues>>,
	{
		editingBody,
		cfWrites,
		attribution,
		diff,
	}: Readonly<{
		editingBody: boolean;
		cfWrites: Awaited<ReturnType<typeof validateCustomFields>>["writes"];
		attribution: Awaited<ReturnType<typeof resolveActionAttribution>>;
		diff: Record<string, unknown>;
	}>
) {
	const { id } = existing;
	const updateStatement = toD1Statement(
		ctx,
		orm
			.update(schema.issues)
			.set(plan.setValues)
			.where(and(eq(schema.issues.id, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
			.toSQL()
	);

	const statements: D1PreparedStatement[] = editingBody
		? [issueBodyGuard(ctx, id, existing.body), updateStatement]
		: [updateStatement];

	if (data.title !== undefined || data.body !== undefined) {
		statements.push(
			...buildFtsReindexStatements(
				ctx,
				id,
				data.title ?? existing.title,
				data.body ?? existing.body
			)
		);
	}

	if (data.labels !== undefined) {
		statements.push(
			...buildIssueTagStatements(ctx, {
				issueId: id,
				projectId: existing.projectId,
				names: data.labels,
				replace: true,
			})
		);
	}

	// Multiple assignees (Dec 2026): the join rows are rewritten in the same
	// batch as the issue row, so assignee_id and the set can never disagree.
	if (data.assigneeIds !== undefined) {
		statements.push(...buildAssigneeSetStatements(ctx, id, data.assigneeIds));
	}

	statements.push(
		...buildCustomFieldClearStatements(
			ctx.db,
			ctx.workspaceId,
			id,
			Object.keys(data.customFields ?? {}),
			cfWrites
		),
		...buildCustomFieldUpsertStatements(ctx.db, id, cfWrites)
	);

	const commentIds: string[] = [];
	const commentNow = now();
	if ((plan.recordCompletionReport || plan.reviseCompletionReport) && data.completionReport) {
		const reportCommentId = crypto.randomUUID();
		commentIds.push(reportCommentId);
		statements.push(
			buildAddCommentInsertStatement(ctx, orm, {
				id: reportCommentId,
				issueId: id,
				body: completionReportCommentBody(data.completionReport, plan.reviseCompletionReport),
				now: commentNow,
				attribution,
			})
		);
	}

	const userCommentId = data.comment ? crypto.randomUUID() : undefined;
	if (userCommentId && data.comment) {
		commentIds.push(userCommentId);
		statements.push(
			buildAddCommentInsertStatement(ctx, orm, {
				id: userCommentId,
				issueId: id,
				body: data.comment,
				now: commentNow,
				attribution,
			})
		);
	}

	if (plan.gateRejectionStatement) statements.push(plan.gateRejectionStatement);

	const activityId = crypto.randomUUID();
	statements.push(
		buildActivityInsertStatement(ctx, orm, {
			entityType: "issue",
			entityId: id,
			action: "updated",
			diff,
			id: activityId,
			attribution,
		})
	);
	const resolvedLabelsAt =
		data.labels !== undefined
			? statements.push(resolvedLabelsIntoActivityStatement(ctx, activityId, id)) - 1
			: -1;

	// PROJ-928: an issue moving to done/cancelled releases its lease and file claims so
	// they don't keep blocking the fleet after the work they were guarding is over — folded
	// into this same batch (PROJ-870 convention) rather than a separate round trip. `closing`
	// is only computed when this update actually carries a status/statusId change (see
	// applyStatusFields' early return), so a title-only save of an already-closed issue
	// never reaches here; re-saving status=done again is a harmless no-op release.
	if (plan.closing) {
		statements.push(
			buildReleaseLeaseForClosedIssueStatement(ctx, id),
			buildReleaseClaimsForClosedIssueStatement(ctx, id)
		);
	}

	// PROJ-1177: linked feedback follows the issue's done/cancelled/open state, only when it changes.
	if (plan.feedbackStatus) {
		statements.push(
			ctx.db
				.prepare("UPDATE feedback SET status = ? WHERE linked_issue_id = ? AND workspace_id = ?")
				.bind(plan.feedbackStatus, id, ctx.workspaceId)
		);
	}

	// PROJ-929: a call carrying an agentSessionId refreshes that session's heartbeat, same
	// as claim_issue/claim_files/post_message; the statement's own WHERE guard
	// (status='active' AND heartbeat > cutoff) makes it a no-op for a stale session.
	if (data.agentSessionId) {
		statements.push(buildTouchAgentHeartbeatStatement(ctx, data.agentSessionId));
	}

	return { statements, commentIds, userCommentId, resolvedLabelsAt };
}

async function broadcastIssueUpdate(
	ctx: ServiceCtx,
	existing: IssueForUpdate,
	updates: UpdateIssueData,
	commentIds: string[]
) {
	for (const commentId of commentIds) {
		await broadcastWorkspaceEvent(ctx, {
			type: "comment.created",
			projectId: existing.projectId,
			data: { id: commentId, issueId: existing.id, authorId: ctx.userId },
		});
	}
	const isStatusChange = updates.status !== undefined || updates.statusId !== undefined;
	await broadcastWorkspaceEvent(ctx, {
		type: isStatusChange ? "issue.status_changed" : "issue.updated",
		projectId: existing.projectId ?? undefined,
		data: { id: existing.id, updates },
	});
}

// PROJ-961: a done-transition that reports a remainder spawns the follow-up. The issue is
// already saved as done by now, so a failure here (e.g. the parent lives in a project the
// caller can't see) is reported rather than thrown: throwing would present a committed write
// as failed, and a retry can't recreate the follow-up.
async function followUpRemainder(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	existing: IssueForUpdate,
	remainder: string
) {
	try {
		return { followUp: await createRemainderFollowUp(ctx, orm, existing, remainder) };
	} catch (e) {
		return {
			followUpError: `Issue saved as done, but the follow-up for the remainder could not be created: ${
				e instanceof Error ? e.message : String(e)
			}. Create it manually.`,
		};
	}
}

export async function updateIssue(ctx: ServiceCtx, rawId: string, raw: unknown) {
	const result = UpdateIssueSchema.safeParse(raw);
	const [idRead, parentIdRead] = await Promise.allSettled([
		resolveIssueIdParam(ctx, rawId),
		result.success && "parentId" in result.data && result.data.parentId
			? resolveIssueIdParam(ctx, result.data.parentId)
			: undefined,
	]);
	const id = settledValue(idRead);
	if (!result.success) throw new ValidationError(flattenWithPaths(result.error));
	const parentId = settledValue(parentIdRead);
	const { appendBody, bodyEdits, ...fields } = result.data;
	let data = parentId ? { ...fields, parentId } : fields;

	const orm = drizzle(ctx.db, { schema });

	const statusReads = startStatusReads(ctx, id, data);

	// Multiple assignees (Dec 2026): resolve the set once — assigneeIds governs,
	// a lone assigneeId is a one-element set. Normalized onto data below so the
	// set-values and diff builders see assigneeId as the first element.
	const resolvedAssigneeIds = normalizeAssigneeIds(data);

	const { existing, currentAssigneeIds, customFieldsRead } = await readIssueForUpdate(
		ctx,
		orm,
		id,
		data,
		resolvedAssigneeIds
	);

	// Multiple assignees (Dec 2026): keep the two inputs in sync for the builders
	// below — assigneeId is the first element of the resolved set, so the issue
	// row and the join table are written from one decision.
	if (resolvedAssigneeIds !== undefined) {
		data = {
			...data,
			assigneeIds: resolvedAssigneeIds,
			assigneeId: resolvedAssigneeIds[0] ?? null,
		};
	}

	// A sprint must belong to the issue's own project (same check as create).
	if ("sprintId" in data && data.sprintId) {
		await validateSprintForProject(ctx, data.sprintId, existing.projectId);
	}

	const editingBody = appendBody !== undefined || bodyEdits !== undefined;
	if (editingBody) data = { ...data, body: applyBodyEdits(existing.body, bodyEdits, appendBody) };

	const plan = await buildUpdateSetValues(ctx, orm, data, existing, statusReads);

	const { writes: cfWrites } = settledValue(customFieldsRead);
	const attribution = await resolveActionAttribution(ctx, data.agentSessionId);

	const diff = {
		...buildUpdateDiffCore(data),
		...buildUpdateDiffRefs(data),
		...(currentAssigneeIds && resolvedAssigneeIds
			? assigneeSetChange(currentAssigneeIds, resolvedAssigneeIds)
			: {}),
	};

	const { statements, commentIds, userCommentId, resolvedLabelsAt } = buildUpdateStatements(
		ctx,
		orm,
		existing,
		data,
		plan,
		{ editingBody, cfWrites, attribution, diff }
	);
	const written = await runIssueWriteBatch(ctx, statements, editingBody);
	const updates =
		resolvedLabelsAt >= 0
			? {
					...data,
					labels: JSON.parse(
						(written[resolvedLabelsAt].results[0] as { labels: string } | undefined)?.labels ?? "[]"
					) as string[],
				}
			: data;
	const tags =
		data.labels !== undefined ? ((await loadTagsByIssue(ctx, [id])).get(id) ?? []) : undefined;

	await broadcastIssueUpdate(ctx, existing, updates, commentIds);

	const remainder = data.completionReport?.remainder;
	const followUp =
		remainder && plan.enteringDone
			? await followUpRemainder(ctx, orm, existing, remainder)
			: undefined;

	// PROJ-962: runs after the follow-up exists, so an open follow-up under the same epic
	// keeps it from being reported ready (or closed) while work remains. Only on a real
	// transition into done/cancelled, never a re-save of an already-closed child.
	const parent = plan.enteringClosed ? await handleLastChildClosed(ctx, orm, existing) : undefined;

	return {
		ok: true,
		...(tags ? { tags } : {}),
		...(userCommentId ? { commentId: userCommentId } : {}),
		...(followUp ?? {}),
		...(parent ?? {}),
	};
}

// PROJ-962: when the last open child of an epic is done/cancelled, either close the epic
// (project.epicAutoClose) or tell the caller it is ready: `parentReadyToClose:{ref}` is the
// default so a human/agent still decides; `parentClosed:{ref}` reports an automatic close.
async function handleLastChildClosed(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	existing: ExistingIssue & { projectId: string }
): Promise<
	{ parentReadyToClose: { ref: string } } | { parentClosed: { ref: string } } | undefined
> {
	if (!existing.parentId) return undefined;
	const openRead = startedEarly(
		orm.$count(
			schema.issues,
			and(
				eq(schema.issues.parentId, existing.parentId),
				eq(schema.issues.workspaceId, ctx.workspaceId),
				notInArray(schema.issues.statusCategory, ["done", "cancelled"]),
				notInArray(schema.issues.status, ["done", "cancelled"])
			)
		)
	);
	const parent = await orm
		.select({
			id: schema.issues.id,
			number: schema.issues.number,
			status: schema.issues.status,
			statusCategory: schema.issues.statusCategory,
			typeKey: schema.taskTypes.key,
			projectKey: schema.projects.key,
			epicAutoClose: schema.projects.epicAutoClose,
			projectId: schema.issues.projectId,
		})
		.from(schema.issues)
		.innerJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
		.leftJoin(
			schema.taskTypes,
			and(
				eq(schema.taskTypes.id, schema.issues.typeId),
				eq(schema.taskTypes.workspaceId, ctx.workspaceId)
			)
		)
		.where(
			and(eq(schema.issues.id, existing.parentId), eq(schema.issues.workspaceId, ctx.workspaceId))
		)
		.get();
	if (parent?.typeKey !== "epic") return undefined;
	// The response must not reveal an epic (key + number) in a project the caller can't see,
	// and an automatic close needs write access there like any other close would.
	let canWrite = isWorkspaceAdmin(ctx.role);
	if (!canWrite) {
		const role = await effectiveProjectRole(ctx, parent.projectId);
		if (role === null) return undefined;
		canWrite = canWriteProject(role);
	}
	if (isDoneState(parent.statusCategory, parent.status)) return undefined;
	if (isCancelledState(parent.statusCategory, parent.status)) return undefined;

	// Open = neither done nor cancelled, by category or by legacy key (see isDoneState).
	if ((await openRead) > 0) return undefined;

	const ref = `${parent.projectKey}-${parent.number}`;
	if (!parent.epicAutoClose || !canWrite) return { parentReadyToClose: { ref } };
	try {
		await updateIssue(ctx, parent.id, { status: "done" });
	} catch {
		// The child's close is already saved; a gate on the epic (e.g. a completion report
		// required for an agent-worked issue) must not turn that into an error. Fall back to
		// the hint so the caller can close the epic with its own report.
		return { parentReadyToClose: { ref } };
	}
	return { parentClosed: { ref } };
}

// PROJ-961: the work an agent reports as not done becomes its own issue — same parent
// (so it stays under the epic) and labels, linked follows_from the original — instead of
// living in a comment nobody triages. Runs after the update batch: only a real transition
// to done reaches it, so a retried done-update can't create a second follow-up.
async function createRemainderFollowUp(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	existing: ExistingIssue & { projectId: string },
	remainder: string
): Promise<{ id: string; ref: string }> {
	const [row, tagsByIssue] = await Promise.all([
		orm
			.select({ number: schema.issues.number, projectKey: schema.projects.key })
			.from(schema.issues)
			.innerJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
			.where(and(eq(schema.issues.id, existing.id), eq(schema.issues.workspaceId, ctx.workspaceId)))
			.get(),
		loadTagsByIssue(ctx, [existing.id]),
	]);
	const originalRef = row ? `${row.projectKey}-${row.number}` : existing.id;
	const created = await createIssue(ctx, {
		projectId: existing.projectId,
		title: `Follow-up: ${existing.title}`.slice(0, 500),
		body: `Remainder from ${originalRef} (marked done):\n\n${remainder}`,
		labels: tagFields(tagsByIssue.get(existing.id)).labels,
		...(existing.parentId ? { parentId: existing.parentId } : {}),
	});
	await createLink(ctx, {
		sourceIssueId: created.id,
		targetIssueId: existing.id,
		type: "follows_from",
	});
	return { id: created.id, ref: `${row?.projectKey ?? ""}-${created.number}` };
}

// PROJ-1188: an issue's rank is "<bucket>|<fractional-indexing key>" (see @projektor/types
// rank.ts), unique per workspace. A write never renumbers other issues: it computes a key
// from the rows it read and applies only if the order it relies on still holds, retrying on
// a race; a retry draws a random key in the gap so writers that read the same rows part ways.
// Long keys are shortened later by the background rebalance (services/rank-rebalance.ts).

// Runs build(ranks) as one batch holding n new issues above the workspace's top, behind a
// guard that the top is still in the bucket read (see topBucketGuard).
async function writeAtTop(
	ctx: ServiceCtx,
	n: number,
	build: (ranks: string[]) => D1PreparedStatement[]
): Promise<{ results: D1Result[]; ranks: string[] }> {
	for (let attempt = 0; attempt < RANK_WRITE_ATTEMPTS; attempt++) {
		if (attempt > 0) await rankBackoff(attempt);
		const top = await readTopRank(ctx.db, ctx.workspaceId);
		const ranks = ranksBetween(null, top, n, attempt > 0);
		const guard = topBucketGuard(ctx.db, ctx.workspaceId, parseRank(ranks[0]).bucket);
		try {
			const results = await runIssueWriteBatch(ctx, [guard, ...build(ranks)]);
			return { results: results.slice(1), ranks };
		} catch (err) {
			if (!isRankRace(err)) throw err;
		}
	}
	throw new ConflictError("Issues were being created at the same moment; retry the call");
}

type RankRow = { id: string; rank: string };

async function readRankRow(ctx: ServiceCtx, id: string): Promise<RankRow | undefined> {
	const orm = drizzle(ctx.db, { schema });
	return orm
		.select({ id: schema.issues.id, rank: schema.issues.rank })
		.from(schema.issues)
		.where(and(eq(schema.issues.id, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
		.get();
}

async function rankNeighbour(
	ctx: ServiceCtx,
	anchor: RankRow,
	side: "above" | "below",
	movingId: string
): Promise<RankRow | undefined> {
	const orm = drizzle(ctx.db, { schema });
	const { rank, id } = schema.issues;
	return orm
		.select({ id, rank })
		.from(schema.issues)
		.where(
			and(
				eq(schema.issues.workspaceId, ctx.workspaceId),
				sql`${id} <> ${movingId}`,
				side === "above"
					? sql`${rank} < ${anchor.rank} AND ${rank} > ''`
					: sql`${rank} > ${anchor.rank}`
			)
		)
		.orderBy(side === "above" ? desc(rank) : asc(rank))
		.limit(1)
		.get();
}

type RankMovePlan = { id: string; rank: string; neighbours: RankRow[] };

/** Reads the anchor and its neighbour on `side` and picks a key between them. */
async function planRankMove(
	ctx: ServiceCtx,
	id: string,
	anchorId: string,
	side: "above" | "below",
	jitter: boolean
): Promise<RankMovePlan> {
	let anchor = await readRankRow(ctx, anchorId);
	if (anchor?.rank === "") {
		await healUnrankedIssues(ctx.db, ctx.workspaceId);
		anchor = await readRankRow(ctx, anchorId);
	}
	if (!anchor) throw new NotFoundError("Issue not found");
	if (anchor.rank === "")
		throw new ConflictError("The target issue has no rank yet; retry the move");
	const other = await rankNeighbour(ctx, anchor, side, id);
	const lo = side === "above" ? (other?.rank ?? null) : anchor.rank;
	const hi = side === "above" ? anchor.rank : (other?.rank ?? null);
	return { id, rank: rankBetween(lo, hi, jitter), neighbours: other ? [anchor, other] : [anchor] };
}

/**
 * The single-row compare-and-set write of a planned move: it applies only if both neighbours
 * still hold the keys that were read, so the key is still between them. Another issue landing
 * in the same gap meanwhile is accepted: both land inside the gap, but their relative order is
 * not guaranteed to match any one-at-a-time order of the two moves.
 * Returns false when it lost a race (nothing was written).
 */
async function applyRankMove(ctx: ServiceCtx, plan: RankMovePlan): Promise<boolean> {
	const held = plan.neighbours.map(
		() => "AND EXISTS (SELECT 1 FROM issues WHERE id = ? AND workspace_id = ? AND rank = ?)"
	);
	try {
		const res = await ctx.db
			.prepare(`UPDATE issues SET rank = ? WHERE id = ? AND workspace_id = ?\n${held.join("\n")}`)
			.bind(
				plan.rank,
				plan.id,
				ctx.workspaceId,
				...plan.neighbours.flatMap((n) => [n.id, ctx.workspaceId, n.rank])
			)
			.run();
		return (res.meta.changes ?? 0) === 1;
	} catch (err) {
		if (isRankRace(err)) return false;
		throw err;
	}
}

export async function rankIssue(ctx: ServiceCtx, rawId: string, raw: unknown) {
	const parsed = RankIssueSchema.safeParse(raw);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const id = await resolveVisibleIssueIdParam(ctx, rawId);
	const side = parsed.data.beforeId !== undefined ? "above" : "below";
	const anchorId = await resolveVisibleIssueIdParam(
		ctx,
		(parsed.data.beforeId ?? parsed.data.afterId) as string
	);
	if (anchorId === id)
		throw new ValidationError({
			formErrors: ["An issue cannot be ranked relative to itself"],
			fieldErrors: {},
		});

	const orm = drizzle(ctx.db, { schema });
	const existing = await orm
		.select({ projectId: schema.issues.projectId })
		.from(schema.issues)
		.where(and(eq(schema.issues.id, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
		.get();
	if (!existing) throw new NotFoundError("Issue not found");
	if (!isWorkspaceAdmin(ctx.role)) {
		const projRole = await effectiveProjectRole(ctx, existing.projectId);
		if (projRole === null) throw new NotFoundError("Issue not found");
		if (!canWriteProject(projRole)) throw new ForbiddenError("Insufficient permissions");
	}

	// Gives any unranked issues their keys first, so a move to the top lands above them.
	await readTopRank(ctx.db, ctx.workspaceId);
	for (let attempt = 0; attempt < RANK_WRITE_ATTEMPTS; attempt++) {
		if (attempt > 0) await rankBackoff(attempt);
		const plan = await planRankMove(ctx, id, anchorId, side, attempt > 0);
		if (!(await applyRankMove(ctx, plan))) continue;
		await broadcastWorkspaceEvent(ctx, {
			type: "issue.updated",
			projectId: existing.projectId,
			data: { id, updates: { rank: plan.rank } },
		});
		return { id, rank: plan.rank };
	}
	throw new ConflictError("The issues around the target moved at the same moment; retry the move");
}

export async function deleteIssue(ctx: ServiceCtx, rawId: string) {
	const id = await resolveIssueIdParam(ctx, rawId);
	const idCheck = IdSchema.safeParse(id);
	if (!idCheck.success)
		throw new ValidationError({ formErrors: idCheck.error.flatten().formErrors, fieldErrors: {} });
	const orm = drizzle(ctx.db, { schema });

	const existing = await orm
		.select({ parentId: schema.issues.parentId, projectId: schema.issues.projectId })
		.from(schema.issues)
		.where(and(eq(schema.issues.id, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
		.get();
	// PROJ-922: every dependent-row statement below keys on this id, several without a
	// workspace filter of their own — so the id MUST be proven to be in this workspace
	// first, or an admin of workspace A could wipe workspace B's comments/links/files by
	// passing one of B's issue UUIDs.
	if (!existing) throw new NotFoundError("Issue not found");

	// PROJ-311: deletion needs admin inside the project — workspace owner/admin bypass
	// groups; everyone else needs a project-admin grant.
	if (!isWorkspaceAdmin(ctx.role)) {
		const projRole = await effectiveProjectRole(ctx, existing.projectId);
		if (projRole !== "admin") throw new ForbiddenError("Insufficient permissions");
	}

	// PROJ-922: D1 does not reliably enforce the FK ON DELETE CASCADE/SET NULL declared in
	// the schema (PROJ-407), so every row that references this issue must be cleaned up
	// explicitly here, in the same batch as the issue row itself — final list from
	// grepping packages/db/migrations for `REFERENCES issues`, plus two references that
	// exist without a physical FK constraint (issues.parent_id, attachments' polymorphic
	// entity_type/entity_id) but the same dangling-reference risk.
	//
	// R2 objects for "file"-kind attachments hanging directly off this issue
	// (entity_type='issue') are looked up before the batch (their D1 rows are deleted in
	// it) and removed only after the batch commits, so a failed batch never leaves
	// attachment metadata pointing at bytes we already destroyed.
	const fileAttachments = await orm
		.select({ r2Key: schema.attachments.r2Key })
		.from(schema.attachments)
		.where(
			and(
				eq(schema.attachments.workspaceId, ctx.workspaceId),
				eq(schema.attachments.entityType, "issue"),
				eq(schema.attachments.entityId, id),
				eq(schema.attachments.kind, "file")
			)
		);
	const deleteStatements: D1PreparedStatement[] = [
		ctx.db
			.prepare(`DELETE FROM issues_fts WHERE rowid = ${FTS_ROWID_OF_ISSUE}`)
			.bind(id, ctx.workspaceId),
		ctx.db
			.prepare("DELETE FROM issue_tags WHERE issue_id = ? AND +workspace_id = ?")
			.bind(id, ctx.workspaceId),
		// Multiple assignees (Dec 2026): the join rows go with the issue — never
		// rely on the FK cascade (PROJ-407/918).
		ctx.db
			.prepare("DELETE FROM issue_assignees WHERE issue_id = ? AND workspace_id = ?")
			.bind(id, ctx.workspaceId),
		toD1Statement(
			ctx,
			orm
				.delete(schema.issues)
				.where(and(eq(schema.issues.id, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
				.toSQL()
		),
		// share_tokens has no FK at all (0017), so nothing ever removed a deleted issue's
		// public share links.
		ctx.db
			.prepare("DELETE FROM share_tokens WHERE issue_id = ? AND workspace_id = ?")
			.bind(id, ctx.workspaceId),
		ctx.db
			.prepare("DELETE FROM agent_messages WHERE scope = ?1 AND workspace_id = ?2")
			.bind(`issue:${id}`, ctx.workspaceId),
		// ON DELETE CASCADE rows — delete outright.
		toD1Statement(
			ctx,
			orm.delete(schema.issueComments).where(eq(schema.issueComments.issueId, id)).toSQL()
		),
		toD1Statement(
			ctx,
			orm
				.delete(schema.issueLinks)
				.where(or(eq(schema.issueLinks.sourceIssueId, id), eq(schema.issueLinks.targetIssueId, id)))
				.toSQL()
		),
		toD1Statement(
			ctx,
			orm.delete(schema.customFieldValues).where(eq(schema.customFieldValues.issueId, id)).toSQL()
		),
		toD1Statement(
			ctx,
			orm.delete(schema.issueFileClaims).where(eq(schema.issueFileClaims.issueId, id)).toSQL()
		),
		toD1Statement(
			ctx,
			orm.delete(schema.issueLeases).where(eq(schema.issueLeases.issueId, id)).toSQL()
		),
		toD1Statement(
			ctx,
			orm
				.delete(schema.claimConflicts)
				.where(
					or(
						eq(schema.claimConflicts.rejectedIssueId, id),
						eq(schema.claimConflicts.holdingIssueId, id)
					)
				)
				.toSQL()
		),
		toD1Statement(
			ctx,
			orm.delete(schema.wipCapDenials).where(eq(schema.wipCapDenials.issueId, id)).toSQL()
		),
		toD1Statement(
			ctx,
			orm
				.delete(schema.issueGateRejections)
				.where(eq(schema.issueGateRejections.issueId, id))
				.toSQL()
		),
		toD1Statement(
			ctx,
			orm
				.delete(schema.attachments)
				.where(
					and(
						eq(schema.attachments.workspaceId, ctx.workspaceId),
						eq(schema.attachments.entityType, "issue"),
						eq(schema.attachments.entityId, id)
					)
				)
				.toSQL()
		),
		// ON DELETE SET NULL rows — null the referencing column instead.
		toD1Statement(
			ctx,
			orm
				.update(schema.agentSessions)
				.set({ issueId: null })
				.where(
					and(
						eq(schema.agentSessions.issueId, id),
						eq(schema.agentSessions.workspaceId, ctx.workspaceId)
					)
				)
				.toSQL()
		),
		ctx.db
			.prepare(
				"UPDATE feedback SET linked_issue_id = NULL WHERE linked_issue_id = ? AND workspace_id = ?"
			)
			.bind(id, ctx.workspaceId),
		// Not a physically-declared FK (issues.parent_id carries no REFERENCES clause), but
		// the same dangling-reference risk: null child issues' parent_id.
		toD1Statement(
			ctx,
			orm
				.update(schema.issues)
				.set({ parentId: null })
				.where(and(eq(schema.issues.parentId, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
				.toSQL()
		),
	];

	await ctx.db.batch(deleteStatements);

	// The issue is gone once the batch commits; failing to remove its R2 bytes now only
	// leaks storage, so log it rather than failing the request. One call for all keys.
	const r2Keys = fileAttachments.map((a) => a.r2Key).filter((k): k is string => Boolean(k));
	if (r2Keys.length > 0) {
		try {
			await ctx.r2.delete(r2Keys);
		} catch (err) {
			console.error("deleteIssue: R2 cleanup failed", {
				id,
				count: r2Keys.length,
				err: String(err),
			});
		}
	}

	await recordActivity(ctx, { entityType: "issue", entityId: id, action: "deleted" });

	await broadcastWorkspaceEvent(ctx, {
		type: "issue.deleted",
		projectId: existing.projectId,
		data: { id },
	});

	return { ok: true };
}

const _PRIORITY_SCORE: Record<string, number> = { urgent: 4, high: 3, medium: 2, low: 1, none: 0 };

type PrioritizedFilters = {
	limit: number;
	includeBacklog: boolean;
	excludeClaimed: boolean;
	includeNotReady: boolean;
	projectId: string | undefined;
	bodyChars: number;
};

function parsePrioritizedFilters(raw: unknown): PrioritizedFilters {
	const input = raw as {
		limit?: unknown;
		includeBacklog?: unknown;
		excludeClaimed?: unknown;
		includeNotReady?: unknown;
		projectId?: unknown;
		bodyChars?: unknown;
	};
	// PROJ-920: MCP clients may send "5" / "false" (the arg validator allows what the
	// services coerce), so parse like BooleanQueryParam / z.coerce rather than comparing
	// with === true / !== false, which read the string "false" as true.
	const flag = (v: unknown, fallback: boolean): boolean => {
		const parsed = BooleanQueryParam.safeParse(v);
		return parsed.success ? parsed.data : fallback;
	};
	const rawLimit = typeof input.limit === "string" ? Number(input.limit) : input.limit;
	const limit =
		typeof rawLimit === "number" && Number.isFinite(rawLimit) && rawLimit > 0
			? Math.min(Math.floor(rawLimit), 100)
			: 10;
	const includeBacklog = flag(input.includeBacklog, true);
	const excludeClaimed = flag(input.excludeClaimed, false);
	const includeNotReady = flag(input.includeNotReady, false);
	const projectId =
		typeof input.projectId === "string" && input.projectId ? input.projectId : undefined;
	const rawChars = Number(input.bodyChars ?? 0);
	const bodyChars = Number.isFinite(rawChars) ? Math.max(Math.floor(rawChars), 0) : 0;
	return { limit, includeBacklog, excludeClaimed, includeNotReady, projectId, bodyChars };
}

// PROJ-859: fill in dor_ready/dor_missing for rows written before migration 0058.
// One-time per row (writes keep the columns current afterwards), in bounded batches so
// a large workspace heals over a few calls instead of one huge request. Steady state
// is a single indexed SELECT that returns nothing.
const DOR_HEAL_BATCH = 200;
const DOR_HEAL_MAX_BATCHES = 5;

const dorHealedWorkspaces = new Set<string>();

async function healDefinitionOfReady(ctx: ServiceCtx): Promise<void> {
	if (dorHealedWorkspaces.has(ctx.workspaceId)) return;
	for (let i = 0; i < DOR_HEAL_MAX_BATCHES; i++) {
		const { results } = await ctx.db
			.prepare("SELECT id, body FROM issues WHERE workspace_id = ? AND dor_ready IS NULL LIMIT ?")
			.bind(ctx.workspaceId, DOR_HEAL_BATCH)
			.all<{ id: string; body: string | null }>();
		const rows = results ?? [];
		if (rows.length > 0) {
			await ctx.db.batch(
				rows.map((r) =>
					ctx.db
						.prepare(
							"UPDATE issues SET dor_ready = ?, dor_missing = ? WHERE id = ? AND workspace_id = ?"
						)
						.bind(...dorColumns(r.body), r.id, ctx.workspaceId)
				)
			);
		}
		if (rows.length < DOR_HEAL_BATCH) {
			dorHealedWorkspaces.add(ctx.workspaceId);
			return;
		}
	}
}

interface PrioritizedRow {
	id: string;
	title: string;
	status: string;
	priority: string;
	project_id: string;
	project_key: string | null;
	number: number;
	status_id: string | null;
	status_category: string | null;
	dor_ready: number | null;
	dor_missing: string | null;
	centrality: number;
	priority_score: number;
	story_points: number;
	score: number;
	not_ready_count: number;
	body?: string;
}

/**
 * PROJ-859: candidate selection AND ranking in one SQL statement.
 *
 * Same composite as before — 0.4·centrality + 0.4·priority/4 + 0.2·(1/story points),
 * centrality = in-degree / max in-degree over the open set — but computed by SQLite
 * with window functions, so the Worker only ever receives `limit` rows and no bodies.
 * The window aggregates (max in-degree, not-ready count) run over the full open set
 * BEFORE the ready filter, exactly as the old in-memory version scored everything and
 * filtered afterwards. Ties break on insertion order (rowid).
 */
async function queryPrioritized(
	ctx: ServiceCtx,
	opts: {
		limit: number;
		includeBacklog: boolean;
		excludeClaimed: boolean;
		projectId: string | undefined;
		readyOnly: boolean;
		bodyChars: number;
	}
): Promise<PrioritizedRow[]> {
	const where: string[] = [
		"i.workspace_id = ?",
		"COALESCE(NULLIF(i.status_category, ''), i.status) NOT IN ('done','cancelled')",
	];
	const linkSource = visibleProjectSqlFragment(ctx, "src.project_id");
	const inboundLinkVisible = linkSource
		? `AND EXISTS (SELECT 1 FROM issues src
		     WHERE src.id = l.source_issue_id AND src.workspace_id = l.workspace_id
		       AND ${linkSource.sql})`
		: "";
	const params: unknown[] = [...(linkSource?.params ?? []), ctx.workspaceId];
	if (opts.projectId) {
		where.push("i.project_id = ?");
		params.push(opts.projectId);
	}
	// PROJ-311: only prioritize issues in projects the user can see.
	const visible = visibleProjectSqlFragment(ctx, "i.project_id");
	if (visible) {
		where.push(visible.sql);
		params.push(...visible.params);
	}
	if (!opts.includeBacklog) where.push("i.status != 'backlog'");
	// PROJ-184: skip issues held by a live lease.
	if (opts.excludeClaimed) {
		where.push(`NOT EXISTS (
			SELECT 1 FROM issue_leases l JOIN agent_sessions s ON s.id = l.agent_session_id
			WHERE l.workspace_id = i.workspace_id AND l.issue_id = i.id AND l.released_at IS NULL
			  AND s.status = 'active' AND s.last_heartbeat_at > ?)`);
		params.push(Math.floor(Date.now() / 1000) - SESSION_TTL_SECONDS);
	}

	const rankedSql = `
		WITH open AS (
			SELECT i.id, i.title, i.status, i.priority, i.project_id, i.number, i.status_id,
			       (SELECT p.key FROM projects p WHERE p.id = i.project_id) AS project_key,
			       ts.category AS status_category, i.dor_ready, i.dor_missing, i.rowid AS rid,
			       (SELECT COUNT(*) FROM issue_links l
			         WHERE l.workspace_id = i.workspace_id AND l.target_issue_id = i.id
			           ${inboundLinkVisible}) AS indeg,
			       (SELECT CAST(v.value AS REAL) FROM custom_field_values v
			          JOIN custom_field_definitions d ON d.id = v.field_id
			         WHERE v.issue_id = i.id AND CAST(v.value AS REAL) > 0 AND d.applies_to = 'issue'
			           AND (d.key LIKE '%story%' OR d.key LIKE '%point%'
			                OR d.label LIKE '%story%' OR d.label LIKE '%point%')
			         ORDER BY v.rowid DESC LIMIT 1) AS sp
			  FROM issues i
			  LEFT JOIN task_statuses ts ON ts.id = i.status_id
			 WHERE ${where.join(" AND ")}
		),
		scored AS (
			SELECT *,
			       CAST(indeg AS REAL) / MAX(MAX(indeg) OVER (), 1) AS centrality,
			       (CASE priority WHEN 'urgent' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2
			                      WHEN 'low' THEN 1 ELSE 0 END) / 4.0 AS priority_score,
			       COALESCE(sp, 1) AS story_points,
			       SUM(CASE WHEN dor_ready = 0 THEN 1 ELSE 0 END) OVER () AS not_ready_count
			  FROM open
		)
		SELECT *, 0.4 * centrality + 0.4 * priority_score + 0.2 * (1.0 / story_points) AS score
		  FROM scored
		 ${opts.readyOnly ? "WHERE dor_ready = 1" : ""}
		 ORDER BY score DESC, rid ASC
		 LIMIT ?`;
	params.push(opts.limit);
	const sqlText =
		opts.bodyChars > 0
			? `SELECT r.*, substr(b.body, 1, ${opts.bodyChars + 1}) AS body
			     FROM (${rankedSql}) r JOIN issues b ON b.rowid = r.rid
			    ORDER BY r.score DESC, r.rid ASC`
			: rankedSql;

	const { results } = await ctx.db
		.prepare(sqlText)
		.bind(...params)
		.all<PrioritizedRow>();
	return results ?? [];
}

function previewPrioritizedBody(body: string, chars: number) {
	if (body.length <= chars) return { body };
	const end = /[\uD800-\uDBFF]/.test(body.charAt(chars - 1)) ? chars - 1 : chars;
	return { body: body.slice(0, end), bodyTruncated: true as const };
}

function toPrioritizedIssue(r: PrioritizedRow, bodyChars: number) {
	const issue = {
		id: r.id,
		title: r.title,
		status: r.status,
		priority: r.priority,
		project_id: r.project_id,
		// PROJ-1051: lets the MCP layer emit a `ref` agents can pass straight to get_issue.
		project_key: r.project_key,
		number: r.number,
		status_id: r.status_id,
		status_category: r.status_category,
		_score: r.score,
		_score_breakdown: {
			centrality: r.centrality,
			priority: r.priority_score,
			story_points: r.story_points,
		},
		...(r.body !== undefined ? previewPrioritizedBody(r.body ?? "", bodyChars) : {}),
	};
	if (r.dor_ready === 1) return issue;
	return {
		...issue,
		needsGrooming: true as const,
		missingCriteria: JSON.parse(r.dor_missing ?? "[]") as string[],
	};
}

export async function getPrioritizedIssues(ctx: ServiceCtx, raw: unknown) {
	const parsed = parsePrioritizedFilters(raw);
	const { limit, includeBacklog, excludeClaimed, includeNotReady } = parsed;
	const projectId = parsed.projectId
		? await resolveVisibleProjectIdParam(ctx, parsed.projectId)
		: parsed.projectId;

	await healDefinitionOfReady(ctx);
	const base = { limit, includeBacklog, excludeClaimed, projectId, bodyChars: parsed.bodyChars };

	// PROJ-253: definition-of-ready gate. By default, issues missing acceptance
	// criteria/scope are dropped from "what should I work on next?" — an agent that
	// claims one is set up to guess. includeNotReady surfaces them anyway, annotated
	// with what's missing, for grooming.
	if (includeNotReady) {
		const rows = await queryPrioritized(ctx, { ...base, readyOnly: false });
		if (rows.length === 0) return { issues: [] };
		return { issues: rows.map((r) => toPrioritizedIssue(r, base.bodyChars)), droppedNotReady: 0 };
	}

	const ready = await queryPrioritized(ctx, { ...base, readyOnly: true });
	// PROJ-291: don't SILENTLY drop not-ready issues — surface the count so a caller
	// seeing few results knows to groom (or re-query with includeNotReady).
	if (ready.length > 0) {
		return {
			issues: ready.map((r) => toPrioritizedIssue(r, base.bodyChars)),
			droppedNotReady: ready[0].not_ready_count,
		};
	}

	// Nothing ready: return the ranked not-ready list, flagged, rather than an empty
	// array that reads as "no open work".
	const all = await queryPrioritized(ctx, { ...base, readyOnly: false });
	if (all.length === 0) return { issues: [] };
	return {
		issues: all.map((r) => toPrioritizedIssue(r, base.bodyChars)),
		droppedNotReady: all[0].not_ready_count,
		degraded: true,
	};
}

export async function searchIssues(ctx: ServiceCtx, raw: unknown) {
	const result = SearchIssuesInputSchema.safeParse(raw);
	if (!result.success) throw new ValidationError(result.error.flatten());
	const { query, limit, titlePrefix } = result.data;
	const projectId = result.data.projectId
		? await resolveVisibleProjectIdParam(ctx, result.data.projectId)
		: result.data.projectId;

	// Everything both queries below share, applied to issues aliased `i`: the optional
	// project, the caller's visible projects (PROJ-311), and the PROJ-960 label filter.
	let scope = "";
	const scopeParams: unknown[] = [];
	if (projectId) {
		scope += " AND i.project_id = ?";
		scopeParams.push(projectId);
	}
	const visible = visibleProjectSqlFragment(ctx, "i.project_id");
	if (visible) {
		scope += ` AND ${visible.sql}`;
		scopeParams.push(...visible.params);
	}
	const labelScope = labelFilterSql("i.id", ctx.workspaceId, result.data);
	scope += labelScope.sql;
	scopeParams.push(...labelScope.params);

	const columns = `i.id, i.number, i.title, i.status, i.priority,
	              p.id as project_id, p.key as project_key, p.name as project_name${
									result.data.includeBody ? ", i.body" : ""
								}`;

	// PROJ-960: the FTS index covers title and body only, so searching for a label's text
	// found nothing even when dozens of issues carried it. An issue whose label equals the
	// whole query (case-insensitive) is an exact hit, so those lead the results.
	const trimmed = trimTagName(query);
	const mayBeLabel = !titlePrefix && trimmed.length > 0 && trimmed.length <= TAG_NAME_MAX;
	const ftsQuery = sanitizeFtsQuery(query, { titlePrefix });

	const statements: D1PreparedStatement[] = [];
	// PROJ-1100: `+i.workspace_id` keeps the label query driven from the tag index, not a
	// walk of every issue in the workspace.
	if (mayBeLabel) {
		statements.push(
			ctx.db
				.prepare(
					`SELECT ${columns}
				 FROM issues i
				 LEFT JOIN projects p ON p.id = i.project_id
				 WHERE +i.workspace_id = ?
				   AND i.id IN (SELECT it.issue_id FROM project_tags t
				     CROSS JOIN issue_tags it ON it.workspace_id = t.workspace_id AND it.tag_id = t.id
				     WHERE t.workspace_id = ? AND t.name_fold = ?)
				   ${scope}
				 ORDER BY i.created_at DESC, i.id DESC LIMIT ?`
				)
				.bind(ctx.workspaceId, ctx.workspaceId, foldTagName(trimmed), ...scopeParams, limit)
		);
	}
	if (ftsQuery) {
		statements.push(
			ctx.db
				.prepare(
					`SELECT ${columns}
						 FROM issues_fts
						 JOIN issues i ON i.search_rowid = issues_fts.rowid
						 LEFT JOIN projects p ON p.id = i.project_id
						 WHERE issues_fts MATCH ? AND issues_fts.workspace_id = ?
						   ${scope}
						 ORDER BY bm25(issues_fts) LIMIT ?`
				)
				.bind(ftsQuery, ctx.workspaceId, ...scopeParams, limit)
		);
	}
	const batched = statements.length === 0 ? [] : await ctx.db.batch<{ id: string }>(statements);
	const labelHits = mayBeLabel ? (batched.shift()?.results ?? []) : [];
	const ftsHits = ftsQuery ? (batched.shift()?.results ?? []) : [];

	const seen = new Set<string>();
	const merged: Array<{ id: string }> = [];
	for (const row of [...labelHits, ...ftsHits]) {
		if (seen.has(row.id)) continue;
		seen.add(row.id);
		merged.push(row);
		if (merged.length >= limit) break;
	}
	return merged;
}
