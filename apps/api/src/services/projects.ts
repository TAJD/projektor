import { drizzle, schema } from "@projektor/db";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { PUBLIC_VIEWER_EMAIL, refusePublicCaller } from "../auth/public-viewer";
import { IdSchema } from "../schemas/common";
import { CreateProjectSchema, type ProjectOrderBy, UpdateProjectSchema } from "../schemas/projects";
import {
	canCreateProjects,
	effectiveProjectRole,
	isWorkspaceAdmin,
	visibleProjectPredicate,
	writableProjectPredicate,
} from "./access";
import { recordActivity } from "./activity";
import * as cache from "./cache";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { revalidateRealtimeAccess } from "./realtime";
import type { ServiceCtx } from "./types";
import { defaultWikiTemplateStatements } from "./wiki";

const WS_META_TTL = 60;
const WS_META_LOCAL_TTL_MS = 5000;
const PROJECTS_CACHE_KEY = (workspaceId: string) => `ws-meta:${workspaceId}:projects`;
const localCache = cache.createLocalCache<unknown[]>(WS_META_LOCAL_TTL_MS);

async function invalidateProjectsCache(ctx: ServiceCtx) {
	const cacheKey = PROJECTS_CACHE_KEY(ctx.workspaceId);
	await cache.invalidate(ctx.kv, cacheKey);
	localCache.invalidate(cacheKey);
}

export async function listProjects(
	ctx: ServiceCtx,
	opts: { includeArchived?: boolean; writable?: boolean; orderBy?: ProjectOrderBy } = {}
) {
	const rows = (await listProjectsByName(ctx, opts)) as Array<{ id: string }>;
	return opts.orderBy === "recent" ? sortByRecentView(ctx, rows) : rows;
}

// Applied after the by-name read: owner/admin rows come from a cache the whole workspace
// shares, so a per-user order must never be written back into it.
async function sortByRecentView<T extends { id: string }>(ctx: ServiceCtx, rows: readonly T[]) {
	const views = await drizzle(ctx.db, { schema })
		.select({
			projectId: schema.projectViews.projectId,
			viewedAt: schema.projectViews.viewedAt,
		})
		.from(schema.projectViews)
		.where(
			and(
				eq(schema.projectViews.userId, ctx.userId),
				eq(schema.projectViews.workspaceId, ctx.workspaceId)
			)
		);
	const viewedAt = new Map(views.map((v) => [v.projectId, Number(v.viewedAt)]));
	const at = (row: T) => viewedAt.get(row.id) ?? 0;
	// The sort is stable, so ties and unviewed projects keep the by-name order.
	return [...rows].sort((a, b) => at(b) - at(a));
}

const PROJECT_VIEW_THROTTLE_SECONDS = 300;

export async function recordProjectView(ctx: ServiceCtx, id: string): Promise<void> {
	// An agent's calls must not reorder its user's list, and every anonymous visitor is the
	// same user, so there is no personal order to keep.
	if (ctx.authKind !== "human" || ctx.auth?.method === "public") return;
	await getProject(ctx, id);
	const now = Math.floor(Date.now() / 1000);
	await ctx.db
		.prepare(
			`INSERT INTO project_views (user_id, project_id, workspace_id, viewed_at)
			 VALUES (?1, ?2, ?3, ?4)
			 ON CONFLICT (user_id, project_id) DO UPDATE SET viewed_at = excluded.viewed_at
			 WHERE project_views.viewed_at <= ?4 - ${PROJECT_VIEW_THROTTLE_SECONDS}
			    -- Switching back to a project must put it first again, however soon.
			    OR project_views.viewed_at < (
			         SELECT MAX(v.viewed_at) FROM project_views v
			         WHERE v.user_id = ?1 AND v.workspace_id = ?3)`
		)
		.bind(ctx.userId, id, ctx.workspaceId, now)
		.run();
}

