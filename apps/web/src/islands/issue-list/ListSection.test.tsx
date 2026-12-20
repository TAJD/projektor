// ListSection — project colour tints the issue ref with the issue's project colour.
import { fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssigneeRef, Issue, TaskStatus } from "../board-utils";
import type { Member } from "../issue-detail-helpers";
import ListSection from "./ListSection";
import type { ProjectMeta } from "./types";

const STATUSES: TaskStatus[] = [
	{ id: "st-todo", key: "todo", name: "Todo", category: "todo", color: null },
	{ id: "st-doing", key: "in_progress", name: "Doing", category: "in_progress", color: null },
];

function makeIssue(overrides: Partial<Issue> = {}): Issue {
	return {
		id: "i1",
		number: 1,
		title: "Alpha issue",
		priority: "high",
		assignee_id: null,
		assignee_name: null,
		parent_id: null,
		project_id: "p1",
		project_key: "PROJ",
		project_name: "Projektor",
		type_key: null,
		type_name: null,
		status_id: "st-todo",
		status_key: "todo",
		status_name: "Todo",
		status_category: "todo",
		sprint_id: null,
		updated_at: 1000,
		created_at: 1000,
		...overrides,
	};
}

const MEMBERS: Member[] = [
	{ id: "u1", name: "Ana", email: "ana@example.com" },
	{ id: "u2", name: null, email: "ben@example.com" },
];

function renderList(
	issues: Issue[],
	projects: ProjectMeta[],
	{
		members = [],
		changeStatus = () => {},
		changeAssignees = () => {},
	}: {
		members?: Member[];
		changeStatus?: (issueId: string, statusId: string) => void;
		changeAssignees?: (issueId: string, assignees: AssigneeRef[]) => void;
	} = {}
) {
	render(
		<ListSection
			issues={issues}
			projects={projects}
			statuses={STATUSES}
			members={members}
			updatingId={null}
			updatingPriorityId={null}
			changeStatus={changeStatus}
			changePriority={() => {}}
			changeAssignees={changeAssignees}
			sortBy="number"
			sortDir="asc"
			onSort={() => {}}
			nextCursor={null}
			loadingMore={false}
			loadMore={() => {}}
		/>
	);
}

describe("ListSection — project colour", () => {
	it("tints a row's ref with its project's colour", () => {
		const projects: ProjectMeta[] = [
			{ id: "p1", key: "PROJ", name: "Projektor", description: null, color: "#0090ff" },
		];
		renderList([makeIssue()], projects);

		expect(screen.getByText("PROJ-1").style.color).toBe("rgb(0, 144, 255)");
	});

	it("leaves a row's ref untinted when its project has no colour", () => {
		const projects: ProjectMeta[] = [
			{ id: "p1", key: "PROJ", name: "Projektor", description: null, color: null },
		];
		renderList([makeIssue()], projects);

		expect(screen.getByText("PROJ-1").style.color).toBe("");
	});

	it("tints each row with its own project's colour", () => {
		const projects: ProjectMeta[] = [
			{ id: "p1", key: "PROJ", name: "Projektor", description: null, color: "#e5484d" },
			{ id: "p2", key: "OTHR", name: "Other", description: null, color: "#46a758" },
		];
		renderList(
			[
				makeIssue(),
				makeIssue({
					id: "i2",
					number: 2,
					title: "Beta issue",
					project_id: "p2",
					project_key: "OTHR",
					project_name: "Other",
				}),
			],
			projects
		);

		expect(screen.getByText("PROJ-1").style.color).toBe("rgb(229, 72, 77)");
		expect(screen.getByText("OTHR-2").style.color).toBe("rgb(70, 167, 88)");
	});
});

