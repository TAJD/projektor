// The sprint screen's numbers: an hours burndown by school day, the velocity, and each PBI's
// weights now and at sprint start. Read-only; computed from school_events (./events.ts),
// the school calendar (school_days, shared with the daily) and the record itself.
import { NotFoundError, ValidationError } from "../../services/errors";
import type { ServiceCtx } from "../../services/types";
import { addDays, jstDate, jstStartUnix, type KnownDays, schoolDaysIn } from "../daily/calendar";
import { readEvents, type SchoolEvent } from "./events";
import { ScrumBaselineSchema, ScrumFlowSchema, ScrumHistorySchema, type Weight } from "./schema";
import { bindPeople, ensureSchoolTables, fieldIds, load, project, snapshotOf } from "./service";

const round = (n: number) => Math.round(n * 100) / 100;

interface Replayed {
	exists: boolean;
	kind: string | null;
	status: string | null;
	sprint: string | null;
	parent: string | null;
	estimate: number | null;
	points: number | null;
	/** The board's open/closed and close reason (events op); Laminar's status events clear them. */
	bstate: string | null;
	breason: string | null;
}

/** done / cancelled / anything else, the way the board decides it (closed as completed is done). */
function category(s: Replayed) {
	if (s.bstate === "closed" && s.breason === "not_planned") return "cancelled";
	if (s.status === "cancelled") return "cancelled";
	if (s.bstate === "closed" && s.breason === "completed") return "done";
	return s.status;
}

/** Applies events (sorted by time) up to `until`, continuing from the previous call. */
function replayer(events: SchoolEvent[]) {
	const state = new Map<string, Replayed>();
	let i = 0;
	return (until: number) => {
		for (; i < events.length && events[i].at <= until; i++) {
			const e = events[i];
			const s = state.get(e.issue_id) ?? {
				exists: false,
				kind: null,
				status: null,
				sprint: null,
				parent: null,
				estimate: null,
				points: null,
				bstate: null,
				breason: null,
			};
			switch (e.field) {
				case "exists":
					s.exists = e.value === "1";
					break;
				case "estimate":
					s.estimate = e.value === null || e.value === "" ? null : Number(e.value);
					break;
				case "points":
					s.points = e.value === null || e.value === "" ? null : Number(e.value);
					break;
				case "status":
					// Laminar's status category already says whether it is closed.
					s.status = e.value;
					s.bstate = null;
					s.breason = null;
					break;
				case "bstatus":
					s.status = e.value;
					break;
				default:
					s[e.field] = e.value;
			}
			state.set(e.issue_id, s);
		}
		return state;
	};
}

export interface FlowPoint {
	/** Estimates of the sprint's Tasks, not counting dropped ones (見送り). */
	total: number;
	/** Estimates of the completed ones. */
	done: number;
	/** total - done. */
	remaining: number;
	/** Estimates of dropped Tasks: not finished, so the screen adds them to the rest. */
	deferred: number;
	/** Tasks with no estimate (finished ones too). */
	unestimated: number;
	/** Tasks with no estimate that are not finished (dropped ones included). */
	openUnestimated: number;
	tasks: number;
	/** Story points of the sprint's PBIs, not counting dropped ones. */
	points: number;
}

export interface FlowDay extends Partial<Record<keyof FlowPoint, number | null>> {
	date: string;
	day: number;
	added: (string | number)[];
	removed: (string | number)[];
}

function point(state: Map<string, Replayed>, sprintId: string) {
	const members = new Set<string>();
	const p: FlowPoint = {
		total: 0,
		done: 0,
		remaining: 0,
		deferred: 0,
		unestimated: 0,
		openUnestimated: 0,
		tasks: 0,
		points: 0,
	};
	for (const [id, s] of state) {
		if (!s.exists) continue;
		if (s.kind !== "task") {
			if (s.sprint === sprintId && category(s) !== "cancelled") p.points += s.points ?? 0;
			continue;
		}
		const sprint = s.sprint ?? (s.parent ? (state.get(s.parent)?.sprint ?? null) : null);
		if (sprint !== sprintId) continue;
		members.add(id);
		const cat = category(s);
		if (s.estimate === null && cat !== "done") p.openUnestimated++;
		if (cat === "cancelled") {
			p.deferred += s.estimate ?? 0;
			continue;
		}
		if (s.estimate === null) p.unestimated++;
		p.total += s.estimate ?? 0;
		if (cat === "done") p.done += s.estimate ?? 0;
	}
	p.total = round(p.total);
	p.done = round(p.done);
	p.remaining = round(p.total - p.done);
	p.deferred = round(p.deferred);
	p.points = round(p.points);
	p.tasks = members.size;
	return { p, members };
}

