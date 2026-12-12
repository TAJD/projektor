// The change log the school burndown replays: one row per change of what the burndown
// counts (whether a Task exists, its type, status category, sprint, parent PBI, estimate
// hours, story points) on issues of the SCRUM project.
//
// Why not Projektor's `activity`: it records only the new value of what a request sent, no
// values at creation, and nothing for values cleared directly. A sprint move or a Task added
// mid-sprint can't be told apart from "always there" that way. SQLite triggers see every
// write (UI, MCP, /bot/scrum, imports) with its time, so the log is complete from when the
// triggers exist; issues older than that get one backfilled set of rows (source 'seed').
// The board's own history (ideaboost-whiteboard events) is loaded into the same table with
// source 'board' by the `events` op; `key` keeps each of those once.
//
// Fork-only: the triggers sit on upstream tables but only write to school_events, and are
// (re)created lazily, so an upstream migration that rebuilds `issues` just has them
// recreated on the next request.

const NOW = "CAST(strftime('%s','now') AS INTEGER)";
const IN_SCRUM = (issue: string) =>
	`EXISTS (SELECT 1 FROM projects p WHERE p.id = ${issue}.project_id AND p.key = 'SCRUM')`;
const CATEGORY = (row: string) =>
	`COALESCE((SELECT category FROM task_statuses WHERE id = ${row}.status_id), ${row}.status_category)`;
const ISSUE_IN_SCRUM = (issueId: string) =>
	`EXISTS (SELECT 1 FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id = ${issueId} AND p.key = 'SCRUM')`;
const CF_FIELD = (fieldId: string) =>
	`(SELECT CASE key WHEN 'estimate_hours' THEN 'estimate' WHEN 'story_points' THEN 'points' END FROM custom_field_definitions WHERE id = ${fieldId})`;

const ev = (ws: string, issue: string, field: string, value: string) =>
	`INSERT INTO school_events (workspace_id, issue_id, at, field, value) VALUES (${ws}, ${issue}, ${NOW}, ${field}, ${value});`;

const DDL = [
	`CREATE TABLE IF NOT EXISTS school_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, issue_id TEXT NOT NULL, at INTEGER NOT NULL, field TEXT NOT NULL, value TEXT, source TEXT NOT NULL DEFAULT 'live', key TEXT)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS school_events_key ON school_events (workspace_id, key)`,
	`CREATE INDEX IF NOT EXISTS school_events_ws_at ON school_events (workspace_id, at)`,
	`CREATE TRIGGER IF NOT EXISTS school_ev_issue_insert AFTER INSERT ON issues WHEN ${IN_SCRUM("NEW")} BEGIN
		${ev("NEW.workspace_id", "NEW.id", "'exists'", "'1'")}
		${ev("NEW.workspace_id", "NEW.id", "'kind'", "(SELECT key FROM task_types WHERE id = NEW.type_id)")}
		${ev("NEW.workspace_id", "NEW.id", "'status'", CATEGORY("NEW"))}
		${ev("NEW.workspace_id", "NEW.id", "'sprint'", "NEW.sprint_id")}
		${ev("NEW.workspace_id", "NEW.id", "'parent'", "NEW.parent_id")}
	END`,
	`CREATE TRIGGER IF NOT EXISTS school_ev_issue_status AFTER UPDATE OF status_id, status_category ON issues
	 WHEN ${IN_SCRUM("NEW")} AND ${CATEGORY("NEW")} IS NOT ${CATEGORY("OLD")} BEGIN
		${ev("NEW.workspace_id", "NEW.id", "'status'", CATEGORY("NEW"))}
	END`,
	`CREATE TRIGGER IF NOT EXISTS school_ev_issue_sprint AFTER UPDATE OF sprint_id ON issues
	 WHEN ${IN_SCRUM("NEW")} AND NEW.sprint_id IS NOT OLD.sprint_id BEGIN
		${ev("NEW.workspace_id", "NEW.id", "'sprint'", "NEW.sprint_id")}
	END`,
	`CREATE TRIGGER IF NOT EXISTS school_ev_issue_parent AFTER UPDATE OF parent_id ON issues
	 WHEN ${IN_SCRUM("NEW")} AND NEW.parent_id IS NOT OLD.parent_id BEGIN
		${ev("NEW.workspace_id", "NEW.id", "'parent'", "NEW.parent_id")}
	END`,
	`CREATE TRIGGER IF NOT EXISTS school_ev_issue_type AFTER UPDATE OF type_id ON issues
	 WHEN ${IN_SCRUM("NEW")} AND NEW.type_id IS NOT OLD.type_id BEGIN
		${ev("NEW.workspace_id", "NEW.id", "'kind'", "(SELECT key FROM task_types WHERE id = NEW.type_id)")}
	END`,
	`CREATE TRIGGER IF NOT EXISTS school_ev_issue_delete AFTER DELETE ON issues WHEN ${IN_SCRUM("OLD")} BEGIN
		${ev("OLD.workspace_id", "OLD.id", "'exists'", "'0'")}
	END`,
	`CREATE TRIGGER IF NOT EXISTS school_ev_cf_insert AFTER INSERT ON custom_field_values
	 WHEN ${CF_FIELD("NEW.field_id")} IS NOT NULL AND ${ISSUE_IN_SCRUM("NEW.issue_id")} BEGIN
		${ev("(SELECT workspace_id FROM issues WHERE id = NEW.issue_id)", "NEW.issue_id", CF_FIELD("NEW.field_id"), "NEW.value")}
	END`,
	`CREATE TRIGGER IF NOT EXISTS school_ev_cf_update AFTER UPDATE OF value ON custom_field_values
	 WHEN NEW.value IS NOT OLD.value AND ${CF_FIELD("NEW.field_id")} IS NOT NULL AND ${ISSUE_IN_SCRUM("NEW.issue_id")} BEGIN
		${ev("(SELECT workspace_id FROM issues WHERE id = NEW.issue_id)", "NEW.issue_id", CF_FIELD("NEW.field_id"), "NEW.value")}
	END`,
	`CREATE TRIGGER IF NOT EXISTS school_ev_cf_delete AFTER DELETE ON custom_field_values
	 WHEN ${CF_FIELD("OLD.field_id")} IS NOT NULL AND ${ISSUE_IN_SCRUM("OLD.issue_id")} BEGIN
		${ev("(SELECT workspace_id FROM issues WHERE id = OLD.issue_id)", "OLD.issue_id", CF_FIELD("OLD.field_id"), "NULL")}
	END`,
];

