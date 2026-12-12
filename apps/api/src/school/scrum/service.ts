// The school scrum record on top of Projektor's own data (ADR 032 of ideaboost-whiteboard,
// moved here). PBIs and Tasks are ordinary issues (types story / task) in one project, sprints
// are ordinary sprints, points and estimates are the story_points / estimate_hours custom
// fields, so the Projektor UI shows and edits the same data.
// The bot's ref is the `ideaboost_ref` field and the GitHub logins are the `github_assignees`
// field, the same keys scripts/scrum-import-laminar.mjs (ideaboost-whiteboard) used to bring the
// board's record in, so writing an imported ref updates that issue instead of adding a second
// one. A sprint is its school_sprints row, or else the project's sprint named "Sprint <n>".
// What Projektor has no place for (genre, order, the status before closing, a task's own
// sprint, the first weights of a sprint, request replay, login → user) lives in school_* tables.
//
// All-or-nothing: every op is checked against a simulated copy of the record before anything is
// written, so a bad op (unknown parent, stale revision, bad shape) leaves nothing behind. The
// writes then go through Projektor's services one by one. If one of those fails (an
// infrastructure error, not a rule), the request is stored as `result_unknown`: the caller
// re-reads instead of resending blindly, the same rule as the board's /bot/scrum.

import { ConflictError, NotFoundError, ServiceError, ValidationError } from "../../services/errors";
import { createIssue, updateIssue } from "../../services/issues";
import { createProject } from "../../services/projects";
import { createSprint, updateSprint } from "../../services/sprints";
import type { ServiceCtx } from "../../services/types";
import { seedSchoolDefaults } from "../seed";
import {
	type ScrumOp,
	ScrumOpSchema,
	ScrumReadSchema,
	ScrumWriteSchema,
	type StatusLabel,
} from "./schema";

export const SCHOOL_PROJECT = { key: "SCRUM", name: "学校のスクラム" } as const;

/** Projektor status key for each school status word. */
const LABEL_TO_KEY: Record<StatusLabel, string> = {
	未整理: "backlog",
	壁打ち中: "discussing",
	着手可能: "todo",
	作業中: "in_progress",
	レビュー中: "in_review",
	完了: "done",
	見送り: "dropped",
};
const KEY_TO_LABEL: Record<string, StatusLabel> = {
	backlog: "未整理",
	discussing: "壁打ち中",
	todo: "着手可能",
	in_progress: "作業中",
	in_review: "レビュー中",
	done: "完了",
	dropped: "見送り",
	cancelled: "見送り",
};

const TABLES = [
	`CREATE TABLE IF NOT EXISTS school_sprints (workspace_id TEXT NOT NULL, number INTEGER NOT NULL, sprint_id TEXT NOT NULL, start TEXT, review TEXT, PRIMARY KEY (workspace_id, number))`,
	`CREATE TABLE IF NOT EXISTS school_items (issue_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT, status_label TEXT, prev_label TEXT, assignees TEXT NOT NULL DEFAULT '[]', genre TEXT, rank REAL, own_sprint INTEGER NOT NULL DEFAULT 0)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS school_items_ref ON school_items (workspace_id, ref)`,
	`CREATE TABLE IF NOT EXISTS school_requests (workspace_id TEXT NOT NULL, id TEXT NOT NULL, hash TEXT NOT NULL, state TEXT NOT NULL, result TEXT, at INTEGER NOT NULL, PRIMARY KEY (workspace_id, id))`,
	// GitHub login → Laminar user, filled in D1 only (never in code or git). Empty is fine: the
	// logins still live in github_assignees, and Projektor's assignees are left alone.
	`CREATE TABLE IF NOT EXISTS school_people (workspace_id TEXT NOT NULL, login TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (workspace_id, login))`,
	`CREATE TABLE IF NOT EXISTS school_locks (workspace_id TEXT PRIMARY KEY, until INTEGER NOT NULL)`,
	`CREATE TABLE IF NOT EXISTS school_baselines (workspace_id TEXT NOT NULL, sprint INTEGER NOT NULL, at INTEGER NOT NULL, actor TEXT NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY (workspace_id, sprint))`,
];
const ready = new WeakSet<D1Database>();
export async function ensureSchoolTables(db: D1Database) {
	if (ready.has(db)) return;
	await db.batch(TABLES.map((q) => db.prepare(q)));
	ready.add(db);
}

/**
 * A rule the request broke, as one of Projektor's own errors so REST and MCP answer it the
 * same way: `error` is the board's code (pbi_not_found, conflict, request_id_reused,
 * result_unknown, ...) and `index` points at the op.
 */
function ScrumError(code: string, status: 400 | 404 | 409 | 500, index?: number, detail?: unknown) {
	const details: Record<string, unknown> = { code, ...(index !== undefined ? { index } : {}) };
	if (detail !== undefined) details.detail = detail;
	if (status === 404) return new NotFoundError(code, details);
	if (status === 400) {
		const why = detail ? JSON.stringify(detail) : code;
		return new ValidationError({
			formErrors: [code],
			fieldErrors: index === undefined ? {} : { [`ops.${index}`]: [why] },
		});
	}
	return new ConflictError(code, details);
}

