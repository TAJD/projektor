import { drizzle, schema } from "@projektor/db";
import { and, asc, count, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import { IdSchema } from "../schemas/common";
import { CreateCustomFieldDefSchema, UpdateCustomFieldDefSchema } from "../schemas/custom-fields";
import { visibleProjectFilter, visibleProjectPredicate } from "./access";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { inChunks } from "./sql";
import type { ServiceCtx } from "./types";

export interface CustomFieldDef {
	id: string;
	workspace_id: string;
	project_id: string | null;
	key: string;
	label: string;
	type: string;
	options: string | null;
	created_at: number;
}

export interface CustomFieldValue {
	key: string;
	label: string;
	type: string;
	value: string;
}

export type AppliesTo = "issue" | "sprint";

export async function listCustomFieldDefs(
	ctx: ServiceCtx,
	projectId?: string | null,
	appliesTo: AppliesTo = "issue"
) {
	const orm = drizzle(ctx.db, { schema });
	const conditions = [
		eq(schema.customFieldDefinitions.workspaceId, ctx.workspaceId),
		eq(schema.customFieldDefinitions.appliesTo, appliesTo),
	];

	// PROJ-837: a project-scoped definition is only listed when the caller can see
	// its project (workspace-level definitions are visible to every member).
	const visible = visibleProjectFilter(ctx, schema.customFieldDefinitions.projectId);
	if (visible) {
		// biome-ignore lint/style/noNonNullAssertion: or() with two args never returns undefined
		conditions.push(or(isNull(schema.customFieldDefinitions.projectId), visible)!);
	}

	if (projectId !== undefined) {
		conditions.push(
			projectId !== null
				? // biome-ignore lint/style/noNonNullAssertion: or() with two args never returns undefined
					or(
						isNull(schema.customFieldDefinitions.projectId),
						eq(schema.customFieldDefinitions.projectId, projectId)
					)!
				: isNull(schema.customFieldDefinitions.projectId)
		);
	}

	const rows = await orm
		.select()
		.from(schema.customFieldDefinitions)
		.where(and(...conditions))
		.orderBy(asc(schema.customFieldDefinitions.createdAt));
	const defs = rows.map((d) => ({
		...d,
		options: d.options ? (JSON.parse(d.options) as string[]) : null,
	}));
	if (appliesTo === "issue") return defs;

	const counts = await countSprintsByField(
		ctx,
		defs.map((d) => d.id)
	);
	return defs.map((d) => ({ ...d, sprintCount: counts.get(d.id) ?? 0 }));
}

async function countSprintsByField(ctx: ServiceCtx, fieldIds: string[]) {
	const orm = drizzle(ctx.db, { schema });
	const rows = await inChunks(fieldIds, (chunk) =>
		orm
			.select({ fieldId: schema.sprintFieldValues.fieldId, n: count() })
			.from(schema.sprintFieldValues)
			.innerJoin(schema.sprints, eq(schema.sprints.id, schema.sprintFieldValues.sprintId))
			.where(
				and(
					inArray(schema.sprintFieldValues.fieldId, chunk),
					eq(schema.sprints.workspaceId, ctx.workspaceId),
					visibleProjectPredicate(ctx, schema.sprints.projectId)
				)
			)
			.groupBy(schema.sprintFieldValues.fieldId)
	);
	return new Map(rows.map((r) => [r.fieldId, r.n]));
}

function optionsError(message: string) {
	return new ValidationError({ formErrors: [message], fieldErrors: {} });
}

function assertOptionsAllowedForType(type: string, options: string[] | undefined) {
	if (type !== "select" && options && options.length > 0) {
		throw optionsError("options can only be set for select fields");
	}
}

const SPRINT_SELECT_NEEDS_OPTION = "A sprint select field needs at least one option";

async function assertCustomFieldKeyAvailable(
	orm: ReturnType<typeof drizzle>,
	workspaceId: string,
	projectId: string | null | undefined,
	key: string,
	appliesTo: AppliesTo
) {
	const projCondition = projectId
		? eq(schema.customFieldDefinitions.projectId, projectId)
		: isNull(schema.customFieldDefinitions.projectId);

	const existing = await orm
		.select({ id: schema.customFieldDefinitions.id })
		.from(schema.customFieldDefinitions)
		.where(
			and(
				eq(schema.customFieldDefinitions.workspaceId, workspaceId),
				projCondition,
				eq(schema.customFieldDefinitions.key, key),
				eq(schema.customFieldDefinitions.appliesTo, appliesTo)
			)
		)
		.get();
	if (existing) throw new ConflictError(`Custom field key '${key}' already exists`);
}

async function assertCustomFieldDefLimitNotReached(
	orm: ReturnType<typeof drizzle>,
	workspaceId: string
) {
	const count = await orm.$count(
		schema.customFieldDefinitions,
		eq(schema.customFieldDefinitions.workspaceId, workspaceId)
	);
	if (count >= 50) {
		throw new ValidationError({
			formErrors: ["Maximum of 50 custom field definitions per workspace"],
			fieldErrors: {},
		});
	}
}

export async function createCustomFieldDef(ctx: ServiceCtx, raw: unknown) {
	if (ctx.role === "member" || ctx.role === "viewer") throw new ForbiddenError();
	const result = CreateCustomFieldDefSchema.safeParse(raw);
	if (!result.success) throw new ValidationError(result.error.flatten());
	const { key, label, type, options, projectId, appliesTo = "issue" } = result.data;

	assertOptionsAllowedForType(type, options);
	if (appliesTo === "sprint" && type === "select" && !options?.length) {
		throw optionsError(SPRINT_SELECT_NEEDS_OPTION);
	}

	const orm = drizzle(ctx.db, { schema });
	await assertCustomFieldKeyAvailable(orm, ctx.workspaceId, projectId, key, appliesTo);
	await assertCustomFieldDefLimitNotReached(orm, ctx.workspaceId);

	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);
	await orm.insert(schema.customFieldDefinitions).values({
		id,
		workspaceId: ctx.workspaceId,
		projectId: projectId ?? null,
		key,
		label,
		type,
		options: options && options.length > 0 ? JSON.stringify(options) : null,
		createdAt: now,
		appliesTo,
	});

	return { id, key, label, type, appliesTo };
}

