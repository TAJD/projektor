import { describe, expect, it } from "vitest";
import {
	assigneeInitials,
	assigneeLabel,
	assigneeNames,
	BOARD_COLUMNS,
	CATEGORY_COLORS,
	categoryColor,
	getBacklogIssues,
	getBoardColumnIssues,
	getDropStatusForColumn,
	getFirstStatusForCategory,
	groupIssuesBySprint,
	type Issue,
	issueAssignees,
	projectSortName,
	sortIssues,
	type TaskStatus,
} from "./board-utils";

// ─── Fixtures ────────────────────────────────────────────────────────────────

function makeStatus(overrides: Partial<TaskStatus> = {}): TaskStatus {
	return {
		id: "status-1",
		key: "todo",
		name: "To Do",
		category: "todo",
		color: null,
		...overrides,
	};
}

function makeIssue(overrides: Partial<Issue> = {}): Issue {
	return {
		id: "issue-1",
		number: 1,
		title: "Test issue",
		priority: "medium",
		assignee_id: null,
		assignee_name: null,
		parent_id: null,
		project_key: "PROJ",
		project_name: "Project",
		type_key: null,
		type_name: null,
		status_id: "status-1",
		status_key: "todo",
		status_name: "To Do",
		status_category: "todo",
		sprint_id: null,
		updated_at: 1000,
		created_at: 1000,
		...overrides,
	};
}

// ─── assigneeInitials ─────────────────────────────────────────────────────────

describe("assigneeInitials", () => {
	it("returns first + last initials for a two-word name", () => {
		expect(assigneeInitials("John Doe")).toBe("JD");
	});

	it("returns first + last initials for a three-word name", () => {
		expect(assigneeInitials("Mary Jane Watson")).toBe("MW");
	});

	it("returns first two chars for a single-word name", () => {
		expect(assigneeInitials("Alice")).toBe("AL");
	});

	it("uppercases the result", () => {
		expect(assigneeInitials("jane doe")).toBe("JD");
	});

	it("handles extra whitespace between words", () => {
		expect(assigneeInitials("  John   Doe  ")).toBe("JD");
	});

	it("returns two chars for a two-char name", () => {
		expect(assigneeInitials("Jo")).toBe("JO");
	});
});

// ─── categoryColor ────────────────────────────────────────────────────────────

describe("categoryColor", () => {
	it("returns the mapped color for known categories", () => {
		expect(categoryColor("todo")).toBe(CATEGORY_COLORS.todo);
		expect(categoryColor("in_progress")).toBe(CATEGORY_COLORS.in_progress);
		expect(categoryColor("in_review")).toBe(CATEGORY_COLORS.in_review);
		expect(categoryColor("done")).toBe(CATEGORY_COLORS.done);
		expect(categoryColor("cancelled")).toBe(CATEGORY_COLORS.cancelled);
	});

	it("returns var(--text-muted) for an unknown category string", () => {
		expect(categoryColor("unknown")).toBe("var(--text-muted)");
	});

	it("returns var(--text-muted) for null", () => {
		expect(categoryColor(null)).toBe("var(--text-muted)");
	});
});

// ─── BOARD_COLUMNS ────────────────────────────────────────────────────────────

describe("BOARD_COLUMNS", () => {
	it("contains exactly four columns", () => {
		expect(BOARD_COLUMNS).toHaveLength(4);
	});

	it("covers the four active categories", () => {
		const cats = BOARD_COLUMNS.map((c) => c.category);
		expect(cats).toContain("todo");
		expect(cats).toContain("in_progress");
		expect(cats).toContain("in_review");
		expect(cats).toContain("done");
	});

	it("does not include cancelled or backlog columns", () => {
		const cats = BOARD_COLUMNS.map((c) => c.category);
		expect(cats).not.toContain("cancelled");
		expect(cats).not.toContain("backlog");
	});
});

// ─── getFirstStatusForCategory ───────────────────────────────────────────────

