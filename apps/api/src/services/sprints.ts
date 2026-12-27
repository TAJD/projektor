import { drizzle, schema } from "@projektor/db";
import { and, asc, eq, getTableColumns, inArray, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { IdSchema } from "../schemas/common";
import {
	CreateSprintSchema,
	ListSprintsSchema,
	MoveIssuesToSprintSchema,
	SPRINT_DATE_ORDER_MESSAGE,
	SPRINT_REF_PATTERN,
	UpdateSprintSchema,
} from "../schemas/sprints";
import {
	canWriteProject,
	effectiveProjectRole,
	isWorkspaceAdmin,
	visibleProjectPredicate,
} from "./access";
import {
	batchLoadSprintFields,
	buildSprintFieldStatements,
	validateSprintFields,
} from "./custom-fields";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { resolveIssueIdsParam, workspaceScopeNoIndex } from "./issue-ref";
import { inChunks } from "./sql";
import type { ServiceCtx } from "./types";

// PROJ-311: sprints inherit their project's visibility. Reads on an ungranted
// project 404/return empty; writes need a member/admin grant (owner/admin bypass).
async function assertSprintProjectVisible(ctx: ServiceCtx, projectId: string): Promise<void> {
	if (isWorkspaceAdmin(ctx.role)) return;
	if ((await effectiveProjectRole(ctx, projectId)) === null) {
		throw new NotFoundError("Sprint not found");
	}
}

async function requireSprintProjectWrite(ctx: ServiceCtx, projectId: string): Promise<void> {
	if (isWorkspaceAdmin(ctx.role)) return;
	const role = await effectiveProjectRole(ctx, projectId);
	if (role === null) throw new NotFoundError("Sprint not found");
	if (!canWriteProject(role)) throw new ForbiddenError("Insufficient permissions");
}

function assertDateOrder(startDate?: number | null, endDate?: number | null): void {
	if (startDate == null || endDate == null || endDate >= startDate) return;
	throw new ValidationError({
		formErrors: [SPRINT_DATE_ORDER_MESSAGE],
		fieldErrors: { endDate: [SPRINT_DATE_ORDER_MESSAGE] },
	});
}

// A field filter matches the value of the field that applies to the sprint: its
// project's definition of the key, else the workspace-wide one.
async function fieldFilterConditions(
	ctx: ServiceCtx,
	filters: Record<string, string>,
	projectId?: string
): Promise<SQL[]> {
	const keys = Object.keys(filters);
	if (keys.length === 0) return [];

	const orm = drizzle(ctx.db, { schema });
	const table = schema.customFieldDefinitions;
	const visible = visibleProjectPredicate(ctx, table.projectId);
	const scope = projectId
		? or(isNull(table.projectId), eq(table.projectId, projectId))
		: visible && or(isNull(table.projectId), visible);
	// At most 50 definitions exist per workspace, so filtering by key here is bounded.
	const defs = (
		await orm
			.select({ id: table.id, key: table.key, projectId: table.projectId })
			.from(table)
			.where(and(eq(table.workspaceId, ctx.workspaceId), eq(table.appliesTo, "sprint"), scope))
	).filter((d) => keys.includes(d.key));

	return keys.map((key) => {
		const forKey = defs.filter((d) => d.key === key);
		if (forKey.length === 0) {
			throw new ValidationError({
				formErrors: [],
				fieldErrors: { [key]: [`Unknown custom field key: ${key}`] },
			});
		}
		const own = forKey.filter((d) => d.projectId !== null);
		const shared = forKey.filter((d) => d.projectId === null);
		const holding = (ids: string[]) =>
			sql`${schema.sprints.id} IN (SELECT sprint_id FROM sprint_field_values
				WHERE field_id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))
				AND value = ${filters[key]})`;
		const overriding = JSON.stringify(own.map((d) => d.projectId));
		return sql`(${holding(own.map((d) => d.id))} OR (${holding(shared.map((d) => d.id))}
			AND ${schema.sprints.projectId} NOT IN (SELECT value FROM json_each(${overriding}))))`;
	});
}

async function withSprintFields<T extends { id: string }>(ctx: ServiceCtx, sprints: T[]) {
	const fields = await batchLoadSprintFields(
		ctx.db,
		ctx.workspaceId,
		sprints.map((s) => s.id)
	);
	return sprints.map((s) => ({ ...s, customFields: fields[s.id] ?? [] }));
}

export async function listSprints(ctx: ServiceCtx, raw: unknown) {
	const result = ListSprintsSchema.safeParse(raw);
	if (!result.success) throw new ValidationError(result.error.flatten());
	const { projectId, customFields = {} } = result.data;

	const orm = drizzle(ctx.db, { schema });

	// A member without a grant on this project sees no sprints (existence hidden).
	if (
		projectId &&
		!isWorkspaceAdmin(ctx.role) &&
		(await effectiveProjectRole(ctx, projectId)) === null
	) {
		return { items: [] };
	}

	// Workspace-wide list (no projectId): every sprint in the projects the
	// caller can see — owner/admin see all, everyone else only granted ones.
	// Never silently falls back to a single project.
	const items = await orm
		.select()
		.from(schema.sprints)
		.where(
			and(
				eq(schema.sprints.workspaceId, ctx.workspaceId),
				projectId
					? eq(schema.sprints.projectId, projectId)
					: visibleProjectPredicate(ctx, schema.sprints.projectId),
				...(await fieldFilterConditions(ctx, customFields, projectId))
			)
		)
		.orderBy(asc(schema.sprints.createdAt));

	return { items: await withSprintFields(ctx, items) };
}

export async function getSprint(ctx: ServiceCtx, idOrRef: string) {
	const orm = drizzle(ctx.db, { schema });
	// PROJ-1187: a ref like "PROJ/sprint/12" is the project key plus the sprint's
	// per-project number. A hidden project's sprint 404s exactly like an unknown one.
	const ref = idOrRef.match(SPRINT_REF_PATTERN);
	const sprint = ref
		? await orm
				.select(getTableColumns(schema.sprints))
				.from(schema.sprints)
				.innerJoin(schema.projects, eq(schema.sprints.projectId, schema.projects.id))
				.where(
					and(
						eq(schema.projects.workspaceId, ctx.workspaceId),
						eq(schema.projects.key, ref[1]),
						eq(schema.sprints.workspaceId, ctx.workspaceId),
						eq(schema.sprints.number, parseInt(ref[2], 10))
					)
				)
				.get()
		: await orm
				.select()
				.from(schema.sprints)
				.where(and(eq(schema.sprints.id, idOrRef), eq(schema.sprints.workspaceId, ctx.workspaceId)))
				.get();

	if (!sprint) throw new NotFoundError("Sprint not found");
	await assertSprintProjectVisible(ctx, sprint.projectId);
	const [withFields] = await withSprintFields(ctx, [sprint]);
	return withFields;
}

export async function createSprint(ctx: ServiceCtx, raw: unknown) {
	const result = CreateSprintSchema.safeParse(raw);
	if (!result.success) throw new ValidationError(result.error.flatten());
	const { projectId, name, goal, startDate, endDate, customFields = {} } = result.data;

	const orm = drizzle(ctx.db, { schema });
	const project = await orm
		.select({ id: schema.projects.id })
		.from(schema.projects)
		.where(and(eq(schema.projects.id, projectId), eq(schema.projects.workspaceId, ctx.workspaceId)))
		.get();
	if (!project) throw new NotFoundError("Project not found");
	await requireSprintProjectWrite(ctx, projectId);
	assertDateOrder(startDate, endDate);
	const fields = await validateSprintFields(ctx.db, ctx.workspaceId, projectId, customFields);

	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);

	// PROJ-1187: numbers are never reused (sprints are hard-deleted, and a reused number
	// would repoint every shared /projects/KEY/sprints/N link). projects.sprint_seq is the
	// last number handed out; bump it and insert with it in one batch, which D1 runs as a
	// single transaction, so concurrent creates can't interleave. The unique
	// (workspace_id, project_id, number) index is the backstop.
	const [, inserted] = await ctx.db.batch([
		ctx.db
			.prepare("UPDATE projects SET sprint_seq = sprint_seq + 1 WHERE id = ? AND workspace_id = ?")
			.bind(projectId, ctx.workspaceId),
		ctx.db
			.prepare(
				`INSERT INTO sprints
				   (id, workspace_id, project_id, number, name, goal, status, start_date, end_date, created_at, updated_at)
				 VALUES
				   (?, ?, ?, (SELECT sprint_seq FROM projects WHERE id = ? AND workspace_id = ?),
				    ?, ?, 'planned', ?, ?, ?, ?)
				 RETURNING number`
			)
			.bind(
				id,
				ctx.workspaceId,
				projectId,
				projectId,
				ctx.workspaceId,
				name,
				goal ?? null,
				startDate ?? null,
				endDate ?? null,
				now,
				now
			),
		...buildSprintFieldStatements(ctx.db, id, fields),
	]);
	const row = (inserted.results as Array<{ number: number }>)[0];

	return { id, number: row.number };
}

