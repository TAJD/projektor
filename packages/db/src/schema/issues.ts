import { desc, sql } from "drizzle-orm";
import {
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { users, workspaces } from "./core";

export const projects = sqliteTable(
	"projects",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		key: text("key").notNull(),
		description: text("description"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		// Per-project agent WIP cap (PROJ-253). NULL = use the workspace default.
		agentWipLimit: integer("agent_wip_limit"),
		// Optional display colour (hex or named), picked in the project edit UI.
		// NULL = no colour, the key badge renders as before.
		color: text("color"),
		// PROJ-962: close an epic automatically when its last child is done/cancelled
		// (false = update_issue only returns a parentReadyToClose hint).
		epicAutoClose: integer("epic_auto_close", { mode: "boolean" }).notNull().default(false),
		// PROJ-1187: the last sprint number handed out in this project. Only ever goes up,
		// so a deleted sprint's number (and its shared links) is never reused.
		sprintSeq: integer("sprint_seq").notNull().default(0),
		// Human-readable URL slug, e.g. "start-line" (PROJ-376). Nullable for
		// pre-migration rows that failed backfill; unique per workspace, enforced
		// by a partial index (see migrations/0035_project_slug.sql) so NULLs don't
		// collide.
		slug: text("slug"),
		archivedAt: integer("archived_at"),
	},
	(t) => ({
		wsIdx: index("projects_workspace_idx").on(t.workspaceId),
		slugIdx: index("projects_workspace_slug_idx").on(t.workspaceId, t.slug),
	})
);

// PROJ-1197: when each user last opened each project, for orderBy "recent".
export const projectViews = sqliteTable(
	"project_views",
	{
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, { onDelete: "cascade" }),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		viewedAt: integer("viewed_at").notNull(),
	},
	(t) => ({
		pk: primaryKey({ columns: [t.userId, t.projectId] }),
		userWsViewedIdx: index("project_views_user_ws_viewed_idx").on(
			t.userId,
			t.workspaceId,
			desc(t.viewedAt)
		),
	})
);

export const taskTypes = sqliteTable(
	"task_types",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		key: text("key").notNull(),
		name: text("name").notNull(),
		color: text("color"),
		icon: text("icon"),
		position: integer("position").notNull().default(0),
		isDefault: integer("is_default").notNull().default(0),
	},
	(t) => ({
		wsKeyIdx: uniqueIndex("task_types_workspace_key_idx").on(t.workspaceId, t.key),
		wsIdx: index("task_types_workspace_idx").on(t.workspaceId),
	})
);

export const taskStatuses = sqliteTable(
	"task_statuses",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		key: text("key").notNull(),
		name: text("name").notNull(),
		category: text("category", { enum: ["todo", "in_progress", "done", "cancelled"] }).notNull(),
		color: text("color"),
		position: integer("position").notNull().default(0),
		isDefault: integer("is_default").notNull().default(0),
		// PROJ-749: explicit review-step flag (review gate + review flow metrics).
		isReviewStep: integer("is_review_step").notNull().default(0),
		isBacklog: integer("is_backlog").notNull().default(0),
	},
	(t) => ({
		wsKeyIdx: uniqueIndex("task_statuses_workspace_key_idx").on(t.workspaceId, t.key),
		wsIdx: index("task_statuses_workspace_idx").on(t.workspaceId),
	})
);