const EMPTY = {
	total: null,
	done: null,
	remaining: null,
	deferred: null,
	unestimated: null,
	openUnestimated: null,
	tasks: null,
	points: null,
};

/**
 * Hours of the sprint's Tasks at the end of each school day (the last one up to now). A
 * Task belongs to the sprint by its own sprint, else its PBI's. Days not reached yet, and
 * days before anything was recorded, are null: never 0.
 */
export function burndown(
	events: SchoolEvent[],
	sprintId: string,
	days: string[],
	nowSec: number,
	label: (issueId: string) => string | number
): FlowDay[] {
	const firstAt = events.length ? events[0].at : Number.POSITIVE_INFINITY;
	const replay = replayer(events);
	let prev: Set<string> | null = null;
	return days.map((date, n) => {
		const at = Math.min(jstStartUnix(addDays(date, 1)), nowSec);
		if (jstStartUnix(date) > nowSec || at < firstAt)
			return { date, day: n, ...EMPTY, added: [], removed: [] };
		const { p, members } = point(replay(at), sprintId);
		const out: FlowDay = {
			date,
			day: n,
			...p,
			added: prev ? [...members].filter((id) => !prev?.has(id)).map(label) : [],
			removed: prev ? [...prev].filter((id) => !members.has(id)).map(label) : [],
		};
		prev = members;
		return out;
	});
}

/**
 * The board's /bot/scrum/flow points, for comparing the two: the end of every calendar day
 * from the start until the review (up to now), then now. `at` is unix milliseconds.
 */
export function boardPoints(
	events: SchoolEvent[],
	sprintId: string,
	start: string | null,
	review: string | null,
	nowMs: number,
	label: (issueId: string) => string | number
) {
	const at: number[] = [];
	if (start && review)
		for (let d = start; d <= review && at.length < 120; d = addDays(d, 1)) {
			const t = jstStartUnix(addDays(d, 1)) * 1000;
			if (t > nowMs) break;
			at.push(t);
		}
	at.push(nowMs);
	const replay = replayer(events);
	let prev: Set<string> | null = null;
	return at.map((t) => {
		const { p, members } = point(replay(Math.floor(t / 1000)), sprintId);
		const out = {
			at: t,
			totalHours: p.total,
			remainingHours: p.remaining,
			deferredHours: p.deferred,
			unestimated: p.unestimated,
			openUnestimated: p.openUnestimated,
			points: p.points,
			tasks: p.tasks,
			added: prev ? [...members].filter((id) => !prev?.has(id)).map(label) : [],
			removed: prev ? [...prev].filter((id) => !members.has(id)).map(label) : [],
		};
		prev = members;
		return out;
	});
}

/** The sprint's hours now (the board's sprintSummary numbers, with deferred and openUnestimated). */
export function summaryNow(events: SchoolEvent[], sprintId: string, nowSec: number): FlowPoint {
	return point(replayer(events)(nowSec), sprintId).p;
}

async function knownDays(ctx: ServiceCtx, from: string, to: string): Promise<KnownDays> {
	const rows = await ctx.db
		.prepare(
			"SELECT date, school, event FROM school_days WHERE workspace_id = ? AND date >= ? AND date <= ?"
		)
		.bind(ctx.workspaceId, from, to)
		.all<{ date: string; school: number; event: string | null }>();
	return new Map(rows.results.map((r) => [r.date, { school: r.school === 1, event: r.event }]));
}