async function getCustomFieldDef(orm: ReturnType<typeof drizzle>, workspaceId: string, id: string) {
	const existing = await orm
		.select({
			id: schema.customFieldDefinitions.id,
			type: schema.customFieldDefinitions.type,
			options: schema.customFieldDefinitions.options,
			appliesTo: schema.customFieldDefinitions.appliesTo,
		})
		.from(schema.customFieldDefinitions)
		.where(
			and(
				eq(schema.customFieldDefinitions.id, id),
				eq(schema.customFieldDefinitions.workspaceId, workspaceId)
			)
		)
		.get();
	if (!existing) throw new NotFoundError("Custom field not found");
	return existing;
}

type CustomFieldDefRow = Awaited<ReturnType<typeof getCustomFieldDef>>;
type CustomFieldUpdate = ReturnType<typeof UpdateCustomFieldDefSchema.parse>;

function renamedOptions(existing: CustomFieldDefRow, { from, to }: { from: string; to: string }) {
	const options: string[] = existing.options ? (JSON.parse(existing.options) as string[]) : [];
	if (!options.includes(from)) throw optionsError(`'${from}' is not an option of this field`);
	if (options.includes(to)) throw optionsError(`'${to}' is already an option of this field`);
	return options.map((o) => (o === from ? to : o));
}

function nextOptions(existing: CustomFieldDefRow, data: CustomFieldUpdate): string[] | undefined {
	if (data.options === undefined && !data.renameOption) return undefined;
	if (existing.type !== "select") throw optionsError("options can only be set for select fields");
	if (data.options !== undefined && data.renameOption) {
		throw optionsError("Pass options or renameOption, not both");
	}
	const options = data.renameOption
		? renamedOptions(existing, data.renameOption)
		: (data.options ?? []);
	if (existing.appliesTo === "sprint" && options.length === 0) {
		throw optionsError(SPRINT_SELECT_NEEDS_OPTION);
	}
	return options;
}