export const issues = sqliteTable(
	"issues",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id, { onDelete: "cascade" }),
		number: integer("number").notNull(),
		title: text("title").notNull(),
		body: text("body").notNull().default(""),
		status: text("status", {
			enum: ["backlog", "todo", "in_progress", "in_review", "done", "cancelled"],
		})
			.notNull()
			.default("backlog"),
		priority: text("priority", { enum: ["urgent", "high", "medium", "low", "none"] })
			.notNull()
			.default("none"),
		assigneeId: text("assignee_id").references(() => users.id, { onDelete: "set null" }),
		// Multiple assignees (Dec 2026): issueAssignees below is the source of truth
		// for the set; assignee_id is the FIRST assignee, kept in sync by the service
		// on every write so single-assignee reads keep working. Never write one
		// without the other.
		labels: text("labels", { mode: "json" })
			.$type<string[]>()
			.notNull()
			.$defaultFn(() => []),
		parentId: text("parent_id"),
		typeId: text("type_id").references(() => taskTypes.id, { onDelete: "set null" }),
		statusId: text("status_id").references(() => taskStatuses.id, { onDelete: "set null" }),
		statusCategory: text("status_category").notNull().default(""),
		sprintId: text("sprint_id"),
		createdById: text("created_by_id")
			.notNull()
			.references(() => users.id),
		// PROJ-396: the authenticated principal type at write time ("human" = Cloudflare
		// Access JWT, "agent" = Bearer API token — see middleware/auth.ts), same convention
		// as issueComments.authorKind (PROJ-328). NULL for issues created before this column
		// existed — no reliable signal to backfill, so they're excluded rather than guessed.
		authorKind: text("author_kind", { enum: ["human", "agent"] }),
		// Immutable snapshot of the acting agent session's name at write time, when the call
		// named one explicitly.
		agentName: text("agent_name"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		// Stamped when the issue enters a done-category status, cleared when it
		// leaves (PROJ-212). Indexed for completed-date range filtering.
		completedAt: integer("completed_at"),
		// Flow metrics (PROJ-252): stamped once, the first time the issue enters the
		// corresponding state; never cleared (reopening is rework, not un-history).
		readyAt: integer("ready_at"),
		claimedAt: integer("claimed_at"),
		doneAt: integer("done_at"),
		// Review gating (PROJ-254): stamped when a completion report is submitted.
		completionReportAt: integer("completion_report_at"),
		// Collaboration-shape metrics (PROJ-328): write-once, same rules as ready_at/
		// claimed_at/done_at above. reviewBounceCount counts status bounces OUT of
		// review back to in-progress (never cleared, never re-derived from history).
		inReviewAt: integer("in_review_at"),
		reviewBounceCount: integer("review_bounce_count").notNull().default(0),
		// PROJ-375: agents can close issues to done directly (no gate blocks it); this
		// flags agent-initiated closures whose completion-report verification wasn't
		// externally checkable (no CI run/PR/commit link) for after-the-fact human review.
		needsAudit: integer("needs_audit", { mode: "boolean" }).notNull().default(false),
		// PROJ-859: stored definition-of-ready result (1/0, JSON array of missing
		// criteria). NULL until first computed — see migration 0058.
		dorReady: integer("dor_ready"),
		dorMissing: text("dor_missing"),
		// PROJ-1188: "<bucket>|<fractional-indexing key>", BINARY order; see @projektor/types rank.ts.
		rank: text("rank").notNull().default(""),
	},
	(t) => ({
		projectIdx: index("issues_project_idx").on(t.projectId),
		statusIdx: index("issues_status_idx").on(t.status),
		statusIdIdx: index("issues_status_id_idx").on(t.statusId),
		parentIdx: index("issues_parent_idx").on(t.parentId),
		assigneeIdx: index("issues_assignee_idx").on(t.assigneeId),
		wsStatusIdx: index("issues_workspace_status_idx").on(t.workspaceId, t.status),
		wsProjectStatusIdx: index("idx_issues_ws_project_status").on(
			t.workspaceId,
			t.projectId,
			t.status
		),
		wsCategoryCreatedIdx: index("issues_workspace_category_created_idx").on(
			t.workspaceId,
			t.statusCategory,
			t.createdAt
		),
		wsCompletedIdx: index("idx_issues_workspace_completed").on(t.workspaceId, t.completedAt),
		wsReadyIdx: index("idx_issues_workspace_ready_at").on(t.workspaceId, t.readyAt),
		wsClaimedIdx: index("idx_issues_workspace_claimed_at").on(t.workspaceId, t.claimedAt),
		wsDoneIdx: index("idx_issues_workspace_done_at").on(t.workspaceId, t.doneAt),
		wsInReviewIdx: index("idx_issues_workspace_in_review_at").on(t.workspaceId, t.inReviewAt),
		wsNeedsAuditIdx: index("idx_issues_workspace_needs_audit").on(t.workspaceId, t.needsAudit),
		// Uniqueness of real (non-'') keys is the partial idx_issues_workspace_rank_unique in
		// migration 0090; like the other partial indexes it is not mirrored here.
		wsRankIdx: index("idx_issues_workspace_rank").on(t.workspaceId, t.rank, t.id),
		wsProjectRankIdx: index("idx_issues_ws_project_rank").on(
			t.workspaceId,
			t.projectId,
			t.rank,
			t.id
		),
	})
);