describe("getFirstStatusForCategory", () => {
	const statuses: TaskStatus[] = [
		makeStatus({ id: "s-backlog", key: "backlog", name: "Backlog", category: "todo" }),
		makeStatus({ id: "s-todo", key: "todo", name: "To Do", category: "todo" }),
		makeStatus({ id: "s-ip", key: "in_progress", name: "In Progress", category: "in_progress" }),
		makeStatus({ id: "s-done", key: "done", name: "Done", category: "done" }),
	];

	it("skips backlog and returns the first non-backlog todo status", () => {
		const result = getFirstStatusForCategory(statuses, "todo");
		expect(result?.id).toBe("s-todo");
	});

	it("falls back to backlog if it is the only todo status", () => {
		const onlyBacklog = [makeStatus({ id: "s-backlog", key: "backlog", category: "todo" })];
		const result = getFirstStatusForCategory(onlyBacklog, "todo");
		expect(result?.id).toBe("s-backlog");
	});

	it("returns the first status for non-todo categories", () => {
		expect(getFirstStatusForCategory(statuses, "in_progress")?.id).toBe("s-ip");
		expect(getFirstStatusForCategory(statuses, "done")?.id).toBe("s-done");
	});

	it("returns undefined for a category with no statuses", () => {
		expect(getFirstStatusForCategory(statuses, "in_review")).toBeUndefined();
	});

	it("returns undefined for an empty statuses array", () => {
		expect(getFirstStatusForCategory([], "todo")).toBeUndefined();
	});
});

// ─── getBoardColumnIssues ─────────────────────────────────────────────────────

describe("getBoardColumnIssues", () => {
	const issues: Issue[] = [
		makeIssue({ id: "i1", status_category: "todo", status_key: "backlog" }),
		makeIssue({ id: "i2", status_category: "todo", status_key: "todo" }),
		makeIssue({ id: "i3", status_category: "in_progress", status_key: "in_progress" }),
		makeIssue({ id: "i4", status_category: "in_review", status_key: "in_review" }),
		makeIssue({ id: "i5", status_category: "done", status_key: "done" }),
		makeIssue({ id: "i6", status_category: "cancelled", status_key: "cancelled" }),
	];

	it("returns non-backlog todo issues for the todo column", () => {
		const result = getBoardColumnIssues(issues, "todo", []);
		expect(result.map((i) => i.id)).toEqual(["i2"]);
	});

	it("excludes backlog issues from the todo column", () => {
		const result = getBoardColumnIssues(issues, "todo", []);
		expect(result.find((i) => i.status_key === "backlog")).toBeUndefined();
	});

	it("returns all in_progress issues", () => {
		expect(getBoardColumnIssues(issues, "in_progress", []).map((i) => i.id)).toEqual(["i3"]);
	});

	it("returns all done issues", () => {
		expect(getBoardColumnIssues(issues, "done", []).map((i) => i.id)).toEqual(["i5"]);
	});

	it("does NOT exclude backlog-keyed issues from non-todo columns", () => {
		// Odd data, but the function should only gate on (category=todo & key=backlog)
		const oddIssue = makeIssue({
			id: "odd",
			status_category: "in_progress",
			status_key: "backlog",
		});
		expect(getBoardColumnIssues([oddIssue], "in_progress", []).map((i) => i.id)).toEqual(["odd"]);
	});

	it("returns empty array when no issues match the column category", () => {
		// No issue in the fixture has category 'archived'
		expect(getBoardColumnIssues(issues, "archived", [])).toEqual([]);
	});

	it("returns empty array for an empty input", () => {
		expect(getBoardColumnIssues([], "todo", [])).toEqual([]);
	});
});

const SEEDED_STATUSES: TaskStatus[] = [
	makeStatus({ id: "s-backlog", key: "backlog", name: "Backlog", category: "todo" }),
	makeStatus({ id: "s-todo", key: "todo", name: "Todo", category: "todo" }),
	makeStatus({ id: "s-ip", key: "in_progress", name: "In Progress", category: "in_progress" }),
	makeStatus({
		id: "s-review",
		key: "in_review",
		name: "In Review",
		category: "in_progress",
		is_review_step: 1,
	}),
	makeStatus({ id: "s-done", key: "done", name: "Done", category: "done" }),
	makeStatus({ id: "s-cancelled", key: "cancelled", name: "Cancelled", category: "cancelled" }),
];

