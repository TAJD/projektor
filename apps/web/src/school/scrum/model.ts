// The school record as the project screens (今・予定・ひと) read it: GET /api/school/scrum
// (sprints, PBIs, Tasks, plan) and GET /api/school/scrum/flow (the sprint's days, hours and
// the daily's call names). Rules follow the board's views (ideaboost-whiteboard web/views.js).
import type { FlowDay } from "./Burndown";
import { passes, type SchoolFilter } from "./filters";
import type { SchoolFlow } from "./SchoolSprintPanel";

export interface PrRef {
	repo: string;
	number: number;
	state: "open" | "merged" | "closed";
}
interface Item {
	id: number;
	ref: string | null;
	kind: "pbi" | "task";
	sprint: number | null;
	title: string;
	status: string;
	state: "open" | "closed";
	reason: "completed" | "not_planned" | null;
	assignees: string[];
	prs?: PrRef[];
}
export interface Snapshot {
	sprints: { number: number; title: string; start: string | null; review: string | null }[];
	pbis: (Item & { points?: number | null; genre?: string | null })[];
	tasks: (Item & { estimate?: number | null; pbi?: string | number | null })[];
	plan: {
		ref: string;
		kind: "milestone" | "band";
		lane: string;
		title: string;
		start: string;
		end: string | null;
	}[];
}
export type Task = Snapshot["tasks"][number];

export const dropped = (t: Item) => t.status === "見送り" || t.reason === "not_planned";
export const complete = (t: Item) =>
	!dropped(t) && (t.status === "完了" || t.reason === "completed");
/** Waiting for an answer (the board's 返事待ち): in review. */
export const waiting = (t: Item) => !complete(t) && !dropped(t) && t.status === "レビュー中";
export const hours = (t: Task) => t.estimate ?? 0;

export interface PbiView {
	pbi: Snapshot["pbis"][number];
	tasks: Task[];
	total: number;
	left: number;
	finished: boolean;
	started: boolean;
	waiting: Task[];
	people: string[];
}

/** The sprint's PBIs with their Tasks and hours, after the genre / person filter. */
export function sprintPbis(snap: Snapshot, sprint: number, filter: SchoolFilter): PbiView[] {
	return snap.pbis
		.filter((p) => p.sprint === sprint && !dropped(p))
		.map((pbi) => {
			const tasks = snap.tasks.filter((t) => t.pbi === (pbi.ref ?? pbi.id) && !dropped(t));
			const total = tasks.reduce((a, t) => a + hours(t), 0);
			const left = tasks.filter((t) => !complete(t)).reduce((a, t) => a + hours(t), 0);
			const people = [
				...new Set(
					[...pbi.assignees, ...tasks.flatMap((t) => t.assignees)].map((l) => l.toLowerCase())
				),
			];
			return {
				pbi,
				tasks,
				total,
				left,
				finished: complete(pbi) || (tasks.length > 0 && tasks.every(complete)),
				started: tasks.some(
					(t) => complete(t) || t.status === "作業中" || t.status === "レビュー中"
				),
				waiting: tasks.filter(waiting),
				people,
			};
		})
		.filter((v) => passes(filter, { genre: v.pbi.genre, people: v.people }));
}

/** How far into the sprint: school days already over (today counts once it is past). */
export function elapsed(days: FlowDay[], today: string) {
	const own = days.slice(1);
	if (!own.length) return null;
	const done = own.filter((d) => d.date < today).length;
	return { done, total: own.length };
}

/**
 * 順調・注意・遅れ (the board's rule): how far the rest is above the ideal line, as a share of
 * the whole. Within 10% is on track, within 25% needs care, more is behind.
 */
export function health(total: number, left: number, el: { done: number; total: number } | null) {
	if (!total || !el) return null;
	const ideal = total * (1 - el.done / el.total);
	const over = (left - ideal) / total;
	return over <= 0.1 ? ("ok" as const) : over <= 0.25 ? ("risk" as const) : ("off" as const);
}
export const HEALTH = {
	ok: { label: "順調", color: "var(--color-status-done)" },
	risk: { label: "注意", color: "var(--color-chart-secondary)" },
	off: { label: "遅れ", color: "var(--color-danger-text, #dc2626)" },
} as const;

/** One sentence: will it finish at the pace so far (the board's 今 screen). */
export function outlook(total: number, left: number, el: { done: number; total: number } | null) {
	const f1 = (n: number) => String(Math.round(n * 10) / 10);
	if (!el) return total ? `残り ${f1(left)}h。` : "";
	const rest = Math.max(0, el.total - el.done);
	const rate = el.done ? (total - left) / el.done : null;
	if (rate === null) return `残り ${f1(left)}h、あと ${rest} 日。`;
	const after = Math.max(0, left - rate * rest);
	return after === 0
		? `このままなら終わります。残り ${f1(left)}h、あと ${rest} 日。`
		: `このままだと ${f1(after)}h 分が残ります。あと ${rest} 日。`;
}

export interface SchoolData {
	snap: Snapshot;
	flow: SchoolFlow;
}