type SprintUpdateData = z.infer<typeof UpdateSprintSchema>;

function buildSprintSetData(data: SprintUpdateData, now: number) {
	const setData: {
		updatedAt: number;
		name?: string;
		goal?: string | null;
		status?: "planned" | "active" | "completed";
		startDate?: number | null;
		endDate?: number | null;
	} = { updatedAt: now };

	if (data.name !== undefined) setData.name = data.name;
	if ("goal" in data) setData.goal = data.goal ?? null;
	if (data.status !== undefined) setData.status = data.status;
	if ("startDate" in data) setData.startDate = data.startDate ?? null;
	if ("endDate" in data) setData.endDate = data.endDate ?? null;

	return setData;
}

export async function updateSprint(ctx: ServiceCtx, id: string, raw: unknown) {
	const result = UpdateSprintSchema.safeParse(raw);
	if (!result.success) throw new ValidationError(result.error.flatten());
	const data = result.data;

	const orm = drizzle(ctx.db, { schema });
	const existing = await orm
		.select({
			projectId: schema.sprints.projectId,
			startDate: schema.sprints.startDate,
			endDate: schema.sprints.endDate,
		})
		.from(schema.sprints)
		.where(and(eq(schema.sprints.id, id), eq(schema.sprints.workspaceId, ctx.workspaceId)))
		.get();
	if (!existing) throw new NotFoundError("Sprint not found");
	await requireSprintProjectWrite(ctx, existing.projectId);

	// Only when a date is sent, so a sprint already holding a bad pair can still be renamed.
	if ("startDate" in data || "endDate" in data) {
		assertDateOrder(
			"startDate" in data ? data.startDate : existing.startDate,
			"endDate" in data ? data.endDate : existing.endDate
		);
	}

	const fields = await validateSprintFields(
		ctx.db,
		ctx.workspaceId,
		existing.projectId,
		data.customFields ?? {}
	);

	const now = Math.floor(Date.now() / 1000);
	const setData = buildSprintSetData(data, now);

	const update = orm
		.update(schema.sprints)
		.set(setData)
		.where(and(eq(schema.sprints.id, id), eq(schema.sprints.workspaceId, ctx.workspaceId)))
		.toSQL();
	await ctx.db.batch([
		ctx.db.prepare(update.sql).bind(...update.params),
		...buildSprintFieldStatements(ctx.db, id, fields),
	]);

	return { ok: true };
}