describe("review-step board column", () => {
	const inProgress = makeIssue({
		id: "ip",
		status_id: "s-ip",
		status_key: "in_progress",
		status_category: "in_progress",
	});
	const inReview = makeIssue({
		id: "rev",
		status_id: "s-review",
		status_key: "in_review",
		status_category: "in_progress",
	});

	it("puts an issue in the review-step status only in the In Review column", () => {
		const issues = [inProgress, inReview];
		const ids = (cat: string) =>
			getBoardColumnIssues(issues, cat, SEEDED_STATUSES).map((i) => i.id);
		expect(ids("in_review")).toEqual(["rev"]);
		expect(ids("in_progress")).toEqual(["ip"]);
		expect(ids("todo")).toEqual([]);
		expect(ids("done")).toEqual([]);
	});

	it("falls back to the status key when the issue has no status_id", () => {
		const legacy = makeIssue({
			id: "legacy",
			status_id: null,
			status_key: "in_review",
			status_category: "in_progress",
		});
		expect(getBoardColumnIssues([legacy], "in_review", SEEDED_STATUSES).map((i) => i.id)).toEqual([
			"legacy",
		]);
		expect(getBoardColumnIssues([legacy], "in_progress", SEEDED_STATUSES)).toEqual([]);
	});

	it("leaves In Review empty when no status is a review step", () => {
		const noReview = SEEDED_STATUSES.filter((s) => !s.is_review_step);
		expect(getBoardColumnIssues([inProgress], "in_review", noReview)).toEqual([]);
		expect(getDropStatusForColumn(noReview, "in_review")).toBeUndefined();
	});

	it("drops on In Review onto the first review-step status", () => {
		expect(getDropStatusForColumn(SEEDED_STATUSES, "in_review")?.id).toBe("s-review");
	});

	it("drops on other columns onto the first status of that category", () => {
		expect(getDropStatusForColumn(SEEDED_STATUSES, "in_progress")?.id).toBe("s-ip");
		expect(getDropStatusForColumn(SEEDED_STATUSES, "todo")?.id).toBe("s-todo");
	});
});

// ─── getBacklogIssues ─────────────────────────────────────────────────────────

describe("getBacklogIssues", () => {
	const issues: Issue[] = [
		makeIssue({ id: "i1", status_category: "todo", status_key: "backlog" }),
		makeIssue({ id: "i2", status_category: "todo", status_key: "todo" }),
		makeIssue({ id: "i3", status_category: "in_progress", status_key: "in_progress" }),
		makeIssue({ id: "i4", status_category: "done", status_key: "done" }),
	];

	it("returns only issues with category=todo and key=backlog", () => {
		expect(getBacklogIssues(issues).map((i) => i.id)).toEqual(["i1"]);
	});

	it("does not include todo issues with a different key", () => {
		const result = getBacklogIssues(issues);
		expect(result.find((i) => i.status_key === "todo")).toBeUndefined();
	});

	it("does not include non-todo issues even if their key is backlog", () => {
		const odd = makeIssue({ id: "odd", status_category: "in_progress", status_key: "backlog" });
		expect(getBacklogIssues([odd])).toEqual([]);
	});

	it("returns empty array when no backlog issues exist", () => {
		expect(getBacklogIssues([makeIssue({ status_key: "todo" })])).toEqual([]);
	});

	it("returns empty array for empty input", () => {
		expect(getBacklogIssues([])).toEqual([]);
	});
});

// ─── Multiple assignees (Dec 2026) ────────────────────────────────────────────

