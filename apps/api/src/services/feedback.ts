import {
	BulkFeedbackIdsSchema,
	ConvertFeedbackSchema,
	canonicalOrigin,
	ListFeedbackSchema,
	SubmitFeedbackSchema,
	UpdateFeedbackSchema,
} from "../schemas/feedback";
import { canWriteProject, requireProjectAccess, requireProjectInWorkspace } from "./access";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { parseAllowedOrigins } from "./feedback-sources";
import { createIssue } from "./issue-create";
import { inChunks } from "./sql";
import type { ServiceCtx } from "./types";

async function requireProjectWriteAccess(ctx: ServiceCtx, projectId: string): Promise<void> {
	await requireProjectInWorkspace(ctx, projectId);
	const role = await requireProjectAccess(ctx, projectId);
	if (!canWriteProject(role)) throw new ForbiddenError("Insufficient permissions");
}

export async function hashFeedbackToken(token: string): Promise<string> {
	const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
	return Array.from(new Uint8Array(buf))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

interface SubmitSourceRow {
	id: string;
	workspace_id: string;
	project_id: string;
	is_active: number;
	allowed_origins: string | null;
	revoked_at: number | null;
}

async function resolveFeedbackSource(db: D1Database, tokenHash: string): Promise<SubmitSourceRow> {
	const source = await db
		.prepare(
			`SELECT id, workspace_id, project_id, is_active, allowed_origins, revoked_at
       FROM feedback_sources WHERE token_hash = ?`
		)
		.bind(tokenHash)
		.first<SubmitSourceRow>();

	// Unknown or revoked → treated as an invalid credential (route maps NotFound → 401).
	if (!source || source.revoked_at !== null) throw new NotFoundError("Invalid feedback token");
	// Inactive → the credential is real but the source is paused (kill switch) → 403.
	if (source.is_active !== 1) throw new ForbiddenError("Feedback source is inactive");

	return source;
}

// Entries saved before PROJ-1236 may not be canonical.
function listsOrigin(allowed: string[], requestOrigin: string): boolean {
	return allowed.some((entry) => canonicalOrigin(entry) === requestOrigin);
}

// A request with no Origin is a server-side caller; an empty list restricts nothing.
function assertOriginAllowed(source: SubmitSourceRow, requestOrigin: string | null): void {
	const allowed = parseAllowedOrigins(source.allowed_origins);
	if (!allowed?.length || requestOrigin === null) return;
	if (requestOrigin === "null" || !listsOrigin(allowed, requestOrigin)) {
		throw new ForbiddenError("Origin not allowed");
	}
}

function parseSubmitFeedbackBody(rawBody: unknown) {
	const parsed = SubmitFeedbackSchema.safeParse(rawBody);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	return parsed.data;
}

async function insertFeedbackRow(
	db: D1Database,
	source: SubmitSourceRow,
	d: ReturnType<typeof parseSubmitFeedbackBody>
): Promise<string> {
	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);
	await db
		.prepare(
			`INSERT INTO feedback
       (id, source_id, workspace_id, project_id, rating, rating_scale, body, submitter_label,
        source_url, app_version, status, linked_issue_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', NULL, ?)`
		)
		.bind(
			id,
			source.id,
			source.workspace_id,
			source.project_id,
			d.rating ?? null,
			d.ratingScale ?? null,
			d.body ?? null,
			d.submitterLabel ?? null,
			d.sourceUrl ?? null,
			d.appVersion ?? null,
			now
		)
		.run();
	return id;
}

function resolveCorsAllowOrigin(
	source: SubmitSourceRow,
	requestOrigin: string | null
): string | null {
	const allowed = parseAllowedOrigins(source.allowed_origins);
	return allowed && requestOrigin && listsOrigin(allowed, requestOrigin) ? requestOrigin : null;
}

export async function submitFeedback(
	db: D1Database,
	token: string,
	rawBody: unknown,
	requestOrigin: string | null
): Promise<{ id: string; corsAllowOrigin: string | null }> {
	const tokenHash = await hashFeedbackToken(token);
	const source = await resolveFeedbackSource(db, tokenHash);
	assertOriginAllowed(source, requestOrigin);
	const d = parseSubmitFeedbackBody(rawBody);
	const id = await insertFeedbackRow(db, source, d);
	const corsAllowOrigin = resolveCorsAllowOrigin(source, requestOrigin);
	return { id, corsAllowOrigin };
}