async function listProjectsByName(
	ctx: ServiceCtx,
	opts: { includeArchived?: boolean; writable?: boolean }
) {
	const orm = drizzle(ctx.db, { schema });
	const includeArchived = opts.includeArchived ?? false;
	if (opts.writable) return listWritableProjects(ctx, includeArchived);

	// PROJ-311: owner/admin share the cached workspace list; others get an uncached per-user set.
	const visible = visibleProjectPredicate(ctx, schema.projects.id);
	if (!visible) {
		if (includeArchived) {
			return orm
				.select()
				.from(schema.projects)
				.where(eq(schema.projects.workspaceId, ctx.workspaceId))
				.orderBy(asc(schema.projects.name));
		}
		const cacheKey = PROJECTS_CACHE_KEY(ctx.workspaceId);
		const local = localCache.get(cacheKey);
		if (local) return local;
		const cached = await cache.get<unknown[]>(ctx.kv, cacheKey);
		if (cached) {
			localCache.set(cacheKey, cached);
			return cached;
		}
		const result = await orm
			.select()
			.from(schema.projects)
			.where(
				and(eq(schema.projects.workspaceId, ctx.workspaceId), isNull(schema.projects.archivedAt))
			)
			.orderBy(asc(schema.projects.name));
		await cache.set(ctx.kv, cacheKey, result, WS_META_TTL);
		localCache.set(cacheKey, result);
		return result;
	}

	const conditions = [eq(schema.projects.workspaceId, ctx.workspaceId), visible];
	if (!includeArchived) conditions.push(isNull(schema.projects.archivedAt));

	return orm
		.select()
		.from(schema.projects)
		.where(and(...conditions))
		.orderBy(asc(schema.projects.name));
}

async function listWritableProjects(ctx: ServiceCtx, includeArchived: boolean) {
	const orm = drizzle(ctx.db, { schema });
	const writable = writableProjectPredicate(ctx, schema.projects.id);
	const conditions = [eq(schema.projects.workspaceId, ctx.workspaceId)];
	if (writable) conditions.push(writable);
	if (!includeArchived) conditions.push(isNull(schema.projects.archivedAt));
	const role = isWorkspaceAdmin(ctx.role)
		? sql<"admin" | "member">`'admin'`
		: sql<"admin" | "member">`(
			SELECT CASE WHEN EXISTS (
				SELECT 1 FROM user_group_members ugm
				JOIN group_project_grants gpg ON gpg.group_id = ugm.group_id
				WHERE ugm.user_id = ${ctx.userId} AND gpg.project_id = ${schema.projects.id}
					AND gpg.role = 'admin'
			) OR EXISTS (
				SELECT 1 FROM project_access_grants pag
				WHERE pag.user_id = ${ctx.userId} AND pag.project_id = ${schema.projects.id}
					AND pag.role = 'admin'
			) THEN 'admin' ELSE 'member' END
		)`;
	const rows = await orm
		.select({ project: schema.projects, role })
		.from(schema.projects)
		.where(and(...conditions))
		.orderBy(asc(schema.projects.name));
	return rows.map((r) => ({ ...r.project, role: r.role }));
}

export interface ProjectSummary {
	id: string;
	name: string;
	key: string;
	slug: string | null;
	description: string | null;
	color: string | null;
	workspace_id: string;
	workspace_name: string;
	workspace_slug: string;
	open_issue_count: number;
	backlog_issue_count: number;
	archived_at: number | null;
	created_at: number;
	updated_at: number;
}