// Multiple assignees (Dec 2026): the assignee cell shows the first name +N,
// with the full set in the tooltip; an unassigned issue still shows "—".
describe("ListSection — multiple assignees", () => {
	const projects: ProjectMeta[] = [
		{ id: "p1", key: "PROJ", name: "Projektor", description: null, color: null },
	];

	it("renders first +N with the full set in the title", () => {
		renderList(
			[
				makeIssue({
					assignee_id: "u1",
					assignee_name: "Ana",
					assignees: [
						{ id: "u1", name: "Ana" },
						{ id: "u2", name: "Ben" },
					],
				}),
			],
			projects
		);
		const cell = screen.getByText("Ana +1");
		expect(cell.getAttribute("title")).toBe("Ana, Ben");
	});

	it("falls back to the legacy single-assignee fields when no array is present", () => {
		renderList([makeIssue({ assignee_id: "u1", assignee_name: "Ana" })], projects);
		expect(screen.getByText("Ana")).toBeTruthy();
	});

	it("shows a dash for an unassigned issue", () => {
		renderList([makeIssue({ assignees: [] })], projects);
		expect(screen.getByText("—")).toBeTruthy();
	});
});

describe("ListSection — editing assignees and status", () => {
	const projects: ProjectMeta[] = [];

	function stubPhoneWidth() {
		vi.stubGlobal(
			"matchMedia",
			vi.fn().mockImplementation((q: string) => ({
				matches: true,
				media: q,
				addEventListener: () => {},
				removeEventListener: () => {},
			}))
		);
	}
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("assigns a member from the desktop table's assignee picker", () => {
		const changeAssignees = vi.fn();
		renderList([makeIssue({ assignees: [] })], projects, { members: MEMBERS, changeAssignees });

		fireEvent.click(screen.getByRole("combobox", { name: "Change assignees for issue PROJ-1" }));
		fireEvent.click(screen.getByRole("option", { name: "ben@example.com" }));

		expect(changeAssignees).toHaveBeenCalledWith("i1", [{ id: "u2", name: "ben@example.com" }]);
	});

	it("keeps an assignee who is no longer a member selectable, so they can be removed", () => {
		const changeAssignees = vi.fn();
		renderList([makeIssue({ assignees: [{ id: "gone", name: "Former" }] })], projects, {
			members: MEMBERS,
			changeAssignees,
		});

		fireEvent.click(screen.getByRole("combobox", { name: "Change assignees for issue PROJ-1" }));
		fireEvent.click(screen.getByRole("option", { name: "Former" }));

		expect(changeAssignees).toHaveBeenCalledWith("i1", []);
	});

	it("gives phone-width cards a status picker and an assignee picker", () => {
		stubPhoneWidth();
		const changeStatus = vi.fn();
		const changeAssignees = vi.fn();
		renderList([makeIssue({ assignees: [{ id: "u1", name: "Ana" }] })], projects, {
			members: MEMBERS,
			changeStatus,
			changeAssignees,
		});

		expect(screen.queryByRole("table")).toBeNull();

		fireEvent.click(screen.getByRole("combobox", { name: /^Change status for issue PROJ-1(:|$)/ }));
		fireEvent.click(screen.getByRole("option", { name: "Doing" }));
		expect(changeStatus).toHaveBeenCalledWith("i1", "st-doing");

		const assignee = screen.getByRole("combobox", { name: "Change assignees for issue PROJ-1" });
		expect(assignee.textContent).toContain("Ana");
		fireEvent.click(assignee);
		fireEvent.click(screen.getByRole("option", { name: "Ana" }));
		expect(changeAssignees).toHaveBeenCalledWith("i1", []);
	});
});

describe("ListSection — tags", () => {
	const TAGS = [
		{ id: "t1", name: "bug", color: "#e5484d" },
		{ id: "t2", name: "frontend", color: "#0090ff" },
	];

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("shows a desktop row's tags as tinted chips in the title cell", () => {
		renderList([makeIssue({ tags: TAGS })], []);

		const chip = screen.getByText("bug");
		expect(chip.style.borderColor).toBe("rgb(229, 72, 77)");
		expect(chip.closest("td")).toBe(screen.getByText("Alpha issue").closest("td"));
		expect(screen.getByText("frontend")).toBeTruthy();
	});

	it("shows a phone-width card's tags under its title", () => {
		vi.stubGlobal(
			"matchMedia",
			vi.fn().mockImplementation((q: string) => ({
				matches: true,
				media: q,
				addEventListener: () => {},
				removeEventListener: () => {},
			}))
		);
		renderList([makeIssue({ tags: TAGS })], []);

		expect(screen.queryByRole("table")).toBeNull();
		expect(screen.getByText("bug").style.borderColor).toBe("rgb(229, 72, 77)");
		expect(screen.getByText("frontend")).toBeTruthy();
	});
});