export interface FeedbackView {
	id: string;
	sourceId: string;
	sourceName: string | null;
	rating: number | null;
	ratingScale: string | null;
	body: string | null;
	submitterLabel: string | null;
	sourceUrl: string | null;
	appVersion: string | null;
	status: string;
	linkedIssueId: string | null;
	linkedIssueRef: string | null;
	createdAt: number;
}

interface FeedbackJoinRow {
	id: string;
	source_id: string;
	source_name: string | null;
	rating: number | null;
	rating_scale: string | null;
	body: string | null;
	submitter_label: string | null;
	source_url: string | null;
	app_version: string | null;
	status: string;
	linked_issue_id: string | null;
	linked_issue_ref: string | null;
	created_at: number;
}

export async function listFeedback(ctx: ServiceCtx, input: unknown): Promise<FeedbackView[]> {
	const parsed = ListFeedbackSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { projectId, status, sourceId } = parsed.data;

	await requireProjectInWorkspace(ctx, projectId);
	await requireProjectAccess(ctx, projectId);

	const clauses = ["f.project_id = ?", "f.workspace_id = ?"];
	const binds: unknown[] = [projectId, ctx.workspaceId];
	if (status) {
		clauses.push("f.status = ?");
		binds.push(status);
	}
	if (sourceId) {
		clauses.push("f.source_id = ?");
		binds.push(sourceId);
	}

	const { results } = await ctx.db
		.prepare(
			`SELECT f.id, f.source_id, s.name AS source_name, f.rating, f.rating_scale, f.body,
            f.submitter_label, f.source_url, f.app_version, f.status, f.linked_issue_id, f.created_at,
            p.key || '-' || i.number AS linked_issue_ref
       FROM feedback f
       LEFT JOIN feedback_sources s ON s.id = f.source_id
       LEFT JOIN issues i ON i.id = f.linked_issue_id AND i.workspace_id = f.workspace_id
       LEFT JOIN projects p ON p.id = i.project_id
       WHERE ${clauses.join(" AND ")}
       ORDER BY f.created_at DESC, f.rowid DESC`
		)
		.bind(...binds)
		.all<FeedbackJoinRow>();

	return (results ?? []).map((r) => ({
		id: r.id,
		sourceId: r.source_id,
		sourceName: r.source_name,
		rating: r.rating,
		ratingScale: r.rating_scale,
		body: r.body,
		submitterLabel: r.submitter_label,
		sourceUrl: r.source_url,
		appVersion: r.app_version,
		status: r.status,
		linkedIssueId: r.linked_issue_id,
		linkedIssueRef: r.linked_issue_ref,
		createdAt: r.created_at,
	}));
}

interface FeedbackScopeRow {
	project_id: string;
}

// REST always passes the URL path's projectId (scoping the lookup, 404 on mismatch);
// MCP omits it and the row's own project_id is used instead.
async function requireFeedbackScope(
	ctx: ServiceCtx,
	feedbackId: string,
	projectId: string | undefined
): Promise<string> {
	const clauses = ["id = ?", "workspace_id = ?"];
	const binds: unknown[] = [feedbackId, ctx.workspaceId];
	if (projectId) {
		clauses.push("project_id = ?");
		binds.push(projectId);
	}
	const row = await ctx.db
		.prepare(`SELECT project_id FROM feedback WHERE ${clauses.join(" AND ")}`)
		.bind(...binds)
		.first<FeedbackScopeRow>();
	if (!row) throw new NotFoundError("Feedback not found");
	return row.project_id;
}

export async function updateFeedbackStatus(ctx: ServiceCtx, input: unknown): Promise<{ ok: true }> {
	const parsed = UpdateFeedbackSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { projectId, feedbackId, status } = parsed.data;

	const resolvedProjectId = await requireFeedbackScope(ctx, feedbackId, projectId);
	await requireProjectWriteAccess(ctx, resolvedProjectId);

	await ctx.db
		.prepare("UPDATE feedback SET status = ? WHERE id = ? AND workspace_id = ?")
		.bind(status, feedbackId, ctx.workspaceId)
		.run();

	return { ok: true };
}

function ratingLabel(rating: number | null, scale: string | null): string {
	if (rating === null) return "Rating";
	if (scale === "thumbs") return rating > 0 ? "👍 Positive" : "👎 Negative";
	return `${rating}★`;
}

