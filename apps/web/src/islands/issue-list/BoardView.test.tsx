// BoardView — mobile viewport tests (PROJ-417).
//
// BoardView disables HTML5 drag-and-drop below 640px (native DnD doesn't work
// on touch devices) by checking `window.innerWidth` directly in its drag
// handlers. This exercises that branch with the shared viewport helper,
// rather than relying on the `max-sm:` CSS classes alone.
import { act, fireEvent, render, screen } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import { MOBILE_WIDTH, setViewportWidth } from "../../test/viewport";
import type { Issue, TaskStatus } from "../board-utils";
import BoardView from "./BoardView";

const TODO_ISSUE: Issue = {
	id: "i1",
	number: 1,
	title: "Move me",
	priority: "high",
	assignee_id: null,
	assignee_name: null,
	parent_id: null,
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
};

const STATUSES: TaskStatus[] = [
	{ id: "st-todo", key: "todo", name: "Todo", category: "todo", color: null },
	{
		id: "st-in-progress",
		key: "in_progress",
		name: "In Progress",
		category: "in_progress",
		color: null,
	},
];

const NO_ASSIGNEES = { members: [], changeAssignees: () => {} };

function fakeDataTransfer() {
	const store = new Map<string, string>();
	return {
		setData: (type: string, val: string) => store.set(type, val),
		getData: (type: string) => store.get(type) ?? "",
	};
}

function dragStartCard() {
	const card = screen.getByText("Move me").closest("a") as HTMLElement;
	const dataTransfer = fakeDataTransfer();
	fireEvent.dragStart(card, { dataTransfer });
	return dataTransfer;
}

function dropOnInProgress(dataTransfer: ReturnType<typeof fakeDataTransfer>) {
	const inProgressColumn = screen.getByRole("region", { name: "In Progress column" });
	fireEvent.drop(inProgressColumn, { dataTransfer });
}

describe("BoardView — mobile viewport", () => {
	it("blocks drag-and-drop status changes below 640px", () => {
		const changeStatus = vi.fn();
		setViewportWidth(MOBILE_WIDTH);
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[TODO_ISSUE]}
				projects={[]}
				statuses={STATUSES}
				changeStatus={changeStatus}
			/>
		);

		const dataTransfer = dragStartCard();
		dropOnInProgress(dataTransfer);

		expect(changeStatus).not.toHaveBeenCalled();
	});

	it("allows drag-and-drop status changes at desktop widths", () => {
		const changeStatus = vi.fn();
		setViewportWidth(1024);
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[TODO_ISSUE]}
				projects={[]}
				statuses={STATUSES}
				changeStatus={changeStatus}
			/>
		);

		const dataTransfer = dragStartCard();
		dropOnInProgress(dataTransfer);

		expect(changeStatus).toHaveBeenCalledWith("i1", "st-in-progress");
	});

	it("blocks the drop itself below 640px, even with data already set", () => {
		// onDragStart already blocks setData below 640px, so the desktop/mobile
		// tests above can't tell whether the drop handler's own width guard does
		// anything. Seed dataTransfer at desktop width, then drop at mobile width
		// to isolate that guard.
		const changeStatus = vi.fn();
		setViewportWidth(1024);
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[TODO_ISSUE]}
				projects={[]}
				statuses={STATUSES}
				changeStatus={changeStatus}
			/>
		);

		const dataTransfer = dragStartCard();

		setViewportWidth(MOBILE_WIDTH);
		dropOnInProgress(dataTransfer);

		expect(changeStatus).not.toHaveBeenCalled();
	});
});

describe("BoardView — mobile status menu (PROJ-416)", () => {
	it("renders a tap-to-open status menu on each card", () => {
		const changeStatus = vi.fn();
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[TODO_ISSUE]}
				projects={[]}
				statuses={STATUSES}
				changeStatus={changeStatus}
			/>
		);
		expect(
			screen.getByRole("combobox", { name: /^Change status for issue PROJ-1(:|$)/ })
		).toBeTruthy();
	});

	it("changes status when a different option is chosen from the menu", () => {
		const changeStatus = vi.fn();
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[TODO_ISSUE]}
				projects={[]}
				statuses={STATUSES}
				changeStatus={changeStatus}
			/>
		);

		fireEvent.click(screen.getByRole("combobox", { name: /^Change status for issue PROJ-1(:|$)/ }));
		fireEvent.click(screen.getByRole("option", { name: "In Progress" }));

		expect(changeStatus).toHaveBeenCalledWith("i1", "st-in-progress");
	});

	it("renders the status menu outside the card's link, not nested inside it", () => {
		// The whole card body is a draggable <a> (desktop DnD target); nesting an
		// interactive Select inside it would be invalid HTML (no interactive
		// descendants in an <a>) and would risk taps on the menu also triggering
		// navigation. The status menu must be a sibling of the <a>, not a child.
		const changeStatus = vi.fn();
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[TODO_ISSUE]}
				projects={[]}
				statuses={STATUSES}
				changeStatus={changeStatus}
			/>
		);

		const link = screen.getByText("Move me").closest("a") as HTMLElement;
		const trigger = screen.getByRole("combobox", { name: /^Change status for issue PROJ-1(:|$)/ });

		expect(link.contains(trigger)).toBe(false);
	});
});