describe("issueAssignees", () => {
	it("returns the assignees array when present, in order", () => {
		const issue = makeIssue({
			assignee_id: "u1",
			assignee_name: "Ana",
			assignees: [
				{ id: "u1", name: "Ana" },
				{ id: "u2", name: "Ben" },
			],
		});
		expect(issueAssignees(issue)).toEqual([
			{ id: "u1", name: "Ana" },
			{ id: "u2", name: "Ben" },
		]);
	});

	it("falls back to the legacy single-assignee fields when no array is present", () => {
		expect(issueAssignees(makeIssue({ assignee_id: "u1", assignee_name: "Ana" }))).toEqual([
			{ id: "u1", name: "Ana" },
		]);
		expect(issueAssignees(makeIssue())).toEqual([]);
	});
});

describe("assigneeLabel / assigneeNames", () => {
	const two = [
		{ id: "u1", name: "Ana" },
		{ id: "u2", name: "Ben" },
	];
	const three = [...two, { id: "u3", name: null }];

	it("labels one assignee by name and several as first +N", () => {
		expect(assigneeLabel([])).toBe("Unassigned");
		expect(assigneeLabel([{ id: "u1", name: "Ana" }])).toBe("Ana");
		expect(assigneeLabel(two)).toBe("Ana +1");
		expect(assigneeLabel(three)).toBe("Ana +2");
	});

	it("falls back to the id when a name is missing", () => {
		expect(assigneeLabel([{ id: "u3", name: null }])).toBe("u3");
		expect(assigneeNames(three)).toBe("Ana, Ben, u3");
	});
});

// ─── sortIssues — project (Dec 2026: "Sort: Project" in All Projects) ───────

describe("sortIssues — project", () => {
	const mixed: Issue[] = [
		makeIssue({ id: "n2", project_key: "NERO", project_name: "Nero Squads Game", created_at: 200 }),
		makeIssue({ id: "a1", project_key: "ATLAS", project_name: "Atlas - STK", created_at: 100 }),
		makeIssue({ id: "n1", project_key: "NERO", project_name: "Nero Squads Game", created_at: 300 }),
		makeIssue({ id: "a2", project_key: "ATLAS", project_name: "Atlas - STK", created_at: 400 }),
		makeIssue({ id: "l1", project_key: "LBFIN", project_name: "LB finance", created_at: 500 }),
	];

	it("groups one project's issues together, projects A–Z by name", () => {
		expect(sortIssues(mixed, "project", "desc").map((i) => i.id)).toEqual([
			"a2",
			"a1",
			"l1",
			"n1",
			"n2",
		]);
	});

	it("orders by Created (newest first) inside each project under the default desc", () => {
		const sorted = sortIssues(mixed, "project", "desc");
		expect(sorted.filter((i) => i.project_key === "ATLAS").map((i) => i.id)).toEqual(["a2", "a1"]);
		expect(sorted.filter((i) => i.project_key === "NERO").map((i) => i.id)).toEqual(["n1", "n2"]);
	});

	it("keeps the project order A–Z when the direction flips, only Created flips", () => {
		expect(sortIssues(mixed, "project", "asc").map((i) => i.id)).toEqual([
			"a1",
			"a2",
			"l1",
			"n2",
			"n1",
		]);
	});

	it("keeps one project's cards together inside each board column", () => {
		const issues: Issue[] = [
			makeIssue({
				id: "n-todo",
				project_key: "NERO",
				project_name: "Nero Squads Game",
				status_category: "todo",
				status_key: "todo",
				created_at: 100,
			}),
			makeIssue({
				id: "a-todo",
				project_key: "ATLAS",
				project_name: "Atlas - STK",
				status_category: "todo",
				status_key: "todo",
				created_at: 200,
			}),
			makeIssue({
				id: "n-ip",
				project_key: "NERO",
				project_name: "Nero Squads Game",
				status_category: "in_progress",
				status_key: "in_progress",
				created_at: 300,
			}),
			makeIssue({
				id: "a-ip",
				project_key: "ATLAS",
				project_name: "Atlas - STK",
				status_category: "in_progress",
				status_key: "in_progress",
				created_at: 400,
			}),
			makeIssue({
				id: "a-ip2",
				project_key: "ATLAS",
				project_name: "Atlas - STK",
				status_category: "in_progress",
				status_key: "in_progress",
				created_at: 500,
			}),
		];
		const sorted = sortIssues(issues, "project", "desc");
		expect(getBoardColumnIssues(sorted, "todo", []).map((i) => i.id)).toEqual(["a-todo", "n-todo"]);
		expect(getBoardColumnIssues(sorted, "in_progress", []).map((i) => i.id)).toEqual([
			"a-ip2",
			"a-ip",
			"n-ip",
		]);
	});

	it("leaves the default Created sort unchanged", () => {
		expect(sortIssues(mixed, "created_at", "desc").map((i) => i.id)).toEqual([
			"l1",
			"a2",
			"n1",
			"n2",
			"a1",
		]);
	});

	it("falls back to the project key when the name is missing, and '' sorts first", () => {
		expect(projectSortName(makeIssue({ project_name: null, project_key: "ATLAS" }))).toBe("ATLAS");
		expect(projectSortName(makeIssue({ project_name: null, project_key: null }))).toBe("");
		const issues = [
			makeIssue({ id: "named", project_key: "ZZZ", project_name: "Zulu", created_at: 1 }),
			makeIssue({ id: "keyed", project_key: "AAA", project_name: null, created_at: 2 }),
			makeIssue({ id: "blank", project_key: null, project_name: null, created_at: 3 }),
		];
		expect(sortIssues(issues, "project", "desc").map((i) => i.id)).toEqual([
			"blank",
			"keyed",
			"named",
		]);
	});
});