interface ConvertFeedbackRow {
	rating: number | null;
	rating_scale: string | null;
	body: string | null;
	status: string;
	linked_issue_id: string | null;
}

// Issues can be shared publicly, so their text never names the sender (PROJ-1180).
function conversionFooter(fb: Pick<ConvertFeedbackRow, "rating" | "rating_scale">): string {
	const rating = fb.rating !== null ? `, rating: ${fb.rating} (${fb.rating_scale})` : "";
	return `— submitted via feedback source${rating}`;
}

export async function convertFeedbackToIssue(
	ctx: ServiceCtx,
	input: unknown
): Promise<{ id: string; number?: number }> {
	const parsed = ConvertFeedbackSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { projectId, feedbackId } = parsed.data;

	const resolvedProjectId = await requireFeedbackScope(ctx, feedbackId, projectId);
	await requireProjectWriteAccess(ctx, resolvedProjectId);

	const fb = await ctx.db
		.prepare(
			`SELECT rating, rating_scale, body, status, linked_issue_id
       FROM feedback WHERE id = ? AND project_id = ? AND workspace_id = ?`
		)
		.bind(feedbackId, resolvedProjectId, ctx.workspaceId)
		.first<ConvertFeedbackRow>();
	if (!fb) throw new NotFoundError("Feedback not found");
	// Already converted — reject re-conversion rather than silently creating a
	// second issue or re-linking; the caller should follow the existing linked issue.
	if (fb.linked_issue_id) throw new ConflictError("Feedback already converted to an issue");

	const title = fb.body
		? fb.body.slice(0, 120)
		: `${ratingLabel(fb.rating, fb.rating_scale)} feedback`;
	const footer = conversionFooter(fb);

	const issue = await createIssue(ctx, {
		projectId: resolvedProjectId,
		title,
		body: [fb.body ?? "", "", footer].join("\n"),
		priority: "medium",
	});

	await ctx.db
		.prepare(
			"UPDATE feedback SET linked_issue_id = ?, status = 'actioned' WHERE id = ? AND workspace_id = ?"
		)
		.bind(issue.id, feedbackId, ctx.workspaceId)
		.run();

	return issue;
}

export async function bulkMarkReviewed(
	ctx: ServiceCtx,
	input: unknown
): Promise<{ updated: number }> {
	const parsed = BulkFeedbackIdsSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { projectId, feedbackIds } = parsed.data;

	await requireProjectWriteAccess(ctx, projectId);

	let updated = 0;
	await inChunks(feedbackIds, async (chunk) => {
		const placeholders = chunk.map(() => "?").join(", ");
		const result = await ctx.db
			.prepare(
				`UPDATE feedback SET status = 'reviewed'
         WHERE id IN (${placeholders}) AND project_id = ? AND workspace_id = ?`
			)
			.bind(...chunk, projectId, ctx.workspaceId)
			.run();
		updated += result.meta.changes;
		return [];
	});

	return { updated };
}

interface BulkConvertFeedbackRow {
	id: string;
	rating: number | null;
	rating_scale: string | null;
	body: string | null;
	linked_issue_id: string | null;
}

export async function bulkConvertToIssue(
	ctx: ServiceCtx,
	input: unknown
): Promise<{ id: string; number?: number; convertedCount: number }> {
	const parsed = BulkFeedbackIdsSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { projectId, feedbackIds } = parsed.data;

	await requireProjectWriteAccess(ctx, projectId);

	const rows = await inChunks(feedbackIds, (chunk) => {
		const placeholders = chunk.map(() => "?").join(", ");
		return ctx.db
			.prepare(
				`SELECT id, rating, rating_scale, body, linked_issue_id
         FROM feedback WHERE id IN (${placeholders}) AND project_id = ? AND workspace_id = ?`
			)
			.bind(...chunk, projectId, ctx.workspaceId)
			.all<BulkConvertFeedbackRow>()
			.then((r) => r.results);
	});
	if (rows.length !== feedbackIds.length) throw new NotFoundError("Feedback not found");
	// All-or-nothing: any row already converted rejects the whole batch rather than
	// partially converting or silently re-linking.
	if (rows.some((r) => r.linked_issue_id)) {
		throw new ConflictError("One or more selected items are already linked to an issue");
	}

	const byId = new Map(rows.map((r) => [r.id, r]));
	const orderedRows = feedbackIds
		.map((id) => byId.get(id))
		.filter((r): r is BulkConvertFeedbackRow => r !== undefined);
	const body = orderedRows
		.map((fb, i) => {
			const footer = conversionFooter(fb);
			return [`${i + 1}. ${ratingLabel(fb.rating, fb.rating_scale)}`, fb.body ?? "", footer].join(
				"\n"
			);
		})
		.join("\n\n");

	const issue = await createIssue(ctx, {
		projectId,
		title: `${feedbackIds.length} feedback items`,
		body,
		priority: "medium",
	});

	await inChunks(feedbackIds, (chunk) => {
		const placeholders = chunk.map(() => "?").join(", ");
		return ctx.db
			.prepare(
				`UPDATE feedback SET linked_issue_id = ?, status = 'actioned'
         WHERE id IN (${placeholders}) AND workspace_id = ?`
			)
			.bind(issue.id, ...chunk, ctx.workspaceId)
			.run()
			.then(() => []);
	});

	return { ...issue, convertedCount: feedbackIds.length };
}