/**
 * Issues of a SCRUM project with no row yet (made before the triggers): one set of rows as
 * of their creation, with the current values. A closed one is open until it was closed
 * (done_at / completed_at) when that time is known and later than its creation.
 * One INSERT per field (D1 limits compound SELECTs); 'exists' goes last because it is what
 * marks an issue as seeded.
 */
const TODO = `
WITH todo AS (
	SELECT i.*, ${CATEGORY("i")} AS cat, COALESCE(i.done_at, i.completed_at) AS closed_at
	FROM issues i JOIN projects p ON p.id = i.project_id
	WHERE p.key = 'SCRUM' AND NOT EXISTS (SELECT 1 FROM school_events e WHERE e.issue_id = i.id AND e.field = 'exists')
)`;
const SEED_INSERT = "INSERT INTO school_events (workspace_id, issue_id, at, field, value, source)";
const SEED = [
	`${TODO} ${SEED_INSERT} SELECT workspace_id, id, created_at, 'kind', (SELECT key FROM task_types WHERE id = todo.type_id), 'seed' FROM todo`,
	`${TODO} ${SEED_INSERT} SELECT workspace_id, id, created_at, 'sprint', sprint_id, 'seed' FROM todo`,
	`${TODO} ${SEED_INSERT} SELECT workspace_id, id, created_at, 'parent', parent_id, 'seed' FROM todo`,
	`${TODO} ${SEED_INSERT} SELECT workspace_id, id, created_at, 'status',
		CASE WHEN cat IN ('done', 'cancelled') AND closed_at > created_at THEN 'todo' ELSE cat END, 'seed' FROM todo`,
	`${TODO} ${SEED_INSERT} SELECT workspace_id, id, closed_at, 'status', cat, 'seed' FROM todo
		WHERE cat IN ('done', 'cancelled') AND closed_at > created_at`,
	`${TODO} ${SEED_INSERT} SELECT t.workspace_id, v.issue_id, t.created_at,
		CASE d.key WHEN 'estimate_hours' THEN 'estimate' ELSE 'points' END, v.value, 'seed'
		FROM custom_field_values v JOIN custom_field_definitions d ON d.id = v.field_id JOIN todo t ON t.id = v.issue_id
		WHERE d.key IN ('estimate_hours', 'story_points')`,
	`${TODO} ${SEED_INSERT} SELECT workspace_id, id, created_at, 'exists', '1', 'seed' FROM todo`,
];

export async function ensureEventLog(db: D1Database) {
	await db.batch(DDL.map((q) => db.prepare(q)));
	await db.batch(SEED.map((q) => db.prepare(q)));
}

export interface SchoolEvent {
	issue_id: string;
	at: number;
	/**
	 * Laminar's own (triggers, seed): exists, kind, status (category), sprint, parent,
	 * estimate, points. From the board (events op): bstatus (category of the board's
	 * Status), bstate (open/closed), breason (completed/not_planned).
	 */
	field:
		| "exists"
		| "kind"
		| "status"
		| "sprint"
		| "parent"
		| "estimate"
		| "points"
		| "bstatus"
		| "bstate"
		| "breason";
	value: string | null;
}

export async function readEvents(db: D1Database, workspaceId: string, until: number) {
	const rows = await db
		.prepare(
			"SELECT issue_id, at, field, value FROM school_events WHERE workspace_id = ? AND at <= ? ORDER BY at, seq"
		)
		.bind(workspaceId, until)
		.all<SchoolEvent>();
	return rows.results;
}
