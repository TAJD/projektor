import { fireEvent, render, screen, within } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import type { Issue, TaskStatus } from "../board-utils";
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

function renderBacklog() {
	const changeStatus = vi.fn();
	const changeAssignees = vi.fn();
	const { container } = render(
		<BacklogView
			issues={[ISSUE]}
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
	const table = screen.getByRole("table");
	return { card, table, changeStatus, changeAssignees };
}

describe("BacklogView — editing from the row and the phone card", () => {
	it("moves a backlog issue out of Backlog from the phone card's status picker", () => {
		const { card, changeStatus } = renderBacklog();

		fireEvent.click(within(card).getByRole("combobox", { name: "Change status for issue PROJ-7" }));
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