describe("BoardView — fills the viewport (PROJ-1083)", () => {
	const row = () =>
		screen.getByRole("region", { name: "Todo column" }).parentElement as HTMLElement;

	it("sizes the column row to the viewport below it at desktop widths", () => {
		setViewportWidth(1440);
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[TODO_ISSUE]}
				projects={[]}
				statuses={STATUSES}
				changeStatus={() => {}}
			/>
		);
		expect(row().style.height).toContain("100dvh");
	});

	it("leaves the stacked mobile layout at its natural height", () => {
		setViewportWidth(1440);
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[TODO_ISSUE]}
				projects={[]}
				statuses={STATUSES}
				changeStatus={() => {}}
			/>
		);
		act(() => setViewportWidth(MOBILE_WIDTH));
		expect(row().style.height).toBe("");
	});
});

// Backlog issues have no board column; the board says so instead of showing a count
// over four empty columns.
describe("BoardView — backlog note", () => {
	const BACKLOG_ISSUE: Issue = { ...TODO_ISSUE, id: "b1", title: "Parked", status_key: "backlog" };

	it("says how many backlog issues aren't shown and links to the Backlog view", () => {
		const onShowBacklog = vi.fn();
		render(
			<BoardView
				{...NO_ASSIGNEES}
				projects={[]}
				issues={[TODO_ISSUE, BACKLOG_ISSUE, { ...BACKLOG_ISSUE, id: "b2" }]}
				statuses={STATUSES}
				changeStatus={() => {}}
				onShowBacklog={onShowBacklog}
			/>
		);
		expect(screen.getByTestId("board-backlog-note").textContent).toContain(
			"2 issues in Backlog aren't shown on the board"
		);
		fireEvent.click(screen.getByRole("button", { name: "View backlog" }));
		expect(onShowBacklog).toHaveBeenCalled();
	});

	it("shows nothing when there are no backlog issues", () => {
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[TODO_ISSUE]}
				projects={[]}
				statuses={STATUSES}
				changeStatus={() => {}}
			/>
		);
		expect(screen.queryByTestId("board-backlog-note")).toBeNull();
	});
});

describe("BoardView — In Review column", () => {
	const REVIEW_STATUSES: TaskStatus[] = [
		...STATUSES,
		{
			id: "st-review",
			key: "in_review",
			name: "In Review",
			category: "in_progress",
			color: null,
			is_review_step: 1,
		},
	];

	it("drops onto the review-step status", () => {
		const changeStatus = vi.fn();
		setViewportWidth(1024);
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[TODO_ISSUE]}
				projects={[]}
				statuses={REVIEW_STATUSES}
				changeStatus={changeStatus}
			/>
		);

		const dataTransfer = dragStartCard();
		fireEvent.drop(screen.getByRole("region", { name: "In Review column" }), { dataTransfer });

		expect(changeStatus).toHaveBeenCalledWith("i1", "st-review");
	});
});

describe("BoardView — Done column window (PROJ-1114)", () => {
	it("notes the 14 day window and links to all done issues", () => {
		const onShowDone = vi.fn();
		render(
			<BoardView
				{...NO_ASSIGNEES}
				projects={[]}
				issues={[TODO_ISSUE]}
				statuses={STATUSES}
				changeStatus={vi.fn()}
				onShowDone={onShowDone}
			/>
		);

		const done = screen.getByRole("region", { name: "Done column" });
		expect(done.textContent).toContain("Last 14 days");
		fireEvent.click(screen.getByRole("button", { name: "View all done" }));
		expect(onShowDone).toHaveBeenCalledTimes(1);
	});

	it("shows the note without a link when no handler is given", () => {
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[TODO_ISSUE]}
				projects={[]}
				statuses={STATUSES}
				changeStatus={vi.fn()}
			/>
		);

		expect(screen.getByTestId("board-done-note").textContent).toContain("Last 14 days");
		expect(screen.queryByRole("button", { name: "View all done" })).toBeNull();
	});
});

