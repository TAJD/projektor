// The sprint review's numbers (fork-only), from GET /api/school/scrum?sprint=N.
// The same rules as the current board's review: a PBI is done only when it says so (status 完了 or
// closed as completed), dropped when 見送り or closed as not planned, and in progress otherwise.
// Nothing is guessed from its Tasks. A PBI's people are the PBI's own assignees.

export interface ReviewItem {
	id: number;
	ref: string | null;
	kind: "pbi" | "task";
	sprint: number | null;
	title: string;
	body?: string;
	status: string;
	state: "open" | "closed";
	reason: "completed" | "not_planned" | null;
	assignees: string[];
	points?: number | null;
	estimate?: number | null;
	genre?: string | null;
	pbi?: string | number | null;
}
export interface ReviewSnapshot {
	sprints: {
		number: number;
		title: string;
		start: string | null;
		review: string | null;
		goal: string;
	}[];
	pbis: ReviewItem[];
	tasks: ReviewItem[];
}

export type Group = "done" | "doing" | "dropped";
export const GROUP_LABEL: Record<Group, string> = {
	done: "完了",
	doing: "進行中",
	dropped: "見送り",
};

export function groupOf(p: Pick<ReviewItem, "status" | "reason">): Group {
	if (p.status === "見送り" || p.reason === "not_planned") return "dropped";
	if (p.status === "完了" || p.reason === "completed") return "done";
	return "doing";
}

export interface ReviewRow {
	item: ReviewItem;
	group: Group;
	tasks: number;
	tasksDone: number;
}
export interface Filter {
	genre: string | null;
	person: string | null;
}

/** The sprint's PBIs with their Task counts (dropped Tasks are not counted as work). */
export function reviewRows(snap: ReviewSnapshot, sprint: number): ReviewRow[] {
	const pbis = snap.pbis.filter((p) => p.sprint === sprint);
	const keyOf = (p: ReviewItem) => p.ref ?? p.id;
	return pbis.map((item) => {
		const tasks = snap.tasks.filter(
			(t) => t.pbi != null && String(t.pbi) === String(keyOf(item)) && groupOf(t) !== "dropped"
		);
		return {
			item,
			group: groupOf(item),
			tasks: tasks.length,
			tasksDone: tasks.filter((t) => groupOf(t) === "done").length,
		};
	});
}

export const applyFilter = (rows: ReviewRow[], f: Filter) =>
	rows.filter(
		(r) =>
			(f.genre === null || (r.item.genre ?? "") === f.genre) &&
			(f.person === null || r.item.assignees.includes(f.person))
	);

const sumPoints = (rows: ReviewRow[]) =>
	rows.reduce((a, r) => a + (typeof r.item.points === "number" ? r.item.points : 0), 0);

/** SP: planned (everything not dropped) and done; how many PBIs have no SP yet. */
export function reviewTotals(rows: ReviewRow[]) {
	const kept = rows.filter((r) => r.group !== "dropped");
	return {
		planned: sumPoints(kept),
		done: sumPoints(rows.filter((r) => r.group === "done")),
		unpointed: kept.filter((r) => typeof r.item.points !== "number").length,
		count: { done: 0, doing: 0, dropped: 0, ...countBy(rows) },
	};
}
function countBy(rows: ReviewRow[]) {
	const out: Partial<Record<Group, number>> = {};
	for (const r of rows) out[r.group] = (out[r.group] ?? 0) + 1;
	return out;
}

/** The genres and people that appear on the sprint's PBIs, for the filter (in first-seen order). */
export function filterChoices(rows: ReviewRow[]) {
	const genres: string[] = [];
	const people: string[] = [];
	for (const r of rows) {
		const g = r.item.genre;
		if (g && !genres.includes(g)) genres.push(g);
		for (const a of r.item.assignees) if (!people.includes(a)) people.push(a);
	}
	return { genres, people };
}

/** The key a Task's pbi points at (the PBI's ref, else its number). */
export const pbiKey = (p: Pick<ReviewItem, "ref" | "id">) => String(p.ref ?? p.id);

/** Tasks left at the review (neither done nor dropped), by their PBI. */
export function remainingTasks(snap: ReviewSnapshot, rows: ReviewRow[]) {
	const out = new Map<string, ReviewItem[]>();
	for (const r of rows) {
		if (r.group === "dropped") continue;
		const left = snap.tasks.filter(
			(t) => t.pbi != null && String(t.pbi) === pbiKey(r.item) && groupOf(t) === "doing"
		);
		if (left.length) out.set(pbiKey(r.item), left);
	}
	return out;
}