// ─── Reading ──────────────────────────────────────────────────────────────────

interface Row {
	id: string;
	number: number;
	title: string;
	body: string;
	status: string;
	status_category: string;
	sprint_id: string | null;
	parent_id: string | null;
	updated_at: number;
	type_key: string | null;
	ref: string | null;
	prev_label: string | null;
	assignees: string | null;
	genre: string | null;
	rank: number | null;
	own_sprint: number | null;
	points: string | null;
	estimate: string | null;
	size: string | null;
}

export interface ScrumItem {
	id: number;
	ref: string | null;
	kind: "pbi" | "task";
	sprint: number | null;
	title: string;
	body?: string;
	status: StatusLabel;
	state: "open" | "closed";
	reason: "completed" | "not_planned" | null;
	assignees: string[];
	revision: number;
	points?: number | null;
	estimate?: number | null;
	genre?: string | null;
	size?: string | null;
	pbi?: string | number | null;
	rank?: number | null;
}
export interface ScrumSprint {
	number: number;
	title: string;
	start: string | null;
	review: string | null;
	goal: string;
}
export interface ScrumSnapshot {
	sprints: ScrumSprint[];
	pbis: ScrumItem[];
	tasks: ScrumItem[];
	summary: ReturnType<typeof sprintSummary>[];
}

function labelOf(r: Pick<Row, "status">): StatusLabel {
	return KEY_TO_LABEL[r.status] ?? "未整理";
}
const num = (v: string | null) => (v === null || v === "" ? null : Number(v));
const logins = (v: string | null) =>
	v
		? v
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean)
		: [];

async function project(ctx: ServiceCtx, create: boolean): Promise<string | null> {
	const row = await ctx.db
		.prepare("SELECT id FROM projects WHERE workspace_id = ? AND key = ?")
		.bind(ctx.workspaceId, SCHOOL_PROJECT.key)
		.first<{ id: string }>();
	if (row || !create) return row?.id ?? null;
	return (await createProject(ctx, { ...SCHOOL_PROJECT })).id;
}

/** The custom fields the record lives in. ref and logins are text fields on the project. */
const FIELD_KEYS = [
	"story_points",
	"estimate_hours",
	"size",
	"ideaboost_ref",
	"github_assignees",
] as const;
type FieldKey = (typeof FIELD_KEYS)[number];
const PROJECT_FIELDS = [
	{ key: "ideaboost_ref", label: "IdeaBoost ref" },
	{ key: "github_assignees", label: "担当（GitHub）" },
] as const;

/** One definition per key: the project's own if it has one, else the workspace's. */
async function fieldIds(
	ctx: ServiceCtx,
	projectId: string | null,
	create: boolean
): Promise<Partial<Record<FieldKey, string>>> {
	const defs = await ctx.db
		.prepare(
			`SELECT id, key, project_id FROM custom_field_definitions
			 WHERE workspace_id = ? AND (project_id IS NULL OR project_id = ?) AND key IN (${FIELD_KEYS.map(() => "?").join(",")})
			 ORDER BY project_id IS NULL, created_at`
		)
		.bind(ctx.workspaceId, projectId, ...FIELD_KEYS)
		.all<{ id: string; key: FieldKey; project_id: string | null }>();
	const ids: Partial<Record<FieldKey, string>> = {};
	for (const d of defs.results) ids[d.key] ??= d.id;
	if (create && projectId) {
		for (const f of PROJECT_FIELDS) {
			if (ids[f.key]) continue;
			const id = crypto.randomUUID();
			await ctx.db
				.prepare(
					"INSERT INTO custom_field_definitions (id, workspace_id, project_id, key, label, type, options, created_at) VALUES (?, ?, ?, ?, ?, 'text', NULL, ?)"
				)
				.bind(id, ctx.workspaceId, projectId, f.key, f.label, Math.floor(Date.now() / 1000))
				.run();
			ids[f.key] = id;
		}
	}
	return ids;
}

const SPRINT_NAME = /^Sprint\s*(\d{1,3})$/i;
const jstDay = (unix: number | null) =>
	unix == null ? null : new Date(unix * 1000 + 9 * 3600_000).toISOString().slice(0, 10);

interface SprintRow {
	number: number;
	sprint_id: string;
	start: string | null;
	review: string | null;
	name: string;
	goal: string | null;
	mapped: boolean;
}

