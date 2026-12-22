import { visibleProjectSqlFragment } from "./access";
import type { FeedbackView } from "./feedback";
import type { ServiceCtx } from "./types";

export const ISSUE_FEEDBACK_LIMIT = 20;
export const ISSUE_FEEDBACK_BODY_CHARS = 1000;

export type IssueFeedbackItem = Pick<
	FeedbackView,
	"id" | "rating" | "ratingScale" | "body" | "appVersion" | "sourceName" | "status" | "createdAt"
> & { projectId: string; submitterLabel?: string | null; bodyTruncated?: true };

export interface IssueFeedback {
	total: number;
	items: IssueFeedbackItem[];
}

interface Row {
	id: string;
	project_id: string;
	rating: number | null;
	rating_scale: string | null;
	body: string | null;
	body_truncated: number;
	submitter_label: string | null;
	app_version: string | null;
	source_name: string | null;
	status: string;
	created_at: number;
	total: number;
}

// The feedback's own project is checked, not the issue's: an issue can be moved to a
// project the caller sees while its feedback stays in one they don't.
export function buildIssueFeedbackStatement(ctx: ServiceCtx, issueId: string) {
	const visible = visibleProjectSqlFragment(ctx, "f.project_id");
	return ctx.db
		.prepare(
			// Pinned like getIssue's issues_parent_idx (PROJ-1099): stats gathered while no
			// feedback is linked make SQLite scan the table instead.
			`SELECT f.id, f.project_id, f.rating, f.rating_scale, substr(f.body, 1, ${ISSUE_FEEDBACK_BODY_CHARS}) AS body,
			length(f.body) > ${ISSUE_FEEDBACK_BODY_CHARS} AS body_truncated,
			f.submitter_label, f.app_version, s.name AS source_name, f.status, f.created_at,
			COUNT(*) OVER () AS total
			FROM feedback f INDEXED BY idx_feedback_linked_issue
			LEFT JOIN feedback_sources s ON s.id = f.source_id
			WHERE f.linked_issue_id = ? AND f.workspace_id = ? ${visible ? `AND ${visible.sql}` : ""}
			ORDER BY f.created_at DESC, f.rowid DESC
			LIMIT ${ISSUE_FEEDBACK_LIMIT}`
		)
		.bind(issueId, ctx.workspaceId, ...(visible?.params ?? []));
}

export function mapIssueFeedback(ctx: ServiceCtx, rows: unknown[]): IssueFeedback | undefined {
	const list = rows as Row[];
	if (list.length === 0) return undefined;
	// The label is often an email address, so anonymous PUBLIC_READ_ONLY viewers don't get it.
	const anonymous = ctx.auth?.method === "public";
	return {
		total: list[0].total,
		items: list.map((r) => ({
			id: r.id,
			projectId: r.project_id,
			rating: r.rating,
			ratingScale: r.rating_scale,
			body: r.body,
			...(anonymous ? {} : { submitterLabel: r.submitter_label }),
			appVersion: r.app_version,
			sourceName: r.source_name,
			status: r.status,
			createdAt: r.created_at,
			...(r.body_truncated ? { bodyTruncated: true as const } : {}),
		})),
	};
}