export async function readFlow(ctx: ServiceCtx, raw: unknown, nowMs: number = Date.now()) {
	const parsed = ScrumFlowSchema.safeParse(raw ?? {});
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	await ensureSchoolTables(ctx.db);
	await bindPeople(ctx);
	const projectId = await project(ctx, false);
	const data = await load(ctx, projectId, await fieldIds(ctx, projectId, false));
	const today = jstDate(nowMs);
	const sprint =
		parsed.data.sprintId !== undefined
			? data.sprints.find((s) => s.sprint_id === parsed.data.sprintId)
			: parsed.data.sprint !== undefined
				? data.sprints.find((s) => s.number === parsed.data.sprint)
				: (data.sprints.find(
						(s) => s.start && s.start <= today && (!s.review || s.review >= today)
					) ?? data.sprints.at(-1));
	if (!sprint) throw new NotFoundError("sprint_not_found");

	const snap = snapshotOf(data, {});
	const days =
		sprint.start && sprint.review
			? [
					// Day 0 is the start (planning) day, which is also the last sprint's review day; the
					// sprint's own school days are the ones after it, up to the review (6 in a school sprint).
					sprint.start,
					...schoolDaysIn(
						await knownDays(ctx, sprint.start, sprint.review),
						addDays(sprint.start, 1),
						sprint.review
					),
				]
			: [];
	const labels = new Map(data.rows.map((r) => [r.id, r.ref ?? r.number]));
	const events = await readEvents(ctx.db, ctx.workspaceId, Math.floor(nowMs / 1000));
	const flow = burndown(
		events,
		sprint.sprint_id,
		days,
		Math.floor(nowMs / 1000),
		(id) => labels.get(id) ?? id
	);

	// Velocity: points of PBIs closed as done (not dropped), per sprint. Same rule as
	// Projektor's own sprint velocity (status category done); averaged over the last 3
	// sprints that have ended.
	const velocity = data.sprints.map((s) => ({
		sprint: s.number,
		points: round(
			snap.pbis
				.filter((p) => p.sprint === s.number && p.reason === "completed")
				.reduce((a, p) => a + (p.points ?? 0), 0)
		),
		ended: !!s.review && s.review < today,
	}));
	const ended = velocity.filter((v) => v.ended).slice(-3);
	const average = ended.length
		? round(ended.reduce((a, v) => a + v.points, 0) / ended.length)
		: null;

	const base = await readBaseline(ctx, { sprint: sprint.number });
	const startWeights = new Map<string | number, Weight[]>(
		(base?.pbis ?? []).map((p: { ref: string | null; id: number; weights?: Weight[] }) => [
			p.ref ?? p.id,
			p.weights ?? [],
		])
	);
	// The first weights a PBI was ever given stand in when the sprint's copy has none (a
	// baseline taken before any weights were written).
	const firsts = new Map(
		(
			await ctx.db
				.prepare(
					"SELECT i.number, w.first FROM school_weights w JOIN issues i ON i.id = w.issue_id WHERE w.workspace_id = ? AND w.first IS NOT NULL"
				)
				.bind(ctx.workspaceId)
				.all<{ number: number; first: string }>()
		).results.map((r) => [r.number, JSON.parse(r.first) as Weight[]])
	);
	const startOf = (p: { id: number; ref: string | null }) => {
		const kept = startWeights.get(p.ref ?? p.id);
		return kept?.length ? kept : (firsts.get(p.id) ?? kept ?? null);
	};
	// PRs of a PBI: its own and its Tasks', each PR once; the screen shows only counts by state.
	const parentOf = new Map(data.rows.map((r) => [r.id, r.parent_id]));
	const idOfNumber = new Map(data.rows.map((r) => [r.number, r.id]));
	const prsOf = new Map<string, Map<string, string>>();
	for (const [issueId, list] of data.prs) {
		const owner = parentOf.get(issueId) ?? issueId;
		for (const id of new Set([issueId, owner])) {
			const m = prsOf.get(id) ?? new Map<string, string>();
			for (const pr of list) m.set(`${pr.repo}#${pr.number}`, pr.state);
			prsOf.set(id, m);
		}
	}
	const prCounts = (number: number) => {
		const m = prsOf.get(idOfNumber.get(number) ?? "");
		const c = { open: 0, merged: 0, closed: 0 };
		for (const st of m?.values() ?? []) c[st as keyof typeof c]++;
		return c;
	};
	const pbis = snap.pbis
		.filter((p) => p.sprint === sprint.number)
		.map((p) => ({
			id: p.id,
			ref: p.ref,
			title: p.title,
			points: p.points ?? null,
			status: p.status,
			weights: p.weights ?? [],
			start: startOf(p),
			prs: prCounts(p.id),
			tasks: snap.tasks.filter((t) => t.pbi === (p.ref ?? p.id)).length,
			genre: p.genre ?? null,
			// Everyone on the PBI (its assignees, its Tasks', its weights) for the person filter.
			people: [
				...new Set(
					[
						...p.assignees,
						...snap.tasks.filter((t) => t.pbi === (p.ref ?? p.id)).flatMap((t) => t.assignees),
						...(p.weights ?? []).map((w) => w.login),
					].map((l) => l.toLowerCase())
				),
			],
		}));

	return {
		sprint: {
			number: sprint.number,
			title: sprint.name,
			start: sprint.start,
			review: sprint.review,
		},
		days: flow,
		now: summaryNow(events, sprint.sprint_id, Math.floor(nowMs / 1000)),
		points: boardPoints(
			events,
			sprint.sprint_id,
			sprint.start,
			sprint.review,
			nowMs,
			(id) => labels.get(id) ?? id
		),
		velocity: {
			sprints: velocity.map(({ sprint: n, points, ended: e }) => ({ sprint: n, points, ended: e })),
			average,
		},
		baselineAt: base?.at ?? null,
		pbis,
		loose: await loosePrs(ctx, sprint.start, sprint.review),
		names: await namesOf(ctx),
	};
}

