import { drizzle, schema } from "@projektor/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
	CreateProjectTagSchema,
	DeleteProjectTagSchema,
	ListProjectTagsSchema,
	UpdateProjectTagSchema,
} from "../schemas/project-tags";
import { assertProjectAccess } from "./access";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { resolveProjectIdParam } from "./projects";
import { inChunks } from "./sql";
import type { ServiceCtx } from "./types";

const TAG_PALETTE = [
	"#e5484d",
	"#f76b15",
	"#ffb224",
	"#46a758",
	"#12a594",
	"#0090ff",
	"#8e4ec6",
	"#d6409f",
] as const;

export type TagRef = { id: string; name: string; color: string };

export function foldTagName(name: string): string {
	return name.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

function uniqueTagNames(names: readonly string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const name of names) {
		const fold = foldTagName(name);
		if (seen.has(fold)) continue;
		seen.add(fold);
		out.push(name);
	}
	return out;
}

const paletteCase = (indexExpr: string) =>
	`CASE (${indexExpr}) % ${TAG_PALETTE.length} ${TAG_PALETTE.map((c, i) => `WHEN ${i} THEN '${c}'`).join(" ")} END`;

const NEXT_COLOR_BASE =
	"(SELECT COUNT(*) FROM project_tags WHERE project_id = ? AND +workspace_id = ?)";

function now(): number {
	return Math.floor(Date.now() / 1000);
}

export function buildIssueTagStatements(
	ctx: ServiceCtx,
	opts: Readonly<{ issueId: string; projectId: string; names: readonly string[]; replace: boolean }>
): D1PreparedStatement[] {
	const names = uniqueTagNames(opts.names);
	const statements: D1PreparedStatement[] = [];
	if (names.length > 0) {
		const ts = now();
		const rows = names.map((name) => ({ id: crypto.randomUUID(), name, fold: foldTagName(name) }));
		statements.push(
			ctx.db
				.prepare(
					`INSERT INTO project_tags (id, workspace_id, project_id, name, name_fold, color, created_at, updated_at)
					 SELECT n.id, ?1, ?2, n.name, n.fold,
					        ${paletteCase("(SELECT COUNT(*) FROM project_tags WHERE project_id = ?2 AND +workspace_id = ?1) + n.rn - 1")},
					        ?3, ?3
					 FROM (
					   SELECT json_extract(j.value, '$.id') AS id, json_extract(j.value, '$.name') AS name,
					          json_extract(j.value, '$.fold') AS fold, ROW_NUMBER() OVER (ORDER BY j.key) AS rn
					   FROM json_each(?4) j
					   WHERE NOT EXISTS (SELECT 1 FROM project_tags e
					     WHERE e.project_id = ?2 AND +e.workspace_id = ?1 AND e.name_fold = json_extract(j.value, '$.fold'))
					 ) n WHERE true
					 ON CONFLICT (project_id, name_fold) DO NOTHING`
				)
				.bind(ctx.workspaceId, opts.projectId, ts, JSON.stringify(rows))
		);
	}
	if (opts.replace) {
		statements.push(
			ctx.db
				.prepare("DELETE FROM issue_tags WHERE issue_id = ? AND +workspace_id = ?")
				.bind(opts.issueId, ctx.workspaceId)
		);
	}
	if (names.length > 0) {
		statements.push(
			ctx.db
				.prepare(
					`INSERT OR IGNORE INTO issue_tags (issue_id, tag_id, workspace_id, project_id)
					 SELECT ?, t.id, t.workspace_id, t.project_id FROM project_tags t
					 WHERE t.project_id = ? AND +t.workspace_id = ?
					   AND t.name_fold IN (SELECT value FROM json_each(?))`
				)
				.bind(opts.issueId, opts.projectId, ctx.workspaceId, JSON.stringify(names.map(foldTagName)))
		);
	}
	return statements;
}

