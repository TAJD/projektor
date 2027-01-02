import { BooleanQueryParam } from "../schemas/common";
import { visibleProjectSqlFragment } from "./access";
import { SESSION_TTL_SECONDS } from "./agent-identity";
import { dorColumns } from "./definition-of-ready";
import { resolveVisibleProjectIdParam } from "./projects";
import type { ServiceCtx } from "./types";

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