export async function listProjectsAcrossWorkspaces(
	userId: string,
	db: D1Database,
	includeArchived = false,
	workspaceId?: string,
	orderBy: ProjectOrderBy = "name",
	// Set for a token caller: skip workspaces whose lapse period this exceeds.
	idleDays?: number
): Promise<ProjectSummary[]> {
	const rows = await db
		.prepare(
			`SELECT
        p.id,
        p.name,
        p.key,
        p.slug,
        p.description,
        p.color,
        p.archived_at,
        p.created_at,
        p.updated_at,
        w.id   AS workspace_id,
        w.name AS workspace_name,
        w.slug AS workspace_slug,
        COUNT(CASE WHEN COALESCE(NULLIF(i.status_category, ''), i.status) NOT IN ('done','cancelled') THEN 1 END)
          AS open_issue_count,
        COUNT(CASE WHEN COALESCE(NULLIF(i.status_category, ''), i.status) NOT IN ('done','cancelled')
                     AND (ts.is_backlog = 1 OR (ts.id IS NULL AND i.status = 'backlog')) THEN 1 END)
          AS backlog_issue_count
      FROM projects p
      JOIN workspaces w         ON w.id  = p.workspace_id
      JOIN workspace_members wm ON wm.workspace_id = p.workspace_id AND wm.user_id = ?1
      JOIN users u              ON u.id = wm.user_id
      LEFT JOIN issues i        ON i.project_id = p.id
                               AND COALESCE(NULLIF(i.status_category, ''), i.status) NOT IN ('done','cancelled')
      LEFT JOIN task_statuses ts ON ts.id = i.status_id AND ts.workspace_id = p.workspace_id
      -- PROJ-311: in each workspace the user sees all projects if owner/admin there,
      -- otherwise only projects granted to their groups or directly to the user (indexed EXISTS).
      -- PROJ-1217: the anonymous viewer only ever sees granted projects, whatever its row says.
      WHERE ((wm.role IN ('owner','admin') AND u.email <> ?2)
         OR EXISTS (
              SELECT 1 FROM user_group_members ugm
              JOIN group_project_grants gpg ON gpg.group_id = ugm.group_id
              WHERE ugm.user_id = ?1 AND gpg.project_id = p.id)
         OR EXISTS (
              SELECT 1 FROM project_access_grants pag
              WHERE pag.user_id = ?1 AND pag.project_id = p.id))
        ${includeArchived ? "" : "AND p.archived_at IS NULL"}
        ${workspaceId ? "AND p.workspace_id = ?3" : ""}
        ${idleDays === undefined ? "" : `AND w.credential_lapse_days >= ?${workspaceId ? 4 : 3}`}
      GROUP BY p.id, p.name, p.key, p.slug, p.description, p.color, p.archived_at, p.created_at, p.updated_at,
               w.id, w.name, w.slug
      ORDER BY ${
				orderBy === "recent"
					? "(SELECT pv.viewed_at FROM project_views pv WHERE pv.user_id = wm.user_id AND pv.project_id = p.id) DESC, p.name, w.slug"
					: "w.slug, p.name"
			}`
		)
		.bind(
			userId,
			PUBLIC_VIEWER_EMAIL,
			...(workspaceId ? [workspaceId] : []),
			...(idleDays === undefined ? [] : [idleDays])
		)
		.all<ProjectSummary>();
	return rows.results;
}

const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9]*$/;

export async function resolveProjectIdParam(ctx: ServiceCtx, param: string): Promise<string> {
	if (!PROJECT_KEY_PATTERN.test(param)) return param;

	const orm = drizzle(ctx.db, { schema });
	const row = await orm
		.select({ id: schema.projects.id })
		.from(schema.projects)
		.where(and(eq(schema.projects.key, param), eq(schema.projects.workspaceId, ctx.workspaceId)))
		.get();
	if (!row) throw new NotFoundError("Project not found");
	return row.id;
}

export async function resolveVisibleProjectIdParam(
	ctx: ServiceCtx,
	param: string
): Promise<string> {
	if (!PROJECT_KEY_PATTERN.test(param)) return param;

	const orm = drizzle(ctx.db, { schema });
	const row = await orm
		.select({ id: schema.projects.id })
		.from(schema.projects)
		.where(and(eq(schema.projects.key, param), eq(schema.projects.workspaceId, ctx.workspaceId)))
		.get();
	if (!row) return crypto.randomUUID();
	if (!isWorkspaceAdmin(ctx.role) && (await effectiveProjectRole(ctx, row.id)) === null) {
		return crypto.randomUUID();
	}
	return row.id;
}

export async function getProject(ctx: ServiceCtx, id: string) {
	const orm = drizzle(ctx.db, { schema });
	const project = await orm
		.select()
		.from(schema.projects)
		.where(and(eq(schema.projects.id, id), eq(schema.projects.workspaceId, ctx.workspaceId)))
		.get();
	if (!project) throw new NotFoundError("Project not found");

	// PROJ-311: default-deny — a non-admin without a grant 404s (existence hidden).
	if (!isWorkspaceAdmin(ctx.role) && (await effectiveProjectRole(ctx, id)) === null) {
		throw new NotFoundError("Project not found");
	}
	return project;
}