describe("BoardView — project colour", () => {
	it("tints a card's ref with its project's colour", () => {
		const projects = [
			{ id: "p1", key: "PROJ", name: "Projektor", description: null, color: "#e5484d" },
		];
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[{ ...TODO_ISSUE, project_id: "p1" }]}
				projects={projects}
				statuses={STATUSES}
				changeStatus={vi.fn()}
			/>
		);

		expect(screen.getByText("PROJ-1").style.color).toBe("rgb(229, 72, 77)");
	});

	it("leaves a card's ref untinted when its project has no colour", () => {
		const projects = [{ id: "p1", key: "PROJ", name: "Projektor", description: null, color: null }];
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[{ ...TODO_ISSUE, project_id: "p1" }]}
				projects={projects}
				statuses={STATUSES}
				changeStatus={vi.fn()}
			/>
		);

		expect(screen.getByText("PROJ-1").style.color).toBe("");
	});
});

// Multiple assignees (Dec 2026): a board card shows the first assignee's
// initials avatar plus a +N for the rest, with the full set in the tooltip.
describe("BoardView — multiple assignees", () => {
	it("renders the first assignee's avatar with a +N overflow", () => {
		const changeStatus = vi.fn();
		setViewportWidth(1024);
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[
					{
						...TODO_ISSUE,
						assignee_id: "u1",
						assignee_name: "Ana",
						assignees: [
							{ id: "u1", name: "Ana" },
							{ id: "u2", name: "Ben" },
						],
					},
				]}
				projects={[]}
				statuses={STATUSES}
				changeStatus={changeStatus}
			/>
		);
		expect(screen.getByText("AN")).toBeTruthy();
		expect(screen.getByText("+1")).toBeTruthy();
		const badge = screen.getByText("AN").closest("span[title]");
		expect(badge?.getAttribute("title")).toBe("Ana, Ben");
	});

	it("renders no avatar for an unassigned issue", () => {
		const changeStatus = vi.fn();
		setViewportWidth(1024);
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[{ ...TODO_ISSUE, assignees: [] }]}
				projects={[]}
				statuses={STATUSES}
				changeStatus={changeStatus}
			/>
		);
		expect(screen.queryByText("AN")).toBeNull();
		expect(screen.queryByText("+1")).toBeNull();
	});
});

describe("BoardView — phone-width card controls", () => {
	it("gives each card an assignee picker beside its status picker", () => {
		const changeAssignees = vi.fn();
		setViewportWidth(MOBILE_WIDTH);
		render(
			<BoardView
				issues={[{ ...TODO_ISSUE, assignees: [] }]}
				projects={[]}
				statuses={STATUSES}
				members={[{ id: "u1", name: "Ana", email: "ana@example.com" }]}
				changeStatus={vi.fn()}
				changeAssignees={changeAssignees}
			/>
		);

		const status = screen.getByRole("combobox", { name: /^Change status for issue PROJ-1(:|$)/ });
		const assignee = screen.getByRole("combobox", { name: "Change assignees for issue PROJ-1" });
		expect(status.closest("a")).toBeNull();
		expect(assignee.closest("a")).toBeNull();

		fireEvent.click(assignee);
		fireEvent.click(screen.getByRole("option", { name: "Ana" }));
		expect(changeAssignees).toHaveBeenCalledWith("i1", [{ id: "u1", name: "Ana" }]);
	});

	it("hides the read-only avatar at phone width, where the picker names the assignee", () => {
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[{ ...TODO_ISSUE, assignees: [{ id: "u1", name: "Ana" }] }]}
				projects={[]}
				statuses={STATUSES}
				changeStatus={vi.fn()}
			/>
		);
		const avatar = screen.getByText("AN").closest("span[title]");
		expect(avatar?.className).toContain("max-sm:hidden");
	});
});

describe("BoardView — tags", () => {
	const TAGS = ["bug", "frontend", "api", "payments", "urgent"].map((name, i) => ({
		id: `t${i}`,
		name,
		color: "#0090ff",
	}));

	it("shows at most three tag chips on a card and counts the rest", () => {
		render(
			<BoardView
				{...NO_ASSIGNEES}
				issues={[{ ...TODO_ISSUE, tags: TAGS }]}
				projects={[]}
				statuses={STATUSES}
				changeStatus={vi.fn()}
			/>
		);

		expect(screen.getByText("bug").style.borderColor).toBe("rgb(0, 144, 255)");
		expect(screen.getByText("frontend")).toBeTruthy();
		expect(screen.getByText("api")).toBeTruthy();
		expect(screen.queryByText("payments")).toBeNull();
		expect(screen.getByText("+2").getAttribute("title")).toBe("payments, urgent");
	});
});