export async function loadTagsByIssue(
	ctx: ServiceCtx,
	issueIds: readonly string[]
): Promise<Map<string, TagRef[]>> {
	const byIssue = new Map<string, TagRef[]>();
	if (issueIds.length === 0) return byIssue;
	const orm = drizzle(ctx.db, { schema });
	const rows = await inChunks([...issueIds], (chunk) =>
		orm
			.select({
				issueId: schema.issueTags.issueId,
				id: schema.projectTags.id,
				name: schema.projectTags.name,
				color: schema.projectTags.color,
				fold: schema.projectTags.nameFold,
			})
			.from(schema.issueTags)
			.innerJoin(
				schema.projectTags,
				and(
					eq(schema.projectTags.id, schema.issueTags.tagId),
					sql`+${schema.projectTags.workspaceId} = ${schema.issueTags.workspaceId}`
				)
			)
			.where(
				and(
					inArray(schema.issueTags.issueId, chunk),
					sql`+${schema.issueTags.workspaceId} = ${ctx.workspaceId}`
				)
			)
	);
	rows.sort((a, b) => (a.fold < b.fold ? -1 : a.fold > b.fold ? 1 : 0));
	for (const row of rows) {
		const list = byIssue.get(row.issueId) ?? [];
		list.push({ id: row.id, name: row.name, color: row.color });
		byIssue.set(row.issueId, list);
	}
	return byIssue;
}

async function requireTagAdmin(ctx: ServiceCtx, projectParam: string): Promise<string> {
	const projectId = await resolveProjectIdParam(ctx, projectParam);
	const role = await assertProjectAccess(ctx, projectId, "read", {
		notFoundMessage: "Project not found",
	});
	if (role !== "owner" && role !== "admin") {
		throw new ForbiddenError("Managing a project's tags needs admin on the project");
	}
	return projectId;
}

type TagRow = { id: string; name: string; name_fold: string; color: string };

async function loadTag(ctx: ServiceCtx, projectId: string, tagId: string): Promise<TagRow> {
	const tag = await ctx.db
		.prepare(
			"SELECT id, name, name_fold, color FROM project_tags WHERE id = ? AND project_id = ? AND workspace_id = ?"
		)
		.bind(tagId, projectId, ctx.workspaceId)
		.first<TagRow>();
	if (!tag) throw new NotFoundError("Tag not found");
	return tag;
}

async function tagWithUsage(ctx: ServiceCtx, tagId: string) {
	const row = await ctx.db
		.prepare(
			`SELECT t.id, t.name, t.color,
			        (SELECT COUNT(*) FROM issue_tags it WHERE it.workspace_id = t.workspace_id AND it.tag_id = t.id) AS usageCount
			 FROM project_tags t WHERE t.id = ? AND t.workspace_id = ?`
		)
		.bind(tagId, ctx.workspaceId)
		.first<{ id: string; name: string; color: string; usageCount: number }>();
	if (!row) throw new NotFoundError("Tag not found");
	return row;
}

function clearLegacyLabelsStatement(
	ctx: ServiceCtx,
	tagId: string,
	guard?: { sql: string; params: unknown[] }
): D1PreparedStatement {
	return ctx.db
		.prepare(
			`UPDATE issues SET labels = '[]'
			 WHERE id IN (SELECT issue_id FROM issue_tags WHERE workspace_id = ? AND tag_id = ?)
			   AND +workspace_id = ? AND labels <> '[]'${guard ? ` AND ${guard.sql}` : ""}`
		)
		.bind(ctx.workspaceId, tagId, ctx.workspaceId, ...(guard?.params ?? []));
}

function isUniqueViolation(err: unknown): boolean {
	return /UNIQUE constraint failed/i.test(String(err));
}

export async function listProjectTags(ctx: ServiceCtx, raw: unknown) {
	const parsed = ListProjectTagsSchema.safeParse(raw);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const projectId = await resolveProjectIdParam(ctx, parsed.data.projectId);
	await assertProjectAccess(ctx, projectId, "read", { notFoundMessage: "Project not found" });
	const { results } = await ctx.db
		.prepare(
			`SELECT t.id, t.name, t.color, COUNT(it.issue_id) AS usageCount
			 FROM project_tags t
			 LEFT JOIN issue_tags it ON it.workspace_id = t.workspace_id AND it.tag_id = t.id
			 WHERE t.project_id = ? AND +t.workspace_id = ?
			 GROUP BY t.id ORDER BY t.name_fold`
		)
		.bind(projectId, ctx.workspaceId)
		.all<{ id: string; name: string; color: string; usageCount: number }>();
	return { items: results };
}

export async function createProjectTag(ctx: ServiceCtx, raw: unknown) {
	const parsed = CreateProjectTagSchema.safeParse(raw);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const projectId = await requireTagAdmin(ctx, parsed.data.projectId);
	const { name, color } = parsed.data;
	const id = crypto.randomUUID();
	const ts = now();
	const result = await ctx.db
		.prepare(
			`INSERT INTO project_tags (id, workspace_id, project_id, name, name_fold, color, created_at, updated_at)
			 SELECT ?, ?, ?, ?, ?, COALESCE(?, ${paletteCase(NEXT_COLOR_BASE)}), ?, ? WHERE true
			 ON CONFLICT (project_id, name_fold) DO NOTHING`
		)
		.bind(
			id,
			ctx.workspaceId,
			projectId,
			name,
			foldTagName(name),
			color ?? null,
			projectId,
			ctx.workspaceId,
			ts,
			ts
		)
		.run();
	if (result.meta.changes === 0) throw new ConflictError(`The project already has a tag "${name}"`);
	return tagWithUsage(ctx, id);
}