export interface FeedbackVersionSummary {
	appVersion: string | null;
	totalCount: number;
	withCommentCount: number;
	thumbsUpPct: number | null;
	avgFiveStar: number | null;
	lastSeenAt: number;
}

export interface FeedbackSourceSummary {
	sourceId: string;
	sourceName: string | null;
	totalCount: number;
	newCount: number;
	versions: FeedbackVersionSummary[];
}

interface FeedbackSummaryRow {
	source_id: string;
	source_name: string | null;
	app_version: string | null;
	total: number;
	new_count: number;
	thumbs_up: number;
	thumbs_total: number;
	five_star_avg: number | null;
	five_star_total: number;
	with_comment_count: number;
	last_seen_at: number;
}

export async function getFeedbackSummary(
	ctx: ServiceCtx,
	input: Readonly<{ projectId: string }>
): Promise<FeedbackSourceSummary[]> {
	const { projectId } = input;

	await requireProjectInWorkspace(ctx, projectId);
	await requireProjectAccess(ctx, projectId);

	const { results } = await ctx.db
		.prepare(
			`SELECT
         f.source_id, s.name AS source_name, f.app_version,
         COUNT(*) AS total,
         SUM(CASE WHEN f.status = 'new' THEN 1 ELSE 0 END) AS new_count,
         SUM(CASE WHEN f.rating_scale = 'thumbs' AND f.rating > 0 THEN 1 ELSE 0 END) AS thumbs_up,
         SUM(CASE WHEN f.rating_scale = 'thumbs' THEN 1 ELSE 0 END) AS thumbs_total,
         AVG(CASE WHEN f.rating_scale = 'five_star' THEN f.rating END) AS five_star_avg,
         SUM(CASE WHEN f.rating_scale = 'five_star' THEN 1 ELSE 0 END) AS five_star_total,
         SUM(CASE WHEN f.body IS NOT NULL AND f.body != '' THEN 1 ELSE 0 END) AS with_comment_count,
         MAX(f.created_at) AS last_seen_at
       FROM feedback f
       LEFT JOIN feedback_sources s ON s.id = f.source_id
       WHERE f.project_id = ? AND f.workspace_id = ?
       GROUP BY f.source_id, f.app_version
       ORDER BY last_seen_at DESC`
		)
		.bind(projectId, ctx.workspaceId)
		.all<FeedbackSummaryRow>();

	const bySource = new Map<string, FeedbackSourceSummary>();
	for (const r of results ?? []) {
		let src = bySource.get(r.source_id);
		if (!src) {
			src = {
				sourceId: r.source_id,
				sourceName: r.source_name,
				totalCount: 0,
				newCount: 0,
				versions: [],
			};
			bySource.set(r.source_id, src);
		}
		src.totalCount += r.total;
		src.newCount += r.new_count;
		src.versions.push({
			appVersion: r.app_version,
			totalCount: r.total,
			withCommentCount: r.with_comment_count,
			thumbsUpPct: r.thumbs_total > 0 ? Math.round((r.thumbs_up / r.thumbs_total) * 100) : null,
			avgFiveStar: r.five_star_total > 0 ? r.five_star_avg : null,
			lastSeenAt: r.last_seen_at,
		});
	}
	return Array.from(bySource.values());
}