// PROJ-376: pretty project URLs (/projects/view/<slug>) resolve here instead of
// the UUID route. Same visibility rules as getProject.
export async function getProjectBySlug(ctx: ServiceCtx, slug: string) {
	const orm = drizzle(ctx.db, { schema });
	const project = await orm
		.select()
		.from(schema.projects)
		.where(and(eq(schema.projects.slug, slug), eq(schema.projects.workspaceId, ctx.workspaceId)))
		.get();
	if (!project) throw new NotFoundError("Project not found");

	if (!isWorkspaceAdmin(ctx.role) && (await effectiveProjectRole(ctx, project.id)) === null) {
		throw new NotFoundError("Project not found");
	}
	return project;
}

function slugify(name: string): string {
	return (
		name
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "project"
	);
}

// Generates a workspace-unique slug from the project name, appending -2, -3, ...
// on collision. Bounded query count: at most one SELECT per candidate tried.
async function generateUniqueSlug(
	orm: ReturnType<typeof drizzle>,
	workspaceId: string,
	name: string
): Promise<string> {
	const base = slugify(name);
	let candidate = base;
	for (let n = 2; ; n++) {
		const existing = await orm
			.select({ id: schema.projects.id })
			.from(schema.projects)
			.where(and(eq(schema.projects.workspaceId, workspaceId), eq(schema.projects.slug, candidate)))
			.get();
		if (!existing) return candidate;
		candidate = `${base}-${n}`;
	}
}