/**
 * PRs linked to nothing (neither by the bot nor by the cron's guess), by author: work that is
 * not on any PBI. Only the ones open now or opened / closed during the sprint.
 */
export async function loosePrs(ctx: ServiceCtx, start: string | null, review: string | null) {
	const rows = await ctx.db
		.prepare(
			`SELECT p.repo, p.number, p.state, p.title, m.author FROM school_prs p
			 JOIN school_pr_meta m ON m.workspace_id = p.workspace_id AND m.repo = p.repo AND m.number = p.number
			 WHERE p.workspace_id = ? AND m.author IS NOT NULL
			   AND NOT EXISTS (SELECT 1 FROM school_pr_links l WHERE l.workspace_id = p.workspace_id AND l.repo = p.repo AND l.number = p.number)
			   AND (m.by_bot = 1 OR NOT EXISTS (SELECT 1 FROM school_pr_guesses g WHERE g.workspace_id = p.workspace_id AND g.repo = p.repo AND g.number = p.number))
			   AND (p.state = 'open' OR (? IS NOT NULL AND (m.opened_at BETWEEN ? AND ? OR m.closed_at BETWEEN ? AND ?)))
			 ORDER BY m.author, p.repo, p.number`
		)
		.bind(ctx.workspaceId, start, start, review, start, review)
		.all<{
			repo: string;
			number: number;
			state: "open" | "merged" | "closed";
			title: string | null;
			author: string;
		}>();
	return rows.results.map((r) => ({
		login: r.author,
		repo: r.repo,
		number: r.number,
		state: r.state,
		title: r.title ?? "",
	}));
}

/**
 * What to call each GitHub login on screen: the first call name of the daily's member
 * (joined through school_people, or a member added as gh:<login>). Read from D1 only;
 * a login with no call name is shown as itself.
 */
export async function namesOf(ctx: ServiceCtx): Promise<Record<string, string>> {
	const rows = await ctx.db
		.prepare(
			`SELECT p.login AS login, m.call_names AS names FROM school_people p
			 JOIN school_daily_members m ON m.workspace_id = p.workspace_id AND m.user_id = p.user_id
			 WHERE p.workspace_id = ?
			 UNION ALL SELECT substr(m.user_id, 4), m.call_names FROM school_daily_members m
			 WHERE m.workspace_id = ? AND m.user_id LIKE 'gh:%'`
		)
		.bind(ctx.workspaceId, ctx.workspaceId)
		.all<{ login: string; names: string }>();
	const out: Record<string, string> = {};
	for (const r of rows.results) {
		let first: unknown;
		try {
			first = (JSON.parse(r.names) as unknown[])[0];
		} catch {
			first = undefined;
		}
		if (typeof first === "string" && first.trim()) out[r.login.toLowerCase()] = first.trim();
	}
	return out;
}

export async function readBaseline(ctx: ServiceCtx, raw: unknown) {
	const parsed = ScrumBaselineSchema.safeParse(raw ?? {});
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	await ensureSchoolTables(ctx.db);
	const row = await ctx.db
		.prepare("SELECT at, snapshot FROM school_baselines WHERE workspace_id = ? AND sprint = ?")
		.bind(ctx.workspaceId, parsed.data.sprint)
		.first<{ at: number; snapshot: string }>();
	return row ? { sprint: parsed.data.sprint, at: row.at, ...JSON.parse(row.snapshot) } : null;
}

/** What school_events holds, oldest first (GET /bot/scrum/history; the board's history has the same name). */
export async function readHistory(ctx: ServiceCtx, raw: unknown) {
	const parsed = ScrumHistorySchema.safeParse(raw ?? {});
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	await ensureSchoolTables(ctx.db);
	const rows = await ctx.db
		.prepare(
			`SELECT e.seq, e.at, e.field, e.value, e.source, e.key, COALESCE(v.value, si.ref) AS ref
			 FROM school_events e
			 LEFT JOIN custom_field_values v ON v.issue_id = e.issue_id
			   AND v.field_id IN (SELECT id FROM custom_field_definitions WHERE key = 'ideaboost_ref')
			 LEFT JOIN school_items si ON si.issue_id = e.issue_id
			 WHERE e.workspace_id = ? AND e.seq > ? ORDER BY e.seq LIMIT ?`
		)
		.bind(ctx.workspaceId, parsed.data.since ?? 0, parsed.data.limit ?? 2000)
		.all<{
			seq: number;
			at: number;
			field: string;
			value: string | null;
			source: string;
			key: string | null;
			ref: string | null;
		}>();
	return { events: rows.results };
}