// The values and the definition change in one batch. Both statements require the options
// this request read, so a concurrent options change can't strand values. A sprint field
// also requires that no sprint holds a value the new options lack.
function buildOptionsStatements(
	ctx: ServiceCtx,
	existing: CustomFieldDefRow,
	options: string[],
	rename: CustomFieldUpdate["renameOption"]
): D1PreparedStatement[] {
	const next = options.length > 0 ? JSON.stringify(options) : null;
	const statements: D1PreparedStatement[] = [];
	if (rename) {
		const table = existing.appliesTo === "sprint" ? "sprint_field_values" : "custom_field_values";
		statements.push(
			ctx.db
				.prepare(
					`UPDATE ${table} SET value = ?1 WHERE field_id = ?2 AND value = ?3
					 AND EXISTS (SELECT 1 FROM custom_field_definitions
					   WHERE id = ?2 AND workspace_id = ?4 AND options IS ?5)`
				)
				.bind(rename.to, existing.id, rename.from, ctx.workspaceId, existing.options)
		);
	}
	const keepsUsed =
		existing.appliesTo === "sprint" && !rename
			? `AND NOT EXISTS (SELECT 1 FROM sprint_field_values
				 WHERE field_id = ?2 AND value NOT IN (SELECT value FROM json_each(?1)))`
			: "";
	statements.push(
		ctx.db
			.prepare(
				`UPDATE custom_field_definitions SET options = ?1
				 WHERE id = ?2 AND workspace_id = ?3 AND options IS ?4 ${keepsUsed}`
			)
			.bind(next, existing.id, ctx.workspaceId, existing.options)
	);
	return statements;
}

async function explainRefusedOptions(
	ctx: ServiceCtx,
	fieldId: string,
	options: string[]
): Promise<never> {
	const { results } = await ctx.db
		.prepare(
			`SELECT DISTINCT value FROM sprint_field_values
			 WHERE field_id = ?1 AND value NOT IN (SELECT value FROM json_each(?2))`
		)
		.bind(fieldId, JSON.stringify(options))
		.all<{ value: string }>();
	if (results.length > 0) {
		const used = results.map((r) => `'${r.value}'`).join(", ");
		throw new ConflictError(`Sprints still use ${used}: change those sprints first`);
	}
	throw new ConflictError("Custom field options changed while saving. Try again");
}

export async function updateCustomFieldDef(ctx: ServiceCtx, id: string, raw: unknown) {
	if (ctx.role === "member" || ctx.role === "viewer") throw new ForbiddenError();
	const result = UpdateCustomFieldDefSchema.safeParse(raw);
	if (!result.success) throw new ValidationError(result.error.flatten());
	const data = result.data;

	const orm = drizzle(ctx.db, { schema });
	const existing = await getCustomFieldDef(orm, ctx.workspaceId, id);
	const options = nextOptions(existing, data);

	const statements =
		options === undefined ? [] : buildOptionsStatements(ctx, existing, options, data.renameOption);
	if (data.label !== undefined) {
		// Only if the options statement before it applied, so a refused update changes nothing.
		const onlyIfApplied = statements.length > 0 ? "AND changes() > 0" : "";
		statements.push(
			ctx.db
				.prepare(
					`UPDATE custom_field_definitions SET label = ?1
					 WHERE id = ?2 AND workspace_id = ?3 ${onlyIfApplied}`
				)
				.bind(data.label, id, ctx.workspaceId)
		);
	}
	if (statements.length === 0) throw optionsError("Nothing to update");

	const results = await ctx.db.batch(statements);
	if (options !== undefined) {
		const optionsResult = results[data.renameOption ? 1 : 0];
		if (optionsResult.meta.changes === 0) await explainRefusedOptions(ctx, id, options);
	}

	return { ok: true };
}