export async function completeSprint(ctx: ServiceCtx, id: string) {
	const idCheck = IdSchema.safeParse(id);
	if (!idCheck.success)
		throw new ValidationError({ formErrors: idCheck.error.flatten().formErrors, fieldErrors: {} });
	const orm = drizzle(ctx.db, { schema });
	const sprint = await orm
		.select({ status: schema.sprints.status, projectId: schema.sprints.projectId })
		.from(schema.sprints)
		.where(and(eq(schema.sprints.id, id), eq(schema.sprints.workspaceId, ctx.workspaceId)))
		.get();

	if (!sprint) throw new NotFoundError("Sprint not found");
	await requireSprintProjectWrite(ctx, sprint.projectId);
	if (sprint.status !== "active") {
		throw new ValidationError({
			formErrors: ["Only active sprints can be completed"],
			fieldErrors: {},
		});
	}

	const now = Math.floor(Date.now() / 1000);
	await orm
		.update(schema.sprints)
		.set({ status: "completed", updatedAt: now })
		.where(and(eq(schema.sprints.id, id), eq(schema.sprints.workspaceId, ctx.workspaceId)));

	return { ok: true };
}

export async function deleteSprint(ctx: ServiceCtx, id: string) {
	const idCheck = IdSchema.safeParse(id);
	if (!idCheck.success)
		throw new ValidationError({ formErrors: idCheck.error.flatten().formErrors, fieldErrors: {} });
	const orm = drizzle(ctx.db, { schema });
	const existing = await orm
		.select({ id: schema.sprints.id, projectId: schema.sprints.projectId })
		.from(schema.sprints)
		.where(and(eq(schema.sprints.id, id), eq(schema.sprints.workspaceId, ctx.workspaceId)))
		.get();
	if (!existing) throw new NotFoundError("Sprint not found");
	await requireSprintProjectWrite(ctx, existing.projectId);

	// PROJ-863: unassign its issues explicitly — D1 doesn't guarantee FK enforcement
	// (see PROJ-407), so ON DELETE SET NULL alone can leave issues pointing at a
	// sprint that no longer exists. Field values go the same way (sprint_field_values).
	await ctx.db.batch([
		ctx.db
			.prepare("UPDATE issues SET sprint_id = NULL WHERE sprint_id = ? AND workspace_id = ?")
			.bind(id, ctx.workspaceId),
		ctx.db.prepare("DELETE FROM sprint_field_values WHERE sprint_id = ?").bind(id),
		ctx.db
			.prepare("DELETE FROM sprints WHERE id = ? AND workspace_id = ?")
			.bind(id, ctx.workspaceId),
	]);

	return { ok: true };
}

