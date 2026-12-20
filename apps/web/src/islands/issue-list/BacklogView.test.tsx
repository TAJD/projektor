import { fireEvent, render, screen, within } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import type { BacklogSprint, Issue, TaskStatus } from "../board-utils";
import BacklogView from "./BacklogView";

const STATUSES: TaskStatus[] = [
	{ id: "st-backlog", key: "backlog", name: "Backlog", category: "todo", color: null },
	{ id: "st-todo", key: "todo", name: "Todo", category: "todo", color: null },
];

const ISSUE: Issue = {
	id: "i1",
	number: 7,
	title: "Parked idea",
	priority: "low",
	assignee_id: null,
	assignee_name: null,
	assignees: [],
	parent_id: null,
	project_key: "PROJ",
	project_name: "Projektor",
	type_key: null,
	type_name: null,
	status_id: "st-backlog",
	status_key: "backlog",
	status_name: "Backlog",
	status_category: "todo",
	sprint_id: null,
	updated_at: 1000,
	created_at: 1000,
};

function renderBacklog(issues: Issue[] = [ISSUE], sprints: BacklogSprint[] | null = []) {
	const changeStatus = vi.fn();
	const changeAssignees = vi.fn();
	const { container } = render(
		<BacklogView
			issues={issues}
			sprints={sprints}
			projectKey="PROJ"
			projects={[]}
			statuses={STATUSES}
			members={[{ id: "u1", name: "Ana", email: "ana@example.com" }]}
			updatingId={null}
			updatingPriorityId={null}
			changeStatus={changeStatus}
			changePriority={() => {}}
			changeAssignees={changeAssignees}
			sortBy="number"
			sortDir="asc"
			onSort={() => {}}
		/>
	);
	const card = container.querySelector(".max-sm\\:flex") as HTMLElement;
	const table = screen.queryByRole("table") as HTMLElement;
	return { card, table, changeStatus, changeAssignees };
}

describe("BacklogView — editing from the row and the phone card", () => {
	it("moves a backlog issue out of Backlog from the phone card's status picker", () => {
		const { card, changeStatus } = renderBacklog();

		fireEvent.click(
			within(card).getByRole("combobox", { name: /^Change status for issue PROJ-7(:|$)/ })
		);
		fireEvent.click(screen.getByRole("option", { name: "Todo" }));

		expect(changeStatus).toHaveBeenCalledWith("i1", "st-todo");
	});

	it("assigns from the phone card", () => {
		const { card, changeAssignees } = renderBacklog();

		fireEvent.click(
			within(card).getByRole("combobox", { name: "Change assignees for issue PROJ-7" })
		);
		fireEvent.click(screen.getByRole("option", { name: "Ana" }));

		expect(changeAssignees).toHaveBeenCalledWith("i1", [{ id: "u1", name: "Ana" }]);
	});

	it("assigns from the desktop row", () => {
		const { table, changeAssignees } = renderBacklog();

		fireEvent.click(
			within(table).getByRole("combobox", { name: "Change assignees for issue PROJ-7" })
		);
		fireEvent.click(screen.getByRole("option", { name: "Ana" }));

		expect(changeAssignees).toHaveBeenCalledWith("i1", [{ id: "u1", name: "Ana" }]);
	});
});

describe("BacklogView — sprint sections", () => {
	const ACTIVE: BacklogSprint = {
		id: "sp1",
		number: 1,
		name: "Sprint One",
		status: "active",
		startDate: null,
		endDate: null,
	};
	const DONE: BacklogSprint = { id: "sp2", number: 2, name: "Old Sprint", status: "completed" };
	const IN_SPRINT: Issue = {
		...ISSUE,
		id: "i2",
		number: 8,
		title: "Sprint work",
		sprint_id: "sp1",
		customFields: [{ key: "story_points", value: "5" } as never],
	};
	const IN_DONE: Issue = { ...ISSUE, id: "i3", number: 9, title: "Leftover", sprint_id: "sp2" };

	it("outside a project, shows no sprint sections, hides sprinted issues and says why", () => {
		renderBacklog([ISSUE, IN_SPRINT], null);

		expect(screen.queryByRole("region", { name: "Sprint One" })).toBeNull();
		expect(screen.queryByText("Sprint work")).toBeNull();
		expect(screen.getAllByText("Parked idea").length).toBeGreaterThan(0);
		expect(screen.getByTestId("backlog-pick-project")).toBeTruthy();
	});

	it("links a sprint's board by project key, sprint number and name (PROJ-1187)", () => {
		renderBacklog([ISSUE], [ACTIVE]);
		expect(screen.getByRole("link", { name: "Open board" }).getAttribute("href")).toBe(
			"/projects/PROJ/sprints/1/sprint-one"
		);
	});

	it("inside a project, shows no pick-a-project hint", () => {
		renderBacklog([ISSUE], [ACTIVE]);
		expect(screen.queryByTestId("backlog-pick-project")).toBeNull();
	});

	it("collapses sprint sections by default, keeping the count and points in the header", () => {
		renderBacklog([ISSUE, IN_SPRINT], [ACTIVE]);

		const toggle = screen.getByRole("button", { name: "Sprint One" });
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByText("Sprint work")).toBeNull();
		const section = screen.getByRole("region", { name: "Sprint One" });
		expect(within(section).getByText("1 issue")).toBeTruthy();
		expect(within(section).getByText("5 pts")).toBeTruthy();
	});

	it("expands a sprint section when its toggle is clicked", () => {
		renderBacklog([ISSUE, IN_SPRINT], [ACTIVE]);

		const toggle = screen.getByRole("button", { name: "Sprint One" });
		fireEvent.click(toggle);

		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getAllByText("Sprint work").length).toBeGreaterThan(0);
	});

	it("has no section for a completed sprint and lists its issues under Backlog", () => {
		renderBacklog([IN_DONE], [DONE]);

		expect(screen.queryByRole("button", { name: "Old Sprint" })).toBeNull();
		const backlog = screen.getByRole("region", { name: "Backlog" });
		expect(within(backlog).getAllByText("Leftover").length).toBeGreaterThan(0);
	});

	it("keeps a sprint's issue out of the Backlog section", () => {
		renderBacklog([ISSUE, IN_SPRINT], [ACTIVE]);
		fireEvent.click(screen.getByRole("button", { name: "Sprint One" }));

		const backlog = screen.getByRole("region", { name: "Backlog" });
		expect(within(backlog).queryByText("Sprint work")).toBeNull();
		expect(within(backlog).getAllByText("Parked idea").length).toBeGreaterThan(0);
	});

	it("shows the Backlog section expanded by default", () => {
		renderBacklog([ISSUE], [ACTIVE]);

		expect(screen.getByRole("button", { name: "Backlog" }).getAttribute("aria-expanded")).toBe(
			"true"
		);
		expect(screen.getAllByText("Parked idea").length).toBeGreaterThan(0);
	});

	it("shows the empty states for an empty sprint and an empty backlog", () => {
		renderBacklog([], [ACTIVE]);
		fireEvent.click(screen.getByRole("button", { name: "Sprint One" }));

		expect(screen.getByText("No issues in this sprint")).toBeTruthy();
		expect(screen.getByText("No issues in the backlog")).toBeTruthy();
	});
});
