import {
	CreateFeedbackSourceSchema,
	GetFeedbackSourceSchema,
	ListFeedbackSourcesServiceSchema,
	RevokeFeedbackSourceSchema,
	RotateFeedbackSourceSchema,
	UpdateFeedbackSourceSchema,
} from "../schemas/feedback";
import { isWorkspaceAdmin, requireProjectInWorkspace } from "./access";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import type { ServiceCtx } from "./types";

export interface FeedbackSourceView {
	id: string;
	name: string;
	description: string | null;
	isActive: boolean;
	allowedOrigins: string[] | null;
	tokenPreview: string;
	createdAt: number;
	revokedAt: number | null;
}

export interface FeedbackSourceDetailView extends FeedbackSourceView {
	projectId: string;
}

/**
 * Decode the `allowed_origins` column. Writes always store JSON.stringify of a
 * validated string[], but the column is plain TEXT, so a hand-edited or legacy
 * value must not throw: anything that isn't a JSON array of strings is treated
 * as "no allowed origins" (fail closed — no CORS header is granted).
 */
export function parseAllowedOrigins(raw: string | null): string[] | null {
	if (!raw) return null;
	try {
		const value: unknown = JSON.parse(raw);
		if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value;
	} catch {
		// fall through to the warning below
	}
	console.warn("feedback_sources.allowed_origins is malformed; ignoring it");
	return null;
}

async function sha256hex(input: string): Promise<string> {
	const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
	return Array.from(new Uint8Array(buf))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

function newRawToken(): string {
	return `fbk_${crypto.randomUUID().replace(/-/g, "")}${crypto.randomUUID().replace(/-/g, "")}`;
}

interface SourceRow {
	id: string;
	project_id: string;
	token_hash: string;
	name: string;
	description: string | null;
	is_active: number;
	allowed_origins: string | null;
	created_at: number;
	revoked_at: number | null;
}

/** Workspace-wide source view: the project-scoped view plus the project it
 * belongs to and its feedback totals, so the global grid can group and label
 * cards without a second round trip per source. */
export interface WorkspaceFeedbackSourceView extends FeedbackSourceView {
	projectId: string;
	projectName: string | null;
	totalCount: number;
	lastSeenAt: number;
}

interface WorkspaceSourceRow extends SourceRow {
	project_name: string | null;
	total_count: number;
	last_seen_at: number | null;
}

// Resolve a source scoped to the workspace (404 before any role check). Management
// ops take a sourceId; when projectId is also given (REST routes always pass the
// URL path's projectId) the source must belong to that project too, so a source
// from project A can't be mutated via project B's path in the same workspace. MCP
// tools omit projectId and stay workspace-scoped, matching their existing contract.
async function requireSource(
	ctx: ServiceCtx,
	sourceId: string,
	projectId?: string
): Promise<SourceRow> {
	const clauses = ["id = ?", "workspace_id = ?"];
	const binds: unknown[] = [sourceId, ctx.workspaceId];
	if (projectId !== undefined) {
		clauses.push("project_id = ?");
		binds.push(projectId);
	}
	const row = await ctx.db
		.prepare(
			`SELECT id, project_id, token_hash, name, description, is_active, allowed_origins, created_at, revoked_at
       FROM feedback_sources WHERE ${clauses.join(" AND ")}`
		)
		.bind(...binds)
		.first<SourceRow>();
	if (!row) throw new NotFoundError("Feedback source not found");
	return row;
}

export async function createFeedbackSource(
	ctx: ServiceCtx,
	input: unknown
): Promise<{ id: string; token: string }> {
	const parsed = CreateFeedbackSourceSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { projectId, name, description, allowedOrigins } = parsed.data;

	await requireProjectInWorkspace(ctx, projectId);
	if (!isWorkspaceAdmin(ctx.role)) throw new ForbiddenError("Insufficient permissions");

	const token = newRawToken();
	const tokenHash = await sha256hex(token);
	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);

	await ctx.db
		.prepare(
			`INSERT INTO feedback_sources
       (id, token_hash, workspace_id, project_id, name, description, is_active,
        allowed_origins, created_by, created_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, NULL)`
		)
		.bind(
			id,
			tokenHash,
			ctx.workspaceId,
			projectId,
			name,
			description ?? null,
			allowedOrigins ? JSON.stringify(allowedOrigins) : null,
			ctx.userId,
			now
		)
		.run();

	return { id, token };
}