// Multiple assignees per issue (Dec 2026) — the source of truth for the set.
// issues.assignee_id mirrors the first row (position 0), kept in sync by the
// service on every write. `position` is the display order the caller chose.
export const issueAssignees = sqliteTable(
	"issue_assignees",
	{
		issueId: text("issue_id")
			.notNull()
			.references(() => issues.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		position: integer("position").notNull().default(0),
		createdAt: integer("created_at").notNull(),
	},
	(t) => ({
		pk: primaryKey({ columns: [t.issueId, t.userId] }),
		userIdx: index("issue_assignees_user_idx").on(t.workspaceId, t.userId, t.issueId),
	})
);

export const projectTags = sqliteTable(
	"project_tags",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id").notNull(),
		projectId: text("project_id").notNull(),
		name: text("name").notNull(),
		nameFold: text("name_fold").notNull(),
		color: text("color").notNull(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => ({
		projectFoldUq: uniqueIndex("project_tags_project_fold_uq").on(t.projectId, t.nameFold),
		wsFoldIdx: index("project_tags_ws_fold_idx").on(t.workspaceId, t.nameFold),
	})
);

export const issueTags = sqliteTable(
	"issue_tags",
	{
		issueId: text("issue_id").notNull(),
		tagId: text("tag_id").notNull(),
		workspaceId: text("workspace_id").notNull(),
		projectId: text("project_id").notNull(),
	},
	(t) => ({
		pk: primaryKey({ columns: [t.issueId, t.tagId] }),
		wsTagIdx: index("issue_tags_ws_tag_idx").on(t.workspaceId, t.tagId, t.issueId),
		wsProjectIdx: index("issue_tags_ws_project_idx").on(t.workspaceId, t.projectId, t.tagId),
	})
);

export const issueComments = sqliteTable(
	"issue_comments",
	{
		id: text("id").primaryKey(),
		issueId: text("issue_id")
			.notNull()
			.references(() => issues.id, { onDelete: "cascade" }),
		authorId: text("author_id")
			.notNull()
			.references(() => users.id),
		body: text("body").notNull(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		// Collaboration-shape metrics (PROJ-328): the authenticated principal type at
		// write time ("human" = Cloudflare Access JWT, "agent" = Bearer API token — see
		// middleware/auth.ts). NULL for comments written before this column existed.
		authorKind: text("author_kind", { enum: ["human", "agent"] }),
		// The agent session that wrote the comment, when the write carried one that exists
		// in this workspace. No FK (migration 0082): it outlives the session's liveness.
		agentSessionId: text("agent_session_id"),
		// Immutable snapshot of the verified agent session name resolved at write time. NULL
		// for human comments, legacy rows, or agents that did not name a session.
		agentName: text("agent_name"),
	},
	(t) => ({
		issueIdx: index("issue_comments_issue_idx").on(t.issueId),
	})
);

export const issueLinks = sqliteTable(
	"issue_links",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		sourceIssueId: text("source_issue_id")
			.notNull()
			.references(() => issues.id, { onDelete: "cascade" }),
		targetIssueId: text("target_issue_id")
			.notNull()
			.references(() => issues.id, { onDelete: "cascade" }),
		type: text("type", { enum: ["blocks", "relates_to", "duplicates", "follows_from"] }).notNull(),
		createdById: text("created_by_id")
			.notNull()
			.references(() => users.id),
		createdAt: integer("created_at").notNull(),
	},
	(t) => ({
		sourceIdx: index("issue_links_source_idx").on(t.sourceIssueId),
		targetIdx: index("issue_links_target_idx").on(t.targetIssueId),
	})
);

export const activity = sqliteTable(
	"activity",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		entityType: text("entity_type", {
			enum: ["issue", "wiki_page", "project", "group", "workspace", "member", "credential"],
		}).notNull(),
		entityId: text("entity_id").notNull(),
		actorId: text("actor_id").references(() => users.id, { onDelete: "set null" }),
		authorKind: text("author_kind", { enum: ["human", "agent"] }),
		// Immutable snapshot of the acting agent session's name at write time.
		agentName: text("agent_name"),
		action: text("action").notNull(),
		diff: text("diff", { mode: "json" }).$type<Record<string, unknown>>(),
		createdAt: integer("created_at").notNull(),
	},
	(t) => ({
		wsIdx: index("activity_workspace_idx").on(t.workspaceId),
		entityIdx: index("activity_entity_idx").on(t.entityType, t.entityId),
		// PROJ-493 (R11): list_wiki_changes filters entity_type='wiki_page' AND
		// created_at >= since within a workspace — an indexed range scan instead of a
		// full scan of the workspace's activity rows.
		wsEntityCreatedIdx: index("activity_workspace_entity_created_idx").on(
			t.workspaceId,
			t.entityType,
			t.createdAt
		),
		// PROJ-1203: only the audit log's rows, so reading it never walks issue or wiki history.
		auditIdx: index("activity_audit_idx")
			.on(t.workspaceId, t.createdAt, t.id)
			.where(
				sql`entity_type IN ('member', 'credential', 'group', 'workspace') OR (entity_type = 'project' AND (json_extract(diff, '$.grant') IS NOT NULL OR json_extract(diff, '$.revokedGrant') IS NOT NULL))`
			),
	})
);

// PROJ-334: gate rejections — an event log of in_review -> in_progress bounces
// specifically (narrower than the aggregate issues.review_bounce_count, which also
// counts review -> cancelled). A timestamped event, unlike the aggregate counter, so
// the factory-health tile can count rejections within an arbitrary date window.
export const issueGateRejections = sqliteTable(
	"issue_gate_rejections",
	{
		id: text("id").primaryKey(),
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		issueId: text("issue_id")
			.notNull()
			.references(() => issues.id, { onDelete: "cascade" }),
		occurredAt: integer("occurred_at").notNull(),
	},
	(t) => ({
		wsOccurredIdx: index("idx_issue_gate_rejections_workspace_occurred").on(
			t.workspaceId,
			t.occurredAt
		),
	})
);