export async function updateProjectTag(ctx: ServiceCtx, raw: unknown) {
	const parsed = UpdateProjectTagSchema.safeParse(raw);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const projectId = await requireTagAdmin(ctx, parsed.data.projectId);
	const tag = await loadTag(ctx, projectId, parsed.data.tagId);
	const name = parsed.data.name ?? tag.name;
	const fold = foldTagName(name);
	const color = parsed.data.color ?? null;
	const ts = now();

	const target =
		fold === tag.name_fold
			? null
			: await ctx.db
					.prepare(
						"SELECT id FROM project_tags WHERE project_id = ? AND +workspace_id = ? AND name_fold = ?"
					)
					.bind(projectId, ctx.workspaceId, fold)
					.first<{ id: string }>();

	if (target) {
		const guard = {
			sql: "EXISTS (SELECT 1 FROM project_tags g WHERE g.id = ? AND g.workspace_id = ? AND g.name_fold = ?)",
			params: [target.id, ctx.workspaceId, fold],
		};
		const [renamed] = await ctx.db.batch([
			ctx.db
				.prepare(
					`UPDATE project_tags SET name = ?, name_fold = ?, color = COALESCE(?, color), updated_at = ?
					 WHERE id = ? AND workspace_id = ? AND name_fold = ?`
				)
				.bind(name, fold, color, ts, target.id, ctx.workspaceId, fold),
			clearLegacyLabelsStatement(ctx, tag.id, guard),
			ctx.db
				.prepare(
					`INSERT OR IGNORE INTO issue_tags (issue_id, tag_id, workspace_id, project_id)
					 SELECT issue_id, ?, workspace_id, project_id FROM issue_tags
					 WHERE workspace_id = ? AND tag_id = ? AND ${guard.sql}`
				)
				.bind(target.id, ctx.workspaceId, tag.id, ...guard.params),
			ctx.db
				.prepare(`DELETE FROM issue_tags WHERE workspace_id = ? AND tag_id = ? AND ${guard.sql}`)
				.bind(ctx.workspaceId, tag.id, ...guard.params),
			ctx.db
				.prepare(`DELETE FROM project_tags WHERE id = ? AND workspace_id = ? AND ${guard.sql}`)
				.bind(tag.id, ctx.workspaceId, ...guard.params),
		]);
		if ((renamed.meta.changes ?? 0) === 0) {
			throw new ConflictError(
				`The tag "${name}" was renamed or deleted while merging; nothing changed. Retry`
			);
		}
		return { ...(await tagWithUsage(ctx, target.id)), mergedFrom: tag.id };
	}

	try {
		const rename = ctx.db
			.prepare(
				"UPDATE project_tags SET name = ?, name_fold = ?, color = COALESCE(?, color), updated_at = ? WHERE id = ? AND workspace_id = ?"
			)
			.bind(name, fold, color, ts, tag.id, ctx.workspaceId);
		await ctx.db.batch(
			name === tag.name ? [rename] : [clearLegacyLabelsStatement(ctx, tag.id), rename]
		);
	} catch (err) {
		if (isUniqueViolation(err)) {
			throw new ConflictError(`A tag "${name}" was just created in this project; retry to merge`);
		}
		throw err;
	}
	return tagWithUsage(ctx, tag.id);
}

export async function deleteProjectTag(ctx: ServiceCtx, raw: unknown) {
	const parsed = DeleteProjectTagSchema.safeParse(raw);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const projectId = await requireTagAdmin(ctx, parsed.data.projectId);
	const tag = await loadTag(ctx, projectId, parsed.data.tagId);
	const [, removed] = await ctx.db.batch([
		clearLegacyLabelsStatement(ctx, tag.id),
		ctx.db
			.prepare("DELETE FROM issue_tags WHERE workspace_id = ? AND tag_id = ?")
			.bind(ctx.workspaceId, tag.id),
		ctx.db
			.prepare("DELETE FROM project_tags WHERE id = ? AND workspace_id = ?")
			.bind(tag.id, ctx.workspaceId),
	]);
	return { ok: true, removedFromIssues: removed.meta.changes ?? 0 };
}
