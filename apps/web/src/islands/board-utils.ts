import { compareRanks, rankBetween } from "@projektor/types";
import { t } from "../i18n";
import { compareLocale, localeUpper } from "../utils/locale-text";

export interface TaskStatus {
	id: string;
	key: string;
	name: string;
	category: string;
	color: string | null;
	/** 1 for the status a new issue gets when none is picked (from GET /api/task-statuses). */
	is_default?: number;
	is_review_step?: number;
}

export interface CustomFieldValue {
	key: string;
	label: string;
	type: string;
	value: string;
}

export interface IssueTag {
	id: string;
	name: string;
	color: string | null;
}

export interface ProjectLookup {
	id: string;
	key: string;
	name: string;
}

export interface Issue {
	id: string;
	number: number;
	title: string;
	priority: string;
	assignee_id: string | null;
	assignee_name: string | null;
	// Multiple assignees (Dec 2026): the full set, in display order. Optional
	// because older fixtures and cached rows only carry assignee_id/_name.
	assignees?: AssigneeRef[];
	parent_id: string | null;
	project_id?: string | null;
	project_key: string | null;
	project_name: string | null;
	type_key: string | null;
	type_name: string | null;
	status_id: string | null;
	status_key: string | null;
	status_name: string | null;
	status_category: string | null;
	sprint_id: string | null;
	updated_at: number;
	created_at: number;
	customFields?: CustomFieldValue[];
	tags?: IssueTag[];
	/** The workspace manual order: an opaque key, compared as a plain string, lower first. */
	rank?: string;
}

export type SortKey =
	| "rank"
	| "number"
	| "priority"
	| "updated"
	| "status"
	| "assignee"
	| "created_at"
	| "title"
	| "project";

const PRIORITY_ORDER: Record<string, number> = {
	urgent: 0,
	high: 1,
	medium: 2,
	low: 3,
	none: 4,
};

const STATUS_CATEGORY_ORDER: Record<string, number> = {
	todo: 0,
	in_progress: 1,
	in_review: 2,
	done: 3,
	cancelled: 5,
};

export const CATEGORY_COLORS: Record<string, string> = {
	todo: "var(--status-todo)",
	in_progress: "var(--status-in-progress)",
	in_review: "var(--status-in-review)",
	done: "var(--status-done)",
	cancelled: "var(--status-cancelled)",
};

export const BOARD_COLUMNS: { category: string; label: string }[] = [
	{
		category: "todo",
		get label() {
			return t("shared.statusCategory.todo");
		},
	},
	{
		category: "in_progress",
		get label() {
			return t("shared.statusCategory.inProgress");
		},
	},
	{
		category: "in_review",
		get label() {
			return t("shared.statusCategory.inReview");
		},
	},
	{
		category: "done",
		get label() {
			return t("shared.statusCategory.done");
		},
	},
];

export function categoryColor(category: string | null): string {
	return category ? (CATEGORY_COLORS[category] ?? "var(--text-muted)") : "var(--text-muted)";
}

export function assigneeInitials(name: string): string {
	const parts = name.trim().split(/\s+/);
	if (parts.length >= 2) return localeUpper(parts[0][0] + parts[parts.length - 1][0]);
	return localeUpper(name.slice(0, 2));
}

// Multiple assignees (Dec 2026): one assignee is { id, name } as the API
// returns it in the `assignees` array on list/get/batch rows.
export interface AssigneeRef {
	id: string;
	name: string | null;
}

// The assignees for an issue, falling back to the legacy single-assignee
// fields when the row predates the assignees array.
export function issueAssignees(issue: {
	assignees?: AssigneeRef[];
	assignee_id: string | null;
	assignee_name: string | null;
}): AssigneeRef[] {
	if (issue.assignees !== undefined) return issue.assignees;
	return issue.assignee_id ? [{ id: issue.assignee_id, name: issue.assignee_name }] : [];
}

// All assignee names, comma-separated — for title tooltips listing the full set.
export function assigneeNames(assignees: readonly AssigneeRef[]): string {
	return assignees.map((a) => a.name ?? a.id).join(", ");
}

