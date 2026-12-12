// ListSection — project colour tints the issue ref with the issue's project colour.
import { render, screen } from "@testing-library/preact";
import { describe, expect, it } from "vitest";
import type { Issue, TaskStatus } from "../board-utils";
import ListSection from "./ListSection";
import type { ProjectMeta } from "./types";

const STATUSES: TaskStatus[] = [
	{ id: "st-todo", key: "todo", name: "Todo", category: "todo", color: null },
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

function renderList(issues: Issue[], projects: ProjectMeta[]) {
	render(
		<ListSection
			issues={issues}
			projects={projects}
			statuses={STATUSES}
			updatingId={null}
			updatingPriorityId={null}
			changeStatus={() => {}}
			changePriority={() => {}}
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