export async function listFeedbackSources(
	ctx: ServiceCtx,
	input: unknown
): Promise<FeedbackSourceView[] | WorkspaceFeedbackSourceView[]> {
	const parsed = ListFeedbackSourcesServiceSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { projectId } = parsed.data;

	if (!isWorkspaceAdmin(ctx.role)) throw new ForbiddenError("Insufficient permissions");

	// Workspace-wide list (no projectId): every source in the workspace, with
	// its project and feedback totals, ordered by project name. Admin/owner
	// only, same gate as the project-scoped list.
	if (!projectId) {
		const { results } = await ctx.db
			.prepare(
				`SELECT s.id, s.project_id, s.token_hash, s.name, s.description, s.is_active,
           s.allowed_origins, s.created_at, s.revoked_at, p.name AS project_name,
           COUNT(f.id) AS total_count, MAX(f.created_at) AS last_seen_at
         FROM feedback_sources s
         JOIN projects p ON p.id = s.project_id
         LEFT JOIN feedback f ON f.source_id = s.id
         WHERE s.workspace_id = ?
         GROUP BY s.id
         ORDER BY p.name ASC, s.created_at DESC`
			)
			.bind(ctx.workspaceId)
			.all<WorkspaceSourceRow>();

		return (results ?? []).map((r) => ({
			id: r.id,
			projectId: r.project_id,
			projectName: r.project_name,
			name: r.name,
			description: r.description,
			isActive: r.is_active === 1,
			allowedOrigins: parseAllowedOrigins(r.allowed_origins),
			tokenPreview: `${r.token_hash.slice(0, 12)}…`,
			createdAt: r.created_at,
			revokedAt: r.revoked_at,
			totalCount: r.total_count,
			lastSeenAt: r.last_seen_at ?? 0,
		}));
	}

	await requireProjectInWorkspace(ctx, projectId);

	const { results } = await ctx.db
		.prepare(
			`SELECT id, token_hash, name, description, is_active, allowed_origins, created_at, revoked_at
       FROM feedback_sources WHERE project_id = ? AND workspace_id = ? ORDER BY created_at DESC`
		)
		.bind(projectId, ctx.workspaceId)
		.all<SourceRow>();

	return (results ?? []).map((r) => ({
		id: r.id,
		name: r.name,
		description: r.description,
		isActive: r.is_active === 1,
		allowedOrigins: parseAllowedOrigins(r.allowed_origins),
		tokenPreview: `${r.token_hash.slice(0, 12)}…`,
		createdAt: r.created_at,
		revokedAt: r.revoked_at,
	}));
}

export async function getFeedbackSource(
	ctx: ServiceCtx,
	input: unknown
): Promise<FeedbackSourceDetailView> {
	const parsed = GetFeedbackSourceSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());

	const row = await requireSource(ctx, parsed.data.sourceId);
	return {
		id: row.id,
		projectId: row.project_id,
		name: row.name,
		description: row.description,
		isActive: row.is_active === 1,
		allowedOrigins: parseAllowedOrigins(row.allowed_origins),
		tokenPreview: `${row.token_hash.slice(0, 12)}…`,
		createdAt: row.created_at,
		revokedAt: row.revoked_at,
	};
}

export async function updateFeedbackSource(ctx: ServiceCtx, input: unknown): Promise<{ ok: true }> {
	const parsed = UpdateFeedbackSourceSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { sourceId, projectId, name, description, isActive } = parsed.data;

	const source = await requireSource(ctx, sourceId, projectId);
	if (!isWorkspaceAdmin(ctx.role)) throw new ForbiddenError("Insufficient permissions");
	if (source.revoked_at !== null) throw new ConflictError("Feedback source is revoked");

	const sets: string[] = [];
	const binds: unknown[] = [];
	if (name !== undefined) {
		sets.push("name = ?");
		binds.push(name);
	}
	if (description !== undefined) {
		sets.push("description = ?");
		binds.push(description);
	}
	if (isActive !== undefined) {
		sets.push("is_active = ?");
		binds.push(isActive ? 1 : 0);
	}
	binds.push(sourceId, ctx.workspaceId);

	await ctx.db
		.prepare(`UPDATE feedback_sources SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ?`)
		.bind(...binds)
		.run();

	return { ok: true };
}

export async function rotateFeedbackSourceToken(
	ctx: ServiceCtx,
	input: unknown
): Promise<{ token: string }> {
	const parsed = RotateFeedbackSourceSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { sourceId, projectId } = parsed.data;

	const source = await requireSource(ctx, sourceId, projectId);
	if (!isWorkspaceAdmin(ctx.role)) throw new ForbiddenError("Insufficient permissions");
	if (source.revoked_at !== null) throw new ConflictError("Feedback source is revoked");

	const token = newRawToken();
	const tokenHash = await sha256hex(token);
	await ctx.db
		.prepare("UPDATE feedback_sources SET token_hash = ? WHERE id = ? AND workspace_id = ?")
		.bind(tokenHash, sourceId, ctx.workspaceId)
		.run();

	return { token };
}

export async function revokeFeedbackSource(ctx: ServiceCtx, input: unknown): Promise<{ ok: true }> {
	const parsed = RevokeFeedbackSourceSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { sourceId, projectId } = parsed.data;

	await requireSource(ctx, sourceId, projectId);
	if (!isWorkspaceAdmin(ctx.role)) throw new ForbiddenError("Insufficient permissions");

	const now = Math.floor(Date.now() / 1000);
	await ctx.db
		.prepare("UPDATE feedback_sources SET revoked_at = ? WHERE id = ? AND workspace_id = ?")
		.bind(now, sourceId, ctx.workspaceId)
		.run();

	return { ok: true };
}