async function load(
	ctx: ServiceCtx,
	projectId: string | null,
	ids: Partial<Record<FieldKey, string>>
) {
	const sprintRows = projectId
		? await ctx.db
				.prepare(
					`SELECT s.id, s.name, s.goal, s.start_date, s.end_date, ss.number, ss.start, ss.review
					 FROM sprints s LEFT JOIN school_sprints ss ON ss.sprint_id = s.id AND ss.workspace_id = s.workspace_id
					 WHERE s.workspace_id = ? AND s.project_id = ?`
				)
				.bind(ctx.workspaceId, projectId)
				.all<{
					id: string;
					name: string;
					goal: string | null;
					start_date: number | null;
					end_date: number | null;
					number: number | null;
					start: string | null;
					review: string | null;
				}>()
		: { results: [] };
	const byNumber = new Map<number, SprintRow>();
	for (const s of sprintRows.results) {
		const n = s.number ?? Number(SPRINT_NAME.exec(s.name)?.[1] ?? Number.NaN);
		if (!Number.isInteger(n)) continue;
		const row: SprintRow = {
			number: n,
			sprint_id: s.id,
			start: s.number != null ? s.start : jstDay(s.start_date),
			review: s.number != null ? s.review : jstDay(s.end_date),
			name: s.name,
			goal: s.goal,
			mapped: s.number != null,
		};
		// A mapped sprint wins over one that only has the name.
		if (!byNumber.has(n) || row.mapped) byNumber.set(n, row);
	}
	const sprints = [...byNumber.values()].sort((a, b) => a.number - b.number);

	const field = (key: FieldKey) =>
		ids[key]
			? `(SELECT v.value FROM custom_field_values v WHERE v.issue_id = i.id AND v.field_id = '${ids[key]}')`
			: "NULL";
	const rows = projectId
		? await ctx.db
				.prepare(
					`SELECT i.id, i.number, i.title, i.body, COALESCE(ts.key, i.status) AS status, COALESCE(ts.category, i.status_category) AS status_category, i.sprint_id, i.parent_id, i.updated_at,
					        tt.key AS type_key, COALESCE(${field("ideaboost_ref")}, si.ref) AS ref, si.prev_label, ${field("github_assignees")} AS assignees, si.genre, si.rank, si.own_sprint,
					        ${field("story_points")} AS points, ${field("estimate_hours")} AS estimate, ${field("size")} AS size
					 FROM issues i LEFT JOIN task_types tt ON tt.id = i.type_id LEFT JOIN task_statuses ts ON ts.id = i.status_id LEFT JOIN school_items si ON si.issue_id = i.id
					 WHERE i.project_id = ? AND i.workspace_id = ? ORDER BY i.number`
				)
				.bind(projectId, ctx.workspaceId)
				.all<Row>()
		: { results: [] as Row[] };
	return { sprints, rows: rows.results };
}

function snapshotOf(
	data: Awaited<ReturnType<typeof load>>,
	opts: { sprint?: number; body?: boolean }
): ScrumSnapshot {
	const numberOfSprint = new Map(data.sprints.map((s) => [s.sprint_id, s.number]));
	const byId = new Map(data.rows.map((r) => [r.id, r]));
	const item = (r: Row): ScrumItem => {
		const closed = r.status_category === "done" || r.status_category === "cancelled";
		return {
			id: r.number,
			ref: r.ref,
			kind: r.type_key === "task" ? "task" : "pbi",
			sprint: r.sprint_id ? (numberOfSprint.get(r.sprint_id) ?? null) : null,
			title: r.title,
			...(opts.body ? { body: r.body } : {}),
			status: labelOf(r),
			state: closed ? "closed" : "open",
			reason: !closed ? null : r.status_category === "cancelled" ? "not_planned" : "completed",
			assignees: logins(r.assignees),
			revision: r.updated_at,
		};
	};
	const pbis = data.rows
		.filter((r) => r.type_key !== "task")
		.map((r) => ({ ...item(r), points: num(r.points), genre: r.genre, size: r.size, rank: r.rank }))
		.sort(
			(a, b) =>
				(a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER) || a.id - b.id
		);
	const tasks = data.rows
		.filter((r) => r.type_key === "task")
		.map((r) => {
			const parent = r.parent_id ? byId.get(r.parent_id) : undefined;
			return {
				...item(r),
				estimate: num(r.estimate),
				pbi: parent ? (parent.ref ?? parent.number) : null,
			};
		});
	const snap: ScrumSnapshot = {
		sprints: data.sprints.map((s) => ({
			number: s.number,
			title: s.name,
			start: s.start,
			review: s.review,
			goal: s.goal ?? "",
		})),
		pbis,
		tasks,
		summary: [],
	};
	const sprintNumbers = opts.sprint ? [opts.sprint] : snap.sprints.map((s) => s.number);
	snap.summary = sprintNumbers.map((n) => sprintSummary(snap, n));
	if (opts.sprint) {
		snap.pbis = snap.pbis.filter((p) => p.sprint === opts.sprint);
		snap.tasks = snap.tasks.filter((t) => t.sprint === opts.sprint);
	}
	return snap;
}