// Display label for a set of assignees: first name, plus a "+N" overflow when
// there are more. Empty set reads as "Unassigned" at the call site.
export function assigneeLabel(assignees: readonly AssigneeRef[]): string {
	if (assignees.length === 0) return t("common.unassigned");
	const first = assignees[0].name ?? assignees[0].id;
	if (assignees.length === 1) return first;
	return `${first} +${assignees.length - 1}`;
}

/**
 * Returns the best drop-target status ID for a given board column category.
 * For 'todo': prefers the first non-backlog status; falls back to any todo status.
 * For other categories: returns the first status in that category.
 */
export function getFirstStatusForCategory(
	statuses: readonly TaskStatus[],
	category: string
): TaskStatus | undefined {
	if (category === "todo") {
		return (
			statuses.find((s) => s.category === "todo" && s.key !== "backlog") ??
			statuses.find((s) => s.category === "todo")
		);
	}
	return statuses.find((s) => s.category === category);
}

/**
 * Returns issues to display in a board column.
 * Todo column excludes backlog issues (those belong to the Backlog view).
 */
export function getBoardColumnIssues(
	issues: readonly Issue[],
	category: string,
	statuses: readonly TaskStatus[]
): Issue[] {
	const reviewIds = new Set(statuses.filter((s) => s.is_review_step).map((s) => s.id));
	const isReview = (i: Issue) =>
		i.status_id !== null ? reviewIds.has(i.status_id) : i.status_key === "in_review";
	if (category === "in_review") return issues.filter(isReview);
	return issues.filter(
		(i) =>
			i.status_category === category &&
			!isReview(i) &&
			(category !== "todo" || i.status_key !== "backlog")
	);
}

/** Returns the status a card dropped on a board column should move to. */
export function getDropStatusForColumn(
	statuses: readonly TaskStatus[],
	category: string
): TaskStatus | undefined {
	if (category === "in_review") return statuses.find((s) => s.is_review_step);
	return getFirstStatusForCategory(statuses, category);
}

/** Returns issues for the Backlog view: todo category with backlog key. */
export function getBacklogIssues(issues: readonly Issue[]): Issue[] {
	return issues.filter((i) => i.status_category === "todo" && i.status_key === "backlog");
}

export interface BacklogSprint {
	id: string;
	number: number;
	name: string;
	status: string;
	startDate?: number | null;
	endDate?: number | null;
	projectId?: string;
	customFields?: import("./sprint/fields").SprintFieldValue[];
}

export interface SprintGroup {
	sprint: BacklogSprint;
	issues: Issue[];
}

export function groupIssuesBySprint(
	issues: readonly Issue[],
	sprints: readonly BacklogSprint[] | null
): { sprintGroups: SprintGroup[]; backlog: Issue[] } {
	if (sprints === null) return { sprintGroups: [], backlog: issues.filter((i) => !i.sprint_id) };
	const open = [
		...sprints.filter((s) => s.status === "active"),
		...sprints.filter((s) => s.status === "planned"),
	];
	const sprintGroups = open.map((sprint) => ({ sprint, issues: [] as Issue[] }));
	const byId = new Map(sprintGroups.map((g) => [g.sprint.id, g]));
	const backlog: Issue[] = [];
	for (const issue of issues) {
		const group = issue.sprint_id ? byId.get(issue.sprint_id) : undefined;
		(group ? group.issues : backlog).push(issue);
	}
	return { sprintGroups, backlog };
}

/** Applies multi-predicate filtering to an issue list (all predicates are AND-ed). */
export function filterIssues(
	issues: readonly Issue[],
	filterStatuses: readonly string[],
	filterPriorities: readonly string[],
	filterProject: string,
	filterType: string
): Issue[] {
	return issues
		.filter(
			(i) =>
				filterStatuses.length === 0 ||
				(i.status_id !== null && filterStatuses.includes(i.status_id))
		)
		.filter((i) => filterPriorities.length === 0 || filterPriorities.includes(i.priority))
		.filter((i) => !filterProject || i.project_key === filterProject)
		.filter((i) => !filterType || i.type_key === filterType);
}

