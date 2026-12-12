// The daily's data shapes and the pure rules the screen follows (fork-only).
// Kept free of Preact so the tests can drive them directly.

export const FIELDS = [
	["yesterday", "昨日やったこと"],
	["today", "今日やること"],
	["blockers", "困っていること"],
] as const;
export type Field = (typeof FIELDS)[number][0];

export interface DailyMember {
	userId: string;
	name: string;
	callNames: string[];
	avatar: string | null;
}
export interface DailyEntry {
	yesterday: string;
	today: string;
	blockers: string;
	absent: boolean;
	rev: number;
	updatedAt: number;
}
export interface DailyTask {
	id: string;
	ref: string;
	title: string;
	status: string;
	statusCategory: string;
	parentTitle: string | null;
}
export interface DailyTrace {
	issueId: string;
	ref: string;
	title: string;
	change: string;
	at: number;
}
export interface DailyView {
	date: string;
	today: string;
	schoolDay: boolean;
	event: string | null;
	previousDate: string | null;
	project: { id: string; key: string; name: string } | null;
	sprint: {
		id: string;
		name: string;
		goal: string | null;
		day: number | null;
		total: number | null;
	} | null;
	members: DailyMember[];
	entries: Record<string, DailyEntry>;
	previous: Record<string, { today: string; blockers: string }>;
	notes: Record<"general" | "teacher", { body: string; rev: number }>;
	tasks: Record<string, DailyTask[]>;
	trace: Record<string, DailyTrace[]>;
	canWrite: boolean;
	features?: { voice: boolean; ai: boolean; sheet?: boolean };
}

/** The turns of a daily: announcements, every member in order, then the teacher. */
export const GENERAL = "general";
export const TEACHER = "teacher";
export function phaseKeys(members: DailyMember[]): string[] {
	return [GENERAL, ...members.map((m) => m.userId), TEACHER];
}

/** Where "next" (delta 1) or "back" (delta -1) lands. Absent members are skipped; at an end it stays. */
export function stepPhase(
	keys: string[],
	current: string,
	delta: 1 | -1,
	absent: ReadonlySet<string>
): string {
	let i = keys.indexOf(current);
	for (let n = 0; n < keys.length; n++) {
		i += delta;
		if (i < 0 || i >= keys.length) return current;
		if (!absent.has(keys[i])) return keys[i];
	}
	return current;
}

/** Keyboard: ↑ ← K PageUp go back, ↓ → J PageDown go on. Arrows and letters only outside text fields. */
export function keyStep(key: string, inTextField: boolean): 1 | -1 | null {
	if (key === "PageUp") return -1;
	if (key === "PageDown") return 1;
	if (inTextField) return null;
	if (key === "ArrowUp" || key === "ArrowLeft" || key === "k" || key === "K") return -1;
	if (key === "ArrowDown" || key === "ArrowRight" || key === "j" || key === "J") return 1;
	return null;
}

const STATUS_WORD: Record<string, string> = {
	backlog: "未着手",
	todo: "未着手",
	in_progress: "進行中",
	in_review: "レビュー中",
	done: "完了",
	cancelled: "見送り",
};
export function statusWord(status: string): string {
	return STATUS_WORD[status] ?? status;
}

/**
 * A rule-based suggestion for a member's three fields, from Projektor's own records:
 * what they finished or moved since the previous school day, what is still in progress,
 * and what they said they would do last time. The screen shows it in place of an empty
 * field; nobody has to type or accept anything.
 */
export function suggestion(
	trace: DailyTrace[] | undefined,
	tasks: DailyTask[] | undefined,
	previous: { today: string } | undefined
): Record<Field, string> {
	const moved = (trace ?? []).filter(
		(t) => t.change.startsWith("status:") || t.change === "created"
	);
	const yesterday = moved.map((t) => {
		const s = t.change === "created" ? "起票" : statusWord(t.change.slice("status:".length));
		return `${t.ref} ${t.title}（${s}）`;
	});
	if (yesterday.length === 0 && previous?.today)
		yesterday.push(...previous.today.split("\n").filter(Boolean));
	const open = (tasks ?? []).filter((t) => t.status === "in_progress" || t.status === "in_review");
	const next =
		open.length > 0
			? open
			: (tasks ?? []).filter((t) => t.status === "todo" || t.status === "backlog");
	const today = next.slice(0, 3).map((t) => `${t.ref} ${t.title}`);
	return { yesterday: yesterday.slice(0, 4).join("\n"), today: today.join("\n"), blockers: "" };
}

/** m:ss */
export function clock(ms: number): string {
	const s = Math.max(0, Math.floor(ms / 1000));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const WEEK = "日月火水木金土";
/** 12/11（金） */
export function dayLabel(date: string): string {
	const d = new Date(`${date}T00:00:00Z`);
	return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${WEEK[d.getUTCDay()]}）`;
}

export const DAILY_LIMIT_MS = 15 * 60_000;
export const TURN_GUIDE_MS = 2 * 60_000;