export async function deleteCustomFieldDef(ctx: ServiceCtx, id: string) {
	const idCheck = IdSchema.safeParse(id);
	if (!idCheck.success)
		throw new ValidationError({ formErrors: idCheck.error.flatten().formErrors, fieldErrors: {} });
	if (ctx.role === "member" || ctx.role === "viewer") throw new ForbiddenError();

	const orm = drizzle(ctx.db, { schema });
	const existing = await getCustomFieldDef(orm, ctx.workspaceId, id);
	const deleteDef = ctx.db
		.prepare("DELETE FROM custom_field_definitions WHERE id = ? AND workspace_id = ?")
		.bind(id, ctx.workspaceId);

	if (existing.appliesTo === "sprint") {
		const [values] = await ctx.db.batch([
			ctx.db.prepare("DELETE FROM sprint_field_values WHERE field_id = ?").bind(id),
			deleteDef,
		]);
		return { ok: true, removedValues: values.meta.changes };
	}

	const inUse = await orm
		.select({ issueId: schema.customFieldValues.issueId })
		.from(schema.customFieldValues)
		.where(eq(schema.customFieldValues.fieldId, id))
		.get();
	if (inUse) throw new ConflictError("Custom field is in use by one or more issues");

	await deleteDef.run();

	return { ok: true };
}

export async function seedDefaultCustomFields(db: D1Database, workspaceId: string) {
	const orm = drizzle(db, { schema });
	const existing = await orm
		.select({ id: schema.customFieldDefinitions.id })
		.from(schema.customFieldDefinitions)
		.where(
			and(
				eq(schema.customFieldDefinitions.workspaceId, workspaceId),
				eq(schema.customFieldDefinitions.key, "story_points"),
				eq(schema.customFieldDefinitions.appliesTo, "issue"),
				isNull(schema.customFieldDefinitions.projectId)
			)
		)
		.get();
	if (existing) return;

	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);
	await orm
		.insert(schema.customFieldDefinitions)
		.values({
			id,
			workspaceId,
			projectId: null,
			key: "story_points",
			label: "Story Points",
			type: "number",
			options: null,
			createdAt: now,
		})
		.onConflictDoNothing();
}

function assertValidCustomFieldValue(key: string, value: string, def: CustomFieldDefRecord) {
	if (def.type === "number") {
		if (Number.isNaN(parseFloat(value)) || !Number.isFinite(parseFloat(value))) {
			throw new ValidationError({
				formErrors: [],
				fieldErrors: { [key]: [`Custom field '${key}' expects a number`] },
			});
		}
	} else if (def.type === "select") {
		const options: string[] = def.options ? (JSON.parse(def.options) as string[]) : [];
		if (!options.includes(value)) {
			throw new ValidationError({
				formErrors: [],
				fieldErrors: { [key]: [`Value '${value}' is not a valid option for field '${key}'`] },
			});
		}
	} else if (def.type === "date") {
		const d = new Date(value);
		if (Number.isNaN(d.getTime())) {
			throw new ValidationError({
				formErrors: [],
				fieldErrors: { [key]: [`Custom field '${key}' expects a valid date`] },
			});
		}
	}
}

type CustomFieldDefRecord = typeof schema.customFieldDefinitions.$inferSelect;

export interface CustomFieldChanges {
	writes: Array<{ fieldId: string; value: string }>;
	clears: string[];
}

// Shared by issue and sprint writes. null or "" lands in `clears`.
function checkCustomFieldValues(
	defsByKey: ReadonlyMap<string, CustomFieldDefRecord>,
	customFields: Record<string, unknown>
): CustomFieldChanges {
	const writes: CustomFieldChanges["writes"] = [];
	const clears: string[] = [];

	for (const [key, rawValue] of Object.entries(customFields)) {
		const def = defsByKey.get(key);
		if (!def) {
			throw new ValidationError({
				formErrors: [],
				fieldErrors: { [key]: [`Unknown custom field key: ${key}`] },
			});
		}

		if (rawValue === null || rawValue === undefined || rawValue === "") {
			clears.push(def.id);
			continue;
		}

		const value = String(rawValue);
		assertValidCustomFieldValue(key, value, def);

		writes.push({ fieldId: def.id, value });
	}

	return { writes, clears };
}

// An issue or sprint sees its own project's fields and the workspace-wide ones; the project's wins.
async function validateFieldsFor(
	db: D1Database,
	workspaceId: string,
	projectId: string | SQL,
	appliesTo: AppliesTo,
	customFields: Record<string, unknown>
): Promise<CustomFieldChanges> {
	const orm = drizzle(db, { schema });
	const defs = await orm
		.select()
		.from(schema.customFieldDefinitions)
		.where(
			and(
				eq(schema.customFieldDefinitions.workspaceId, workspaceId),
				eq(schema.customFieldDefinitions.appliesTo, appliesTo),
				or(
					isNull(schema.customFieldDefinitions.projectId),
					eq(schema.customFieldDefinitions.projectId, projectId)
				)
			)
		);
	defs.sort((a, b) => Number(a.projectId !== null) - Number(b.projectId !== null));

	return checkCustomFieldValues(new Map(defs.map((d) => [d.key, d])), customFields);
}