function statusSortOrder(issue: Issue): number {
	// backlog issues: status_category=todo, status_key=backlog → order slot 4
	if (issue.status_key === "backlog") return 4;
	return STATUS_CATEGORY_ORDER[issue.status_category ?? ""] ?? 99;
}

const SORT_COMPARATORS: Record<Exclude<SortKey, "project">, (a: Issue, b: Issue) => number> = {
	rank: (a, b) => compareRanks(a.rank ?? "", b.rank ?? ""),
	number: (a, b) => a.number - b.number,
	priority: (a, b) => (PRIORITY_ORDER[a.priority] ?? 99) - (PRIORITY_ORDER[b.priority] ?? 99),
	updated: (a, b) => a.updated_at - b.updated_at,
	created_at: (a, b) => a.created_at - b.created_at,
	title: (a, b) => compareLocale(a.title, b.title),
	assignee: (a, b) => compareLocale(a.assignee_name ?? "", b.assignee_name ?? ""),
	status: (a, b) => statusSortOrder(a) - statusSortOrder(b),
};

/** Sort label for an issue's project: name, falling back to key, then "". */
export function projectSortName(issue: Issue): string {
	return issue.project_name ?? issue.project_key ?? "";
}

/** Sorts a copy of an issue list by the given SortKey. */
export function sortIssues(
	issues: readonly Issue[],
	sortBy: SortKey,
	sortDir: "asc" | "desc"
): Issue[] {
	// "project" is a composite sort, not a plain column: the project order is
	// always A–Z (so one project's tasks sit together in a stable order) and
	// the direction toggle only flips the Created order inside each project
	// (default desc = newest first, matching the Created default). Flipping
	// the project order with the toggle would scatter the groups Z–A.
	if (sortBy === "project") {
		return [...issues].sort((a, b) => {
			const byProject = compareLocale(projectSortName(a), projectSortName(b));
			if (byProject !== 0) return byProject;
			const byCreated = a.created_at - b.created_at;
			return sortDir === "asc" ? byCreated : -byCreated;
		});
	}
	const compare = SORT_COMPARATORS[sortBy];
	return [...issues].sort((a, b) => {
		const diff = compare ? compare(a, b) : 0;
		return sortDir === "asc" ? diff : -diff;
	});
}

export type RankTarget = { beforeId: string } | { afterId: string };

export function rankTarget(
	list: readonly Issue[],
	fromId: string,
	toId: string,
	sortDir: "asc" | "desc"
): RankTarget | null {
	const from = list.findIndex((i) => i.id === fromId);
	const to = list.findIndex((i) => i.id === toId);
	if (from < 0 || to < 0 || from === to) return null;
	return to < from === (sortDir === "asc") ? { beforeId: toId } : { afterId: toId };
}

/**
 * The optimistic key for a move, from the loaded slice of the order (the server places it
 * against the whole workspace and its key replaces this one). Undefined if the anchor isn't
 * loaded, or if the loaded keys don't leave a gap there (two equal keys): the server's key
 * then places the issue.
 */
export function localRank(
	issues: readonly Issue[],
	movedId: string,
	target: RankTarget
): string | undefined {
	const ordered = issues
		.filter((i): i is Issue & { rank: string } => i.id !== movedId && Boolean(i.rank))
		.sort((a, b) => compareRanks(a.rank, b.rank));
	const above = "beforeId" in target;
	const anchorId = above ? target.beforeId : target.afterId;
	const at = ordered.findIndex((i) => i.id === anchorId);
	if (at < 0) return undefined;
	const other = ordered[at + (above ? -1 : 1)]?.rank ?? null;
	return above
		? safeRankBetween(other, ordered[at].rank)
		: safeRankBetween(ordered[at].rank, other);
}

/** The optimistic key for a new issue: above everything loaded. */
export function topRank(issues: readonly Issue[]): string | undefined {
	const ranks = issues.flatMap((i) => (i.rank ? [i.rank] : [])).sort(compareRanks);
	return safeRankBetween(null, ranks[0] ?? null);
}

function safeRankBetween(lo: string | null, hi: string | null): string | undefined {
	try {
		return rankBetween(lo, hi);
	} catch {
		return undefined;
	}
}
