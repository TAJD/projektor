import { drizzle, schema } from "@projektor/db";
import { and, asc, desc, eq, gte, inArray, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import type { z } from "zod";
import { startedEarly } from "../lib/settled";
import { issuePath } from "../lib/urls";
import { PriorityEnum } from "../schemas/common";
import {
	GetIssueSchema,
	GetIssuesBatchSchema,
	type IssueListCursor,
	issueListCursor,
	ListIssuesSchema,
	parseIssueListCursor,
	SearchIssuesInputSchema,
} from "../schemas/issues";
import { TAG_NAME_MAX, trimTagName } from "../schemas/project-tags";
import { visibleProjectPredicate, visibleProjectSqlFragment } from "./access";
import { batchLoadCustomFields } from "./custom-fields";
import { NotFoundError, ValidationError } from "./errors";
import { buildIssueFeedbackStatement, mapIssueFeedback } from "./issue-feedback";
import { buildLinksForIssueStatement, mapLinksForIssue } from "./issue-links";
import {
	ISSUE_REF_PATTERN,
	issueRefConditions,
	resolveIssueIdParam,
	resolveVisibleIssueIdParam,
	workspaceScopeNoIndex,
} from "./issue-ref";
import { foldTagName, loadTagsByIssue, type TagRef, tagFields } from "./project-tags";
import { resolveVisibleProjectIdParam } from "./projects";
import { inChunks, sanitizeFtsQuery } from "./sql";
import type { ServiceCtx } from "./types";

// biome-ignore lint/suspicious/noExplicitAny: Drizzle SQL condition array; typed condition union is unwieldy
type Condition = any;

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