describe("groupIssuesBySprint", () => {
	it("without a project's sprints, keeps only unsprinted issues and makes no sprint groups", () => {
		const { sprintGroups, backlog } = groupIssuesBySprint(
			[makeIssue({ id: "a", sprint_id: "sp-x" }), makeIssue({ id: "b", sprint_id: null })],
			null
		);
		expect(sprintGroups).toEqual([]);
		expect(backlog.map((i) => i.id)).toEqual(["b"]);
	});

	const planned = { id: "sp-planned", number: 1, name: "Planned", status: "planned" };
	const active = { id: "sp-active", number: 2, name: "Active", status: "active" };
	const done = { id: "sp-done", number: 3, name: "Done", status: "completed" };

	it("lists active sprints before planned ones and keeps issue order", () => {
		const issues = [
			makeIssue({ id: "a", sprint_id: "sp-planned" }),
			makeIssue({ id: "b", sprint_id: "sp-active" }),
			makeIssue({ id: "c", sprint_id: "sp-planned" }),
		];
		const { sprintGroups } = groupIssuesBySprint(issues, [planned, active]);
		expect(sprintGroups.map((g) => g.sprint.id)).toEqual(["sp-active", "sp-planned"]);
		expect(sprintGroups[1].issues.map((i) => i.id)).toEqual(["a", "c"]);
	});

	it("drops completed sprints and sends their issues to the backlog", () => {
		const { sprintGroups, backlog } = groupIssuesBySprint(
			[makeIssue({ id: "a", sprint_id: "sp-done" })],
			[done, active]
		);
		expect(sprintGroups.map((g) => g.sprint.id)).toEqual(["sp-active"]);
		expect(backlog.map((i) => i.id)).toEqual(["a"]);
	});

	it("sends issues with no sprint or an unknown sprint to the backlog", () => {
		const { backlog } = groupIssuesBySprint(
			[makeIssue({ id: "a", sprint_id: null }), makeIssue({ id: "b", sprint_id: "nope" })],
			[active]
		);
		expect(backlog.map((i) => i.id)).toEqual(["a", "b"]);
	});

	it("keeps an open sprint with no issues", () => {
		const { sprintGroups } = groupIssuesBySprint([], [planned]);
		expect(sprintGroups).toEqual([{ sprint: planned, issues: [] }]);
	});
});