// An update passes the issue, not its project, so this can run alongside the issue read.
export async function validateCustomFields(
	db: D1Database,
	workspaceId: string,
	target: { projectId: string } | { issueId: string },
	customFields: Record<string, unknown>
): Promise<CustomFieldChanges> {
	if (Object.keys(customFields).length === 0) return { writes: [], clears: [] };
	const projectId =
		"projectId" in target
			? target.projectId
			: sql`(SELECT project_id FROM issues WHERE id = ${target.issueId} AND workspace_id = ${workspaceId})`;
	return validateFieldsFor(db, workspaceId, projectId, "issue", customFields);
}

export async function validateSprintFields(
	db: D1Database,
	workspaceId: string,
	projectId: string,
	customFields: Record<string, unknown>
) {
	return validateFieldsFor(db, workspaceId, projectId, "sprint", customFields);
}

// json_each keeps the bound-parameter count fixed however many fields are written.
export function buildSprintFieldStatements(
	db: D1Database,
	sprintId: string,
	{ writes, clears }: CustomFieldChanges
): D1PreparedStatement[] {
	const statements: D1PreparedStatement[] = [];
	if (clears.length > 0) {
		statements.push(
			db
				.prepare(
					`DELETE FROM sprint_field_values
					 WHERE sprint_id = ? AND field_id IN (SELECT value FROM json_each(?))`
				)
				.bind(sprintId, JSON.stringify(clears))
		);
	}
	if (writes.length > 0) {
		statements.push(
			db
				.prepare(
					`INSERT INTO sprint_field_values (sprint_id, field_id, value)
					 SELECT ?, json_extract(j.value, '$.fieldId'), json_extract(j.value, '$.value')
					 FROM json_each(?) j WHERE true
					 ON CONFLICT (sprint_id, field_id) DO UPDATE SET value = excluded.value`
				)
				.bind(sprintId, JSON.stringify(writes))
		);
	}
	return statements;
}

export async function batchLoadSprintFields(
	db: D1Database,
	workspaceId: string,
	sprintIds: string[]
): Promise<Record<string, CustomFieldValue[]>> {
	const orm = drizzle(db, { schema });
	const rows = await inChunks(sprintIds, (chunk) =>
		orm
			.select({
				sprintId: schema.sprintFieldValues.sprintId,
				key: schema.customFieldDefinitions.key,
				label: schema.customFieldDefinitions.label,
				type: schema.customFieldDefinitions.type,
				value: schema.sprintFieldValues.value,
			})
			.from(schema.sprintFieldValues)
			.innerJoin(
				schema.customFieldDefinitions,
				eq(schema.customFieldDefinitions.id, schema.sprintFieldValues.fieldId)
			)
			.innerJoin(schema.sprints, eq(schema.sprints.id, schema.sprintFieldValues.sprintId))
			.where(
				and(
					inArray(schema.sprintFieldValues.sprintId, chunk),
					eq(schema.customFieldDefinitions.workspaceId, workspaceId),
					// A workspace-wide value is hidden once the sprint's project defines the same key.
					sql`(${schema.customFieldDefinitions.projectId} IS NOT NULL OR NOT EXISTS (
						SELECT 1 FROM custom_field_definitions p
						WHERE p.workspace_id = ${workspaceId} AND p.project_id = ${schema.sprints.projectId}
						  AND p.applies_to = 'sprint' AND p.key = ${schema.customFieldDefinitions.key}))`
				)
			)
			.orderBy(asc(schema.customFieldDefinitions.createdAt))
	);

	const bySprint: Record<string, CustomFieldValue[]> = {};
	for (const { sprintId, ...field } of rows) {
		if (!bySprint[sprintId]) bySprint[sprintId] = [];
		bySprint[sprintId].push(field);
	}
	return bySprint;
}