/** The numbers a sprint review and the board count: dropped PBIs and Tasks are left out. */
export function sprintSummary(snap: Pick<ScrumSnapshot, "pbis" | "tasks">, sprint: number) {
	const pbis = snap.pbis.filter((p) => p.sprint === sprint && p.reason !== "not_planned");
	const tasks = snap.tasks.filter((t) => t.sprint === sprint && t.reason !== "not_planned");
	const sum = (xs: (number | null | undefined)[]) => xs.reduce<number>((a, x) => a + (x ?? 0), 0);
	return {
		sprint,
		pbis: pbis.length,
		points: sum(pbis.map((p) => p.points)),
		pointsUnset: pbis.filter((p) => p.points == null).length,
		tasks: tasks.length,
		hours: sum(tasks.map((t) => t.estimate)),
		hoursUnset: tasks.filter((t) => t.estimate == null).length,
		doneHours: sum(tasks.filter((t) => t.state === "closed").map((t) => t.estimate)),
		closedTasks: tasks.filter((t) => t.state === "closed").length,
	};
}

export async function readScrum(ctx: ServiceCtx, raw: unknown): Promise<ScrumSnapshot> {
	const parsed = ScrumReadSchema.safeParse(raw ?? {});
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	await ensureSchoolTables(ctx.db);
	const projectId = await project(ctx, false);
	return snapshotOf(await load(ctx, projectId, await fieldIds(ctx, projectId, false)), parsed.data);
}

// ─── Writing ──────────────────────────────────────────────────────────────────

interface SimItem {
	key: string;
	issueId: string | null; // null until created
	number: number | null;
	ref: string | null;
	kind: "pbi" | "task";
	sprint: number | null;
	ownSprint: boolean;
	parent: string | null; // key of the parent PBI
	label: StatusLabel;
	prevLabel: StatusLabel | null;
	revision: number;
	title: string;
	body: string;
	points: number | null;
	estimate: number | null;
	assignees: string[];
	genre: string | null;
	size: string | null;
	rank: number | null;
}

type Action =
	| {
			kind: "sprint";
			index: number;
			number: number;
			create: boolean;
			title: string;
			goal?: string;
			start: string | null;
			review: string | null;
	  }
	| { kind: "item"; index: number; key: string; create: boolean; fields: Set<string> }
	| { kind: "rank"; index: number; keys: string[] }
	| { kind: "baseline"; index: number; sprint: number };

const isoDate = (d: string | null, endOfDay = false) =>
	d === null
		? null
		: Math.floor(Date.parse(`${d}T${endOfDay ? "23:59:59" : "00:00:00"}+09:00`) / 1000);

function sprintStatus(start: string | null, review: string | null, today: string) {
	if (review && review < today) return "completed";
	if (start && start <= today) return "active";
	return "planned";
}

async function sha256(text: string) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface ScrumOpResult {
	op: string;
	ref?: string | null;
	id?: number | null;
	created: boolean;
	changed: string[];
}

export async function writeScrum(ctx: ServiceCtx, raw: unknown, now: () => number = Date.now) {
	const parsed = ScrumWriteSchema.safeParse(raw);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const ops: ScrumOp[] = [];
	for (const [index, op] of parsed.data.ops.entries()) {
		const one = ScrumOpSchema.safeParse(op);
		if (!one.success) throw ScrumError("invalid_op", 400, index, one.error.flatten());
		ops.push(one.data);
	}
	await ensureSchoolTables(ctx.db);
	const { requestId } = parsed.data;
	const hash = await sha256(JSON.stringify(parsed.data.ops));
	const seen = await ctx.db
		.prepare("SELECT hash, state, result FROM school_requests WHERE workspace_id = ? AND id = ?")
		.bind(ctx.workspaceId, requestId)
		.first<{ hash: string; state: string; result: string | null }>();
	if (seen) {
		if (seen.hash !== hash) throw ScrumError("request_id_reused", 409);
		if (seen.state !== "ok") throw ScrumError("result_unknown", 409);
		const results = JSON.parse(seen.result ?? "[]") as ScrumOpResult[];
		return {
			ok: true as const,
			alreadyProcessed: true,
			results,
			snapshot: parsed.data.read ? await readScrum(ctx, parsed.data.read) : undefined,
		};
	}

	// One write at a time per workspace, so the check and the writes see the same record
	// (the board did this with its Durable Object queue). A crashed holder frees it in 30 s.
	const lock = await ctx.db
		.prepare(
			`INSERT INTO school_locks (workspace_id, until) VALUES (?, ?)
			 ON CONFLICT(workspace_id) DO UPDATE SET until = excluded.until WHERE school_locks.until < ?`
		)
		.bind(ctx.workspaceId, now() + 30_000, now())
		.run();
	if (!lock.meta.changes) throw ScrumError("busy", 409);
	try {
		return await writeLocked(ctx, parsed.data, ops, requestId, hash, now);
	} finally {
		await ctx.db
			.prepare("DELETE FROM school_locks WHERE workspace_id = ?")
			.bind(ctx.workspaceId)
			.run();
	}
}