export async function createProject(ctx: ServiceCtx, input: unknown) {
	refusePublicCaller(ctx);
	// Workspace owner/admin can always create; a delegated member may when an admin
	// turned on their per-workspace `can_create_projects` flag. Checked before parsing
	// so an unauthorized caller cannot probe the input schema.
	if (!(await canCreateProjects(ctx))) throw new ForbiddenError();

	const parsed = CreateProjectSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());

	const { name, key, description, agentWipLimit, color } = parsed.data;

	const orm = drizzle(ctx.db, { schema });
	const existing = await orm
		.select({ id: schema.projects.id })
		.from(schema.projects)
		.where(and(eq(schema.projects.workspaceId, ctx.workspaceId), eq(schema.projects.key, key)))
		.get();
	if (existing) throw new ConflictError(`Project key ${key} already exists`);

	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);
	const slug = await generateUniqueSlug(orm, ctx.workspaceId, name);

	const statements = [
		ctx.db
			.prepare(
				`INSERT INTO projects (id, workspace_id, name, key, slug, description, agent_wip_limit, color, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.bind(
				id,
				ctx.workspaceId,
				name,
				key,
				slug,
				description ?? null,
				agentWipLimit ?? null,
				color ?? null,
				now,
				now
			),
	];
	// Orphan workspace pages belong to the workspace, not to a delegated creator's project.
	// Only a workspace admin may hand them over; a delegated admin must not gain pages they
	// could not see before (PROJ-604 review). This runs before the template statements so
	// an adopting admin keeps the unsuffixed template slugs.
	if (isWorkspaceAdmin(ctx.role)) {
		statements.push(
			ctx.db
				.prepare(
					"UPDATE wiki_pages SET project_id = ? WHERE workspace_id = ? AND project_id IS NULL"
				)
				.bind(id, ctx.workspaceId)
		);
	}
	statements.push(
		...defaultWikiTemplateStatements(ctx.db, ctx.workspaceId, { id, key }, ctx.userId)
	);
	// Delegated creators get an explicit admin grant on the new project, written in the
	// same batch as the project row so a failed creation can never leave a stray grant
	// (or a project the creator cannot see). Workspace admins already bypass grants.
	if (!isWorkspaceAdmin(ctx.role)) {
		statements.push(
			ctx.db
				.prepare(
					"INSERT INTO project_access_grants (project_id, user_id, role) VALUES (?, ?, 'admin')"
				)
				.bind(id, ctx.userId)
		);
	}

	await ctx.db.batch(statements);

	await recordActivity(ctx, { entityType: "project", entityId: id, action: "created" });
	await invalidateProjectsCache(ctx);
	return { id, name, key, slug, color: color ?? null };
}

export async function updateProject(ctx: ServiceCtx, id: string, input: unknown) {
	refusePublicCaller(ctx);
	if (!isWorkspaceAdmin(ctx.role)) {
		// Project admins may configure their own project. Keep the existing 403 for
		// everyone else rather than revealing whether the project exists.
		const projectRole = await effectiveProjectRole(ctx, id);
		if (projectRole !== "admin") throw new ForbiddenError();
	}

	const parsed = UpdateProjectSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());

	const now = Math.floor(Date.now() / 1000);

	const setObj: Record<string, unknown> = {};
	if (parsed.data.name !== undefined) setObj.name = parsed.data.name;
	if (parsed.data.key !== undefined) setObj.key = parsed.data.key;
	if (parsed.data.description !== undefined) setObj.description = parsed.data.description;
	if (parsed.data.agentWipLimit !== undefined) setObj.agentWipLimit = parsed.data.agentWipLimit;
	if (parsed.data.color !== undefined) setObj.color = parsed.data.color;
	if (parsed.data.epicAutoClose !== undefined) setObj.epicAutoClose = parsed.data.epicAutoClose;
	if (parsed.data.archived !== undefined) setObj.archivedAt = parsed.data.archived ? now : null;

	if (Object.keys(setObj).length === 0)
		throw new ValidationError({ formErrors: ["Nothing to update"], fieldErrors: {} });

	setObj.updatedAt = now;

	const orm = drizzle(ctx.db, { schema });
	const existing = await orm
		.select({ id: schema.projects.id })
		.from(schema.projects)
		.where(and(eq(schema.projects.id, id), eq(schema.projects.workspaceId, ctx.workspaceId)))
		.get();
	if (!existing) throw new NotFoundError("Project not found");

	const newKey = parsed.data.key;
	const keyFree =
		newKey === undefined
			? undefined
			: sql`NOT EXISTS (SELECT 1 FROM projects other WHERE other.workspace_id = ${ctx.workspaceId} AND other.key = ${newKey} AND other.id <> ${id})`;

	const result = await orm
		.update(schema.projects)
		.set(setObj)
		.where(
			and(eq(schema.projects.id, id), eq(schema.projects.workspaceId, ctx.workspaceId), keyFree)
		);
	if (newKey !== undefined && result.meta.changes === 0)
		throw new ConflictError(`Project key ${newKey} already exists`);

	const diff: Record<string, unknown> = { ...setObj };
	delete diff.updatedAt;
	await recordActivity(ctx, { entityType: "project", entityId: id, action: "updated", diff });
	await invalidateProjectsCache(ctx);

	return { ok: true };
}

// ?1 = project id, ?2 = workspace id in every statement below.
const ISSUES_OF_PROJECT = "SELECT id FROM issues WHERE project_id = ?1 AND workspace_id = ?2";
const PAGES_OF_PROJECT = "SELECT id FROM wiki_pages WHERE project_id = ?1 AND workspace_id = ?2";

// PROJ-819: explicit cleanup for deleteProject, children before parents. Mirrors
// deleteIssue's per-issue list (PROJ-922) and the wiki purge's per-page list.
const PROJECT_CLEANUP_SQL: readonly string[] = [
	// Issue dependents.
	"DELETE FROM issues_fts WHERE rowid IN (SELECT search_rowid FROM issues WHERE project_id = ?1 AND workspace_id = ?2)",
	"DELETE FROM issue_tags WHERE workspace_id = ?2 AND project_id = ?1",
	`DELETE FROM issue_assignees WHERE issue_id IN (${ISSUES_OF_PROJECT})`,
	`DELETE FROM issue_comments WHERE issue_id IN (${ISSUES_OF_PROJECT})`,
	`DELETE FROM issue_links WHERE source_issue_id IN (${ISSUES_OF_PROJECT}) OR target_issue_id IN (${ISSUES_OF_PROJECT})`,
	`DELETE FROM custom_field_values WHERE issue_id IN (${ISSUES_OF_PROJECT})
	   OR field_id IN (SELECT id FROM custom_field_definitions WHERE project_id = ?1 AND workspace_id = ?2)`,
	`DELETE FROM sprint_field_values WHERE sprint_id IN (SELECT id FROM sprints WHERE project_id = ?1 AND workspace_id = ?2)
	   OR field_id IN (SELECT id FROM custom_field_definitions WHERE project_id = ?1 AND workspace_id = ?2)`,
	`DELETE FROM issue_file_claims WHERE issue_id IN (${ISSUES_OF_PROJECT})`,
	`DELETE FROM issue_leases WHERE issue_id IN (${ISSUES_OF_PROJECT})`,
	`DELETE FROM claim_conflicts WHERE rejected_issue_id IN (${ISSUES_OF_PROJECT}) OR holding_issue_id IN (${ISSUES_OF_PROJECT})`,
	`DELETE FROM wip_cap_denials WHERE project_id = ?1 AND workspace_id = ?2`,
	`DELETE FROM issue_gate_rejections WHERE issue_id IN (${ISSUES_OF_PROJECT})`,
	`DELETE FROM share_tokens WHERE workspace_id = ?2 AND issue_id IN (${ISSUES_OF_PROJECT})`,
	`DELETE FROM agent_messages WHERE workspace_id = ?2 AND scope IN (SELECT 'issue:' || id FROM issues WHERE project_id = ?1 AND workspace_id = ?2)`,
	`DELETE FROM attachments WHERE workspace_id = ?2 AND entity_type = 'issue' AND entity_id IN (${ISSUES_OF_PROJECT})`,
	`UPDATE agent_sessions SET issue_id = NULL WHERE workspace_id = ?2 AND issue_id IN (${ISSUES_OF_PROJECT})`,
	`UPDATE feedback SET linked_issue_id = NULL WHERE workspace_id = ?2 AND linked_issue_id IN (${ISSUES_OF_PROJECT})`,
	// Issues in other projects parented under one of these.
	`UPDATE issues SET parent_id = NULL WHERE workspace_id = ?2 AND project_id <> ?1 AND parent_id IN (${ISSUES_OF_PROJECT})`,
	// Wiki page dependents.
	`DELETE FROM wiki_fts WHERE rowid IN (SELECT search_rowid FROM wiki_pages WHERE project_id = ?1 AND workspace_id = ?2)`,
	`DELETE FROM wiki_revisions WHERE page_id IN (${PAGES_OF_PROJECT})`,
	`DELETE FROM wiki_blocks WHERE page_id IN (${PAGES_OF_PROJECT})`,
	`DELETE FROM wiki_drafts WHERE page_id IN (${PAGES_OF_PROJECT})`,
	`DELETE FROM wiki_share_tokens WHERE workspace_id = ?2 AND wiki_page_id IN (${PAGES_OF_PROJECT})`,
	`DELETE FROM wiki_watchers WHERE page_id IN (${PAGES_OF_PROJECT})`,
	`DELETE FROM wiki_notifications WHERE page_id IN (${PAGES_OF_PROJECT})`,
	`DELETE FROM wiki_redirects WHERE page_id IN (${PAGES_OF_PROJECT})`,
	`DELETE FROM wiki_links WHERE source_page_id IN (${PAGES_OF_PROJECT})`,
	// Links from other projects into this one: re-point to another live page they still
	// match (outside this project), else unresolve — same rule as a wiki purge (PROJ-814).
	`UPDATE wiki_links SET target_page_id = (
	   SELECT p.id FROM wiki_pages p
	   WHERE p.workspace_id = ?2 AND p.deleted_at IS NULL AND (p.project_id IS NULL OR p.project_id <> ?1)
	     AND ((COALESCE(wiki_links.target_kind, 'title') = 'title' AND p.title_fold = wiki_links.target_fold)
	       OR (wiki_links.target_kind = 'slug' AND p.slug = wiki_links.target_text))
	   ORDER BY p.created_at, p.id LIMIT 1)
	 WHERE workspace_id = ?2 AND target_page_id IN (${PAGES_OF_PROJECT})`,
	`DELETE FROM attachments WHERE workspace_id = ?2 AND entity_type = 'wiki_page' AND entity_id IN (${PAGES_OF_PROJECT})`,
	// wiki_ref attachments elsewhere pointing at this project's pages (the FK column).
	`DELETE FROM attachments WHERE workspace_id = ?2 AND linked_wiki_page_id IN (${PAGES_OF_PROJECT})`,
	// Project-level rows.
	"DELETE FROM sprints WHERE project_id = ?1 AND workspace_id = ?2",
	"DELETE FROM group_project_grants WHERE project_id = ?1",
	"DELETE FROM project_access_grants WHERE project_id = ?1",
	"DELETE FROM project_views WHERE project_id = ?1 AND workspace_id = ?2",
	"DELETE FROM feedback WHERE project_id = ?1 AND workspace_id = ?2",
	"DELETE FROM feedback_sources WHERE project_id = ?1 AND workspace_id = ?2",
	"DELETE FROM custom_field_definitions WHERE project_id = ?1 AND workspace_id = ?2",
	"DELETE FROM project_tags WHERE project_id = ?1 AND workspace_id = ?2",
	// Then the parents.
	"DELETE FROM issues WHERE project_id = ?1 AND workspace_id = ?2",
	"DELETE FROM wiki_pages WHERE project_id = ?1 AND workspace_id = ?2",
	"DELETE FROM projects WHERE id = ?1 AND workspace_id = ?2",
];

export async function deleteProject(ctx: ServiceCtx, id: string) {
	const idCheck = IdSchema.safeParse(id);
	if (!idCheck.success)
		throw new ValidationError({ formErrors: idCheck.error.flatten().formErrors, fieldErrors: {} });
	if (ctx.role !== "owner") throw new ForbiddenError();

	const orm = drizzle(ctx.db, { schema });
	const project = await orm
		.select({ id: schema.projects.id })
		.from(schema.projects)
		.where(and(eq(schema.projects.id, id), eq(schema.projects.workspaceId, ctx.workspaceId)))
		.get();
	if (!project) throw new NotFoundError("Project not found");

	// PROJ-819/918: D1 doesn't guarantee the FK cascades the schema declares (PROJ-407),
	// and several references have no FK at all (FTS mirrors, R2 objects, other projects'
	// links into this one). Clean everything up explicitly. Every statement is set-based
	// (subqueries keyed on the project), so the statement and bound-parameter counts stay
	// constant however large the project is; the whole thing is one atomic batch. R2
	// objects are listed first and deleted only after the batch commits.
	const r2Keys = (
		await ctx.db
			.prepare(
				`SELECT r2_key AS k FROM attachments
				 WHERE workspace_id = ?2 AND kind = 'file' AND r2_key IS NOT NULL AND (
				   (entity_type = 'issue' AND entity_id IN (${ISSUES_OF_PROJECT}))
				   OR (entity_type = 'wiki_page' AND entity_id IN (${PAGES_OF_PROJECT})))`
			)
			.bind(id, ctx.workspaceId)
			.all<{ k: string }>()
	).results.map((r) => r.k);

	await ctx.db.batch(
		PROJECT_CLEANUP_SQL.map((sql) =>
			sql.includes("?2")
				? ctx.db.prepare(sql).bind(id, ctx.workspaceId)
				: ctx.db.prepare(sql).bind(id)
		)
	);
	await revalidateRealtimeAccess(ctx);

	for (let i = 0; i < r2Keys.length; i += 1000) {
		try {
			await ctx.r2.delete(r2Keys.slice(i, i + 1000));
		} catch (err) {
			console.error("deleteProject: R2 cleanup failed", { id, err: String(err) });
		}
	}

	await recordActivity(ctx, { entityType: "project", entityId: id, action: "deleted" });
	await invalidateProjectsCache(ctx);
	return { ok: true };
}