// PROJ-870: replaces writeCustomFieldValues' one-upsert-per-field loop. Builds (without
// executing) multi-row upserts for every custom-field write on one issue, so the caller can
// fold them into its own ctx.db.batch() alongside the issue write. Chunked for D1's
// 100-bound-param cap: 3 params/row x 30 rows = 90, same headroom as services/sql.ts.
const CUSTOM_FIELD_UPSERT_CHUNK_SIZE = 30; // 3 cols/row

export function buildCustomFieldUpsertStatements(
	db: D1Database,
	issueId: string,
	writes: ReadonlyArray<{ fieldId: string; value: string }>
): D1PreparedStatement[] {
	if (writes.length === 0) return [];
	const orm = drizzle(db, { schema });
	const statements: D1PreparedStatement[] = [];
	for (let i = 0; i < writes.length; i += CUSTOM_FIELD_UPSERT_CHUNK_SIZE) {
		const rowChunk = writes
			.slice(i, i + CUSTOM_FIELD_UPSERT_CHUNK_SIZE)
			.map(({ fieldId, value }) => ({ issueId, fieldId, value }));
		const query = orm
			.insert(schema.customFieldValues)
			.values(rowChunk)
			.onConflictDoUpdate({
				target: [schema.customFieldValues.issueId, schema.customFieldValues.fieldId],
				set: { value: sql`excluded.value` },
			})
			.toSQL();
		statements.push(db.prepare(query.sql).bind(...query.params));
	}
	return statements;
}

// Removes the issue's values for every key in the update, except on the fields about to be
// written. By key, not field: before PROJ-1291 a value could land on another project's field,
// and a project can define a key after an issue used the workspace's.
export function buildCustomFieldClearStatements(
	db: D1Database,
	workspaceId: string,
	issueId: string,
	keys: readonly string[],
	writes: CustomFieldChanges["writes"]
): D1PreparedStatement[] {
	if (keys.length === 0) return [];
	return [
		db
			.prepare(
				`DELETE FROM custom_field_values
				 WHERE issue_id = ?1
				   AND field_id IN (SELECT id FROM custom_field_definitions
				     WHERE workspace_id = ?2 AND applies_to = 'issue'
				       AND key IN (SELECT value FROM json_each(?3)))
				   AND field_id NOT IN (SELECT value FROM json_each(?4))`
			)
			.bind(
				issueId,
				workspaceId,
				JSON.stringify(keys),
				JSON.stringify(writes.map((w) => w.fieldId))
			),
	];
}

export async function batchLoadCustomFields(
	db: D1Database,
	workspaceId: string,
	issueIds: string[]
): Promise<Record<string, CustomFieldValue[]>> {
	if (issueIds.length === 0) return {};

	const orm = drizzle(db, { schema });

	// inChunks keeps each query under D1's 100-bound-parameter cap (one param per issue id
	// plus the workspaceId predicate). See services/sql.ts.
	const rows = await inChunks(issueIds, (chunk) =>
		// PROJ-197: scope by the field definition's workspace. Custom field definitions are
		// workspace-owned, so this confines results to the caller's workspace even if a
		// cross-workspace issueId is ever passed in — values whose definition lives in another
		// workspace are filtered out rather than leaked.
		orm
			.select({
				issueId: schema.customFieldValues.issueId,
				key: schema.customFieldDefinitions.key,
				label: schema.customFieldDefinitions.label,
				type: schema.customFieldDefinitions.type,
				value: schema.customFieldValues.value,
			})
			.from(schema.customFieldValues)
			.innerJoin(
				schema.customFieldDefinitions,
				eq(schema.customFieldDefinitions.id, schema.customFieldValues.fieldId)
			)
			.where(
				and(
					inArray(schema.customFieldValues.issueId, chunk),
					eq(schema.customFieldDefinitions.workspaceId, workspaceId)
				)
			)
	);

	const byIssue: Record<string, CustomFieldValue[]> = {};
	for (const r of rows) {
		if (!byIssue[r.issueId]) byIssue[r.issueId] = [];
		byIssue[r.issueId].push({ key: r.key, label: r.label, type: r.type, value: r.value });
	}
	return byIssue;
}