async function writeLocked(
	ctx: ServiceCtx,
	input: { read?: unknown },
	ops: ScrumOp[],
	requestId: string,
	hash: string,
	now: () => number
) {
	await seedSchoolDefaults(ctx.db, ctx.workspaceId);
	const projectId = (await project(ctx, true)) as string;
	const ids = await fieldIds(ctx, projectId, true);
	const data = await load(ctx, projectId, ids);
	const plan = simulate(ops, data, now);

	// Claim the request id before writing, so a crash mid-way leaves `result_unknown`.
	const claimed = await ctx.db
		.prepare(
			"INSERT OR IGNORE INTO school_requests (workspace_id, id, hash, state, at) VALUES (?, ?, ?, 'pending', ?)"
		)
		.bind(ctx.workspaceId, requestId, hash, now())
		.run();
	if (!claimed.meta.changes) throw ScrumError("result_unknown", 409);
	let index = 0;
	try {
		await execute(ctx, projectId, ids, plan, now, (i) => {
			index = i;
		});
	} catch (e) {
		await ctx.db
			.prepare("UPDATE school_requests SET state = 'unknown' WHERE workspace_id = ? AND id = ?")
			.bind(ctx.workspaceId, requestId)
			.run();
		throw ScrumError(
			"result_unknown",
			500,
			index,
			e instanceof ServiceError ? e.message : undefined
		);
	}
	const results: ScrumOpResult[] = plan.results.map((r) => ({
		...r,
		id: r.key ? (plan.items.get(r.key)?.number ?? null) : undefined,
		key: undefined,
	})) as ScrumOpResult[];
	await ctx.db
		.prepare(
			"UPDATE school_requests SET state = 'ok', result = ? WHERE workspace_id = ? AND id = ?"
		)
		.bind(JSON.stringify(results), ctx.workspaceId, requestId)
		.run();
	return {
		ok: true as const,
		results,
		snapshot: input.read ? await readScrum(ctx, input.read) : undefined,
	};
}