export async function moveIssuesToSprint(ctx: ServiceCtx, raw: unknown) {
	const result = MoveIssuesToSprintSchema.safeParse(raw);
	if (!result.success) throw new ValidationError(result.error.flatten());
	const { sprintId } = result.data;

	const orm = drizzle(ctx.db, { schema });
	const sprint = await orm
		.select({ id: schema.sprints.id, projectId: schema.sprints.projectId })
		.from(schema.sprints)
		.where(and(eq(schema.sprints.id, sprintId), eq(schema.sprints.workspaceId, ctx.workspaceId)))
		.get();
	if (!sprint) throw new NotFoundError("Sprint not found");
	await requireSprintProjectWrite(ctx, sprint.projectId);

	// PROJ-959: issueIds may mix UUIDs and refs like "PROJ-42"; everything below sees UUIDs.
	// Resolved only after the sprint and write checks, so a caller who can't write here
	// can't use the batch to probe refs; a ref to an issue the caller can't see fails as
	// "Issue not found: <ref>", same as an unknown one.
	const issueIds = await resolveIssueIdsParam(ctx, result.data.issueIds);

	// PROJ-357: requireSprintProjectWrite only checked the *sprint's* project.
	// Reject any caller-supplied issue that doesn't belong to that project —
	// otherwise a write grant on the sprint's project alone would let a caller
	// move issues from a project they have no access to (and sprints are
	// project-scoped, so cross-project membership would also be a data bug).
	const foreignIssues = await inChunks(issueIds, async (chunk) =>
		orm
			.select({ id: schema.issues.id })
			.from(schema.issues)
			.where(
				and(
					inArray(schema.issues.id, chunk),
					// PROJ-1100: scoped, not index-driving (see workspaceScopeNoIndex).
					workspaceScopeNoIndex(schema.issues.workspaceId, ctx.workspaceId),
					ne(schema.issues.projectId, sprint.projectId)
				)
			)
	);
	if (foreignIssues.length > 0) {
		throw new NotFoundError(`Issue not found: ${foreignIssues[0].id}`);
	}

	const now = Math.floor(Date.now() / 1000);
	// inChunks: issueIds is a caller-supplied batch, so keep each UPDATE under D1's
	// 100-bound-parameter cap. See services/sql.ts.
	await inChunks(issueIds, async (chunk) => {
		await orm
			.update(schema.issues)
			.set({ sprintId, updatedAt: now })
			.where(
				and(
					inArray(schema.issues.id, chunk),
					workspaceScopeNoIndex(schema.issues.workspaceId, ctx.workspaceId)
				)
			);
		return [];
	});

	// PROJ-871/PROJ-1018: no KV invalidation needed here; issues have no per-issue KV
	// cache (getIssue reads everything live from D1).
	return { ok: true, count: issueIds.length };
}