function simulate(ops: ScrumOp[], data: Awaited<ReturnType<typeof load>>, now: () => number) {
	const sprints = new Map(data.sprints.map((s) => [s.number, { ...s, exists: true }]));
	const items = new Map<string, SimItem>();
	const byRef = new Map<string, string>();
	const byNumber = new Map<number, string>();
	const byIssue = new Map<string, string>();
	const numberOfSprint = new Map(data.sprints.map((s) => [s.sprint_id, s.number]));
	for (const r of data.rows) {
		const key = `issue:${r.id}`;
		byIssue.set(r.id, key);
	}
	for (const r of data.rows) {
		const key = `issue:${r.id}`;
		items.set(key, {
			key,
			issueId: r.id,
			number: r.number,
			ref: r.ref,
			kind: r.type_key === "task" ? "task" : "pbi",
			sprint: r.sprint_id ? (numberOfSprint.get(r.sprint_id) ?? null) : null,
			ownSprint: r.own_sprint === 1,
			parent: r.parent_id ? (byIssue.get(r.parent_id) ?? null) : null,
			label: labelOf(r),
			prevLabel: (r.prev_label as StatusLabel | null) ?? null,
			revision: r.updated_at,
			title: r.title,
			body: r.body,
			points: num(r.points),
			estimate: num(r.estimate),
			assignees: logins(r.assignees),
			genre: r.genre,
			size: r.size,
			rank: r.rank,
		});
		if (r.ref) byRef.set(r.ref, key);
		byNumber.set(r.number, key);
	}
	const actions: Action[] = [];
	const results: (Omit<ScrumOpResult, "id"> & { key?: string })[] = [];
	let fresh = 0;

	const find = (index: number, op: { ref?: string; id?: number }) => {
		if (op.ref !== undefined) return byRef.get(op.ref);
		if (op.id !== undefined) return byNumber.get(op.id);
		throw ScrumError("ref_or_id_required", 400, index);
	};
	const checkRevision = (index: number, it: SimItem, revision?: number) => {
		if (revision !== undefined && it.issueId && revision !== it.revision)
			throw ScrumError("conflict", 409, index, { revision: it.revision });
	};
	const needSprint = (index: number, n: number | null | undefined) => {
		if (n != null && !sprints.has(n))
			throw ScrumError("sprint_not_found", 404, index, { sprint: n });
	};
	const set = <K extends keyof SimItem>(
		it: SimItem,
		changed: Set<string>,
		k: K,
		v: SimItem[K] | undefined,
		name = k as string
	) => {
		if (v === undefined) return;
		if (JSON.stringify(it[k]) !== JSON.stringify(v)) {
			it[k] = v;
			changed.add(name);
		}
	};
	const childrenFollow = (pbi: SimItem) => {
		for (const t of items.values())
			if (t.parent === pbi.key && !t.ownSprint && t.sprint !== pbi.sprint) {
				t.sprint = pbi.sprint;
				const a = actions.find((x) => x.kind === "item" && x.key === t.key) as
					| Extract<Action, { kind: "item" }>
					| undefined;
				if (a) a.fields.add("sprint");
				else
					actions.push({
						kind: "item",
						index: -1,
						key: t.key,
						create: false,
						fields: new Set(["sprint"]),
					});
			}
	};

	for (const [index, op] of ops.entries()) {
		switch (op.op) {
			case "sprint": {
				const cur = sprints.get(op.number);
				const next = {
					title: op.title ?? cur?.name ?? `Sprint ${op.number}`,
					goal: op.goal ?? cur?.goal ?? "",
					start: op.start !== undefined ? op.start : (cur?.start ?? null),
					review: op.review !== undefined ? op.review : (cur?.review ?? null),
				};
				if (next.start && next.review && next.review < next.start)
					throw ScrumError("invalid_dates", 400, index);
				const changed = cur
					? ["title", "goal", "start", "review"].filter((k) => {
							const before = {
								title: cur.name,
								goal: cur.goal ?? "",
								start: cur.start,
								review: cur.review,
							} as Record<string, unknown>;
							return before[k] !== (next as Record<string, unknown>)[k];
						})
					: [];
				sprints.set(op.number, {
					number: op.number,
					sprint_id: cur?.sprint_id ?? "",
					start: next.start,
					review: next.review,
					name: next.title,
					goal: next.goal,
					mapped: cur?.mapped ?? false,
					exists: true,
				});
				actions.push({ kind: "sprint", index, number: op.number, create: !cur, ...next });
				results.push({ op: "sprint", created: !cur, changed });
				break;
			}
			case "pbi":
			case "task": {
				let key = op.ref !== undefined || op.id !== undefined ? find(index, op) : undefined;
				if (op.id !== undefined && !key) throw ScrumError("not_found", 404, index);
				const create = !key;
				const changed = new Set<string>();
				let it: SimItem;
				if (key) {
					it = items.get(key) as SimItem;
					if (it.kind !== op.op) throw ScrumError("kind_mismatch", 409, index);
					checkRevision(index, it, op.revision);
				} else {
					if (!op.title) throw ScrumError("title_required", 400, index);
					key = `new:${++fresh}`;
					it = {
						key,
						issueId: null,
						number: null,
						ref: op.ref ?? null,
						kind: op.op,
						sprint: null,
						ownSprint: false,
						parent: null,
						label: "未整理",
						prevLabel: null,
						revision: 0,
						title: op.title,
						body: "",
						points: null,
						estimate: null,
						assignees: [],
						genre: null,
						size: null,
						rank: null,
					};
					items.set(key, it);
					if (op.ref) byRef.set(op.ref, key);
				}
				set(it, changed, "title", op.title);
				set(it, changed, "body", op.body);
				set(it, changed, "assignees", op.assignees);
				if (op.status) {
					if (op.status !== it.label) it.prevLabel = it.label;
					set(it, changed, "label", op.status, "status");
				}
				if (op.op === "pbi") {
					needSprint(index, op.sprint);
					set(it, changed, "sprint", op.sprint);
					set(it, changed, "points", op.points);
					set(it, changed, "genre", op.genre);
					set(it, changed, "size", op.size);
					if (changed.has("sprint")) childrenFollow(it);
				} else {
					if (op.pbi !== undefined) {
						const parentKey = byRef.get(op.pbi);
						const parent = parentKey ? items.get(parentKey) : undefined;
						if (parent?.kind !== "pbi")
							throw ScrumError("pbi_not_found", 404, index, { pbi: op.pbi });
						set(it, changed, "parent", parentKey, "pbi");
						if (!it.ownSprint) set(it, changed, "sprint", parent.sprint);
					} else if (create) throw ScrumError("pbi_required", 400, index);
					if (op.sprint !== undefined) {
						needSprint(index, op.sprint);
						const parentSprint = it.parent ? (items.get(it.parent)?.sprint ?? null) : null;
						it.ownSprint = op.sprint !== parentSprint;
						set(it, changed, "sprint", op.sprint);
					}
					set(it, changed, "estimate", op.estimate);
				}
				if (create) changed.clear();
				const existing = actions.find((x) => x.kind === "item" && x.key === key) as
					| Extract<Action, { kind: "item" }>
					| undefined;
				if (existing) for (const f of changed) existing.fields.add(f);
				else if (create || changed.size)
					actions.push({ kind: "item", index, key, create, fields: new Set(changed) });
				results.push({ op: op.op, ref: it.ref, key, created: create, changed: [...changed] });
				break;
			}
			case "close":
			case "reopen": {
				const key = find(index, op);
				const it = key ? items.get(key) : undefined;
				if (!it || !key) throw ScrumError("not_found", 404, index);
				checkRevision(index, it, op.revision);
				const changed = new Set<string>();
				const target: StatusLabel =
					op.op === "close"
						? op.reason === "not_planned"
							? "見送り"
							: "完了"
						: it.prevLabel && it.prevLabel !== "完了" && it.prevLabel !== "見送り"
							? it.prevLabel
							: "着手可能";
				const closedNow = it.label === "完了" || it.label === "見送り";
				if (op.op === "close" || closedNow) {
					if (target !== it.label) it.prevLabel = it.label;
					set(it, changed, "label", target, "status");
				}
				const a = actions.find((x) => x.kind === "item" && x.key === key) as
					| Extract<Action, { kind: "item" }>
					| undefined;
				if (a) for (const f of changed) a.fields.add(f);
				else if (changed.size)
					actions.push({ kind: "item", index, key, create: false, fields: changed });
				results.push({ op: op.op, ref: it.ref, key, created: false, changed: [...changed] });
				break;
			}
			case "order": {
				needSprint(index, op.sprint);
				const keys = op.pbis.map((ref) => {
					const key = byRef.get(ref);
					const it = key ? items.get(key) : undefined;
					if (!it || !key || it.kind !== "pbi")
						throw ScrumError("pbi_not_found", 404, index, { pbi: ref });
					return key;
				});
				keys.forEach((k, i) => {
					(items.get(k) as SimItem).rank = i + 1;
				});
				actions.push({ kind: "rank", index, keys });
				results.push({ op: "order", created: false, changed: ["order"] });
				break;
			}
			case "baseline": {
				needSprint(index, op.sprint);
				actions.push({ kind: "baseline", index, sprint: op.sprint });
				results.push({ op: "baseline", created: false, changed: [] });
				break;
			}
		}
	}
	void now;
	return { actions, items, results, sprints };
}

async function execute(
	ctx: ServiceCtx,
	projectId: string,
	ids: Partial<Record<FieldKey, string>>,
	plan: ReturnType<typeof simulate>,
	now: () => number,
	at: (index: number) => void
) {
	const statusIds = new Map(
		(
			await ctx.db
				.prepare("SELECT id, key FROM task_statuses WHERE workspace_id = ?")
				.bind(ctx.workspaceId)
				.all<{ id: string; key: string }>()
		).results.map((r) => [r.key, r.id])
	);
	const sprintIds = new Map(
		[...plan.sprints.values()].filter((s) => s.sprint_id).map((s) => [s.number, s.sprint_id])
	);
	const today = new Date(now() + 9 * 3600_000).toISOString().slice(0, 10);
	const saveItem = (it: SimItem) =>
		ctx.db
			.prepare(
				`INSERT INTO school_items (issue_id, workspace_id, kind, prev_label, genre, rank, own_sprint)
				 VALUES (?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT(issue_id) DO UPDATE SET prev_label = excluded.prev_label, genre = excluded.genre,
				   rank = excluded.rank, own_sprint = excluded.own_sprint`
			)
			.bind(
				it.issueId,
				ctx.workspaceId,
				it.kind,
				it.prevLabel,
				it.genre,
				it.rank,
				it.ownSprint ? 1 : 0
			)
			.run();
	const people = new Map(
		(
			await ctx.db
				.prepare("SELECT login, user_id FROM school_people WHERE workspace_id = ?")
				.bind(ctx.workspaceId)
				.all<{ login: string; user_id: string }>()
		).results.map((r) => [r.login.toLowerCase(), r.user_id])
	);
	/** Projektor's own assignees follow the logins only once someone has filled school_people. */
	const assigneeIds = (it: SimItem) =>
		people.size
			? it.assignees.flatMap((l) => {
					const id = people.get(l.toLowerCase());
					return id ? [id] : [];
				})
			: undefined;
	/** The value each field should hold; null means "no value" (cleared). */
	const values = (it: SimItem): Partial<Record<FieldKey, string | number | null>> =>
		it.kind === "pbi"
			? {
					story_points: it.points,
					size: it.size,
					ideaboost_ref: it.ref,
					github_assignees: it.assignees.length ? it.assignees.join(",") : null,
				}
			: {
					estimate_hours: it.estimate,
					ideaboost_ref: it.ref,
					github_assignees: it.assignees.length ? it.assignees.join(",") : null,
				};
	const FIELD_OF: Record<string, FieldKey> = {
		points: "story_points",
		size: "size",
		estimate: "estimate_hours",
		assignees: "github_assignees",
		ref: "ideaboost_ref",
	};

	for (const a of plan.actions) {
		if (a.index >= 0) at(a.index);
		if (a.kind === "sprint") {
			const fields = {
				name: a.title,
				goal: a.goal,
				startDate: isoDate(a.start),
				endDate: isoDate(a.review, true),
			};
			const status = sprintStatus(a.start, a.review, today);
			if (a.create) {
				const { id } = await createSprint(ctx, {
					projectId,
					name: fields.name,
					goal: fields.goal || undefined,
					startDate: fields.startDate ?? undefined,
					endDate: fields.endDate ?? undefined,
				});
				sprintIds.set(a.number, id);
				if (status !== "planned") await updateSprint(ctx, id, { status });
				await ctx.db
					.prepare(
						"INSERT INTO school_sprints (workspace_id, number, sprint_id, start, review) VALUES (?, ?, ?, ?, ?)"
					)
					.bind(ctx.workspaceId, a.number, id, a.start, a.review)
					.run();
			} else {
				const id = sprintIds.get(a.number) as string;
				await updateSprint(ctx, id, { ...fields, goal: fields.goal ?? null, status });
				// A sprint found by its name gets its row here, so the number sticks to it.
				await ctx.db
					.prepare(
						`INSERT INTO school_sprints (workspace_id, number, sprint_id, start, review) VALUES (?, ?, ?, ?, ?)
						 ON CONFLICT(workspace_id, number) DO UPDATE SET sprint_id = excluded.sprint_id, start = excluded.start, review = excluded.review`
					)
					.bind(ctx.workspaceId, a.number, id, a.start, a.review)
					.run();
			}
		} else if (a.kind === "item") {
			const it = plan.items.get(a.key) as SimItem;
			const parent = it.parent ? plan.items.get(it.parent) : undefined;
			const sprintId = it.sprint != null ? (sprintIds.get(it.sprint) ?? null) : null;
			const want = values(it);
			const statusId = statusIds.get(LABEL_TO_KEY[it.label]);
			if (a.create) {
				const created = (await createIssue(ctx, {
					projectId,
					title: it.title,
					body: it.body || undefined,
					type: it.kind === "pbi" ? "story" : "task",
					statusId,
					sprintId: sprintId ?? undefined,
					parentId: parent?.issueId ?? undefined,
					assigneeIds: assigneeIds(it),
					customFields: Object.fromEntries(Object.entries(want).filter(([, v]) => v != null)),
				})) as { id: string; number: number };
				it.issueId = created.id;
				it.number = created.number;
			} else {
				const patch: Record<string, unknown> = {};
				if (a.fields.has("title")) patch.title = it.title;
				if (a.fields.has("body")) patch.body = it.body;
				if (a.fields.has("status")) patch.statusId = statusId;
				if (a.fields.has("sprint")) patch.sprintId = sprintId;
				if (a.fields.has("pbi")) patch.parentId = parent?.issueId ?? null;
				if (a.fields.has("assignees") && assigneeIds(it)) patch.assigneeIds = assigneeIds(it);
				const set: Record<string, unknown> = {};
				const clear: string[] = [];
				for (const [name, key] of Object.entries(FIELD_OF)) {
					if (!a.fields.has(name) || !(key in want)) continue;
					const v = want[key];
					if (v == null) {
						if (ids[key]) clear.push(ids[key]);
					} else set[key] = v;
				}
				if (Object.keys(set).length) patch.customFields = set;
				if (Object.keys(patch).length) await updateIssue(ctx, it.issueId as string, patch);
				// Projektor skips null custom fields (it cannot clear one), so an explicit null or []
				// from the bot is deleted here, and the issue's revision moves with it.
				if (clear.length) {
					await ctx.db.batch([
						ctx.db
							.prepare(
								`DELETE FROM custom_field_values WHERE issue_id = ? AND field_id IN (${clear.map(() => "?").join(",")})`
							)
							.bind(it.issueId, ...clear),
						ctx.db
							.prepare("UPDATE issues SET updated_at = MAX(updated_at, ?) WHERE id = ?")
							.bind(Math.floor(now() / 1000), it.issueId),
					]);
				}
			}
			await saveItem(it);
		} else if (a.kind === "rank") {
			for (const key of a.keys) await saveItem(plan.items.get(key) as SimItem);
		} else {
			const exists = await ctx.db
				.prepare("SELECT 1 FROM school_baselines WHERE workspace_id = ? AND sprint = ?")
				.bind(ctx.workspaceId, a.sprint)
				.first();
			if (!exists) {
				const snap = snapshotOf(await load(ctx, projectId, ids), { sprint: a.sprint });
				const pick = {
					pbis: snap.pbis.map((p) => ({ ref: p.ref, id: p.id, points: p.points ?? null })),
					tasks: snap.tasks.map((t) => ({
						ref: t.ref,
						id: t.id,
						pbi: t.pbi,
						estimate: t.estimate ?? null,
					})),
				};
				await ctx.db
					.prepare(
						"INSERT OR IGNORE INTO school_baselines (workspace_id, sprint, at, actor, snapshot) VALUES (?, ?, ?, ?, ?)"
					)
					.bind(ctx.workspaceId, a.sprint, now(), ctx.userId, JSON.stringify(pick))
					.run();
				const r = plan.results[a.index];
				if (r) r.created = true;
			}
		}
	}
}

export async function readBaseline(ctx: ServiceCtx, sprint: number) {
	await ensureSchoolTables(ctx.db);
	const row = await ctx.db
		.prepare(
			"SELECT at, actor, snapshot FROM school_baselines WHERE workspace_id = ? AND sprint = ?"
		)
		.bind(ctx.workspaceId, sprint)
		.first<{ at: number; actor: string; snapshot: string }>();
	return row ? { sprint, at: row.at, ...JSON.parse(row.snapshot) } : null;
}
