// PROJ-566 / CD-294: the Description caption must not *wrap* the markdown editor.
// A <label> with no `for` binds to its first labelable descendant, which inside
// MarkdownEditor is the toolbar's Bold button — so every click in the editor body
// was forwarded to Bold and wrapped subsequent typing in `**`.
import { fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { useEffect, useState } from "preact/hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, TaskStatus } from "../board-utils";
import CreateIssueModal, { defaultStatusLabel } from "./CreateIssueModal";
import { useCreateIssueModal } from "./useCreateIssueModal";

vi.mock("../LazyMarkdownEditor", async () => {
	const { h } = await import("preact");
	return {
		default: (props: { value: string; onChange: (v: string) => void; ariaLabel?: string }) =>
			h("textarea", {
				"data-markdown-editor": "",
				"aria-label": props.ariaLabel ?? "Markdown editor",
				value: props.value,
				onInput: (e: Event) => props.onChange((e.target as HTMLTextAreaElement).value),
			}),
	};
});

const PROJECTS = [{ id: "p1", key: "PROJ", name: "Projektor", description: null, color: null }];

function Harness() {
	const [, setIssues] = useState<Issue[]>([]);
	const modal = useCreateIssueModal({
		filterProject: "",
		projects: PROJECTS,
		statuses: [],
		taskTypes: [],
		setIssues,
	});
	useEffect(() => {
		modal.openCreateModal();
	}, []);
	return <CreateIssueModal {...modal} projects={PROJECTS} taskTypes={[]} statuses={[]} />;
}

describe("CreateIssueModal — Description caption (PROJ-566)", () => {
	it("renders the Description label as a caption with no implicit control", () => {
		render(<Harness />);

		const caption = screen.getByText("Description");
		expect(caption.tagName).toBe("LABEL");
		// The assertion that fails on the old markup: a wrapping label captures the
		// editor's first labelable descendant (the Bold button, or the lazy fallback's
		// textarea before the chunk lands) as its implicit control.
		expect((caption as HTMLLabelElement).control).toBeNull();
	});

	it("gives the editor its own accessible name instead", async () => {
		render(<Harness />);
		expect(await screen.findByLabelText("Description")).toBeTruthy();
	});
});

const TWO_PROJECTS = [
	...PROJECTS,
	{ id: "p2", key: "OTHER", name: "Other", description: null, color: null },
];
const TASK_TYPES = [{ id: "t1", key: "BUG", name: "Bug" }];
const STATUSES: TaskStatus[] = [
	{ id: "s1", key: "todo", name: "To do", category: "todo", color: null },
];

function FieldsHarness() {
	const [, setIssues] = useState<Issue[]>([]);
	const modal = useCreateIssueModal({
		filterProject: "",
		projects: TWO_PROJECTS,
		statuses: STATUSES,
		taskTypes: TASK_TYPES,
		setIssues,
	});
	useEffect(() => {
		modal.openCreateModal();
	}, []);
	return (
		<CreateIssueModal
			{...modal}
			projects={TWO_PROJECTS}
			taskTypes={TASK_TYPES}
			statuses={STATUSES}
		/>
	);
}

// PROJ-566 (same class, other fields): the Project/Priority/Type/Status captions
// wrapped their <Select>. A <label> with no `for` binds to its first labelable
// descendant — Select's trigger <button> — and forwards clicks from every
// non-interactive descendant to it, including the menu's own <li> options.
describe("CreateIssueModal — Select field captions (PROJ-566)", () => {
	for (const caption of ["Project", "Priority", "Type", "Status"]) {
		it(`renders the ${caption} label as a caption with no implicit control`, () => {
			render(<FieldsHarness />);
			const label = screen.getByText(caption, { selector: "label" }) as HTMLLabelElement;
			expect(label.control).toBeNull();
		});
	}

	it("leaves each Select named by its own ariaLabel", () => {
		render(<FieldsHarness />);
		for (const name of ["Select project", "Select priority", "Select type", "Select status"]) {
			expect(screen.getByRole("combobox", { name })).toBeTruthy();
		}
	});
});

// WCAG 2.4.3 / 2.1.2: opening moves focus into the form, Tab can't leave it, and
// closing returns focus to the button that opened it.
function TriggerHarness() {
	const [, setIssues] = useState<Issue[]>([]);
	const modal = useCreateIssueModal({
		filterProject: "",
		projects: PROJECTS,
		statuses: [],
		taskTypes: [],
		setIssues,
	});
	return (
		<>
			<button type="button" onClick={modal.openCreateModal}>
				New issue
			</button>
			{modal.showCreateModal && (
				<CreateIssueModal {...modal} projects={PROJECTS} taskTypes={[]} statuses={[]} />
			)}
		</>
	);
}

describe("CreateIssueModal — focus management", () => {
	it("focuses the title on open and returns focus to the trigger on Escape", async () => {
		render(<TriggerHarness />);
		const trigger = screen.getByRole("button", { name: "New issue" });
		trigger.focus();
		fireEvent.click(trigger);
		const dialog = await screen.findByRole("dialog", { name: "Create new issue" });
		await waitFor(() =>
			expect(document.activeElement).toBe(screen.getByPlaceholderText("Issue title"))
		);

		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(dialog.isConnected).toBe(false));
		expect(document.activeElement).toBe(trigger);
	});

	it("wraps Tab from the last control back to the first", async () => {
		render(<TriggerHarness />);
		fireEvent.click(screen.getByRole("button", { name: "New issue" }));
		const dialog = await screen.findByRole("dialog", { name: "Create new issue" });
		const cancel = screen.getByRole("button", { name: "Cancel" });
		cancel.focus();
		fireEvent.keyDown(document, { key: "Tab" });
		expect(dialog.contains(document.activeElement)).toBe(true);
		expect(document.activeElement).not.toBe(cancel);
	});
});

const MEMBERS = [
	{ id: "m1", name: "Lakkitha", email: "lakkitha@projektor.local" },
	{ id: "m2", name: null, email: "someone@example.com" },
];

function AssigneeHarness({ members }: { members: typeof MEMBERS }) {
	const [, setIssues] = useState<Issue[]>([]);
	const modal = useCreateIssueModal({
		filterProject: "",
		projects: TWO_PROJECTS,
		statuses: STATUSES,
		taskTypes: TASK_TYPES,
		setIssues,
	});
	const [assigneeIds, setAssigneeIds] = useState<string[]>([]);
	useEffect(() => {
		modal.openCreateModal();
	}, []);
	return (
		<CreateIssueModal
			{...modal}
			projects={TWO_PROJECTS}
			taskTypes={TASK_TYPES}
			statuses={STATUSES}
			createAssigneeIds={assigneeIds}
			setCreateAssigneeIds={setAssigneeIds}
			members={members}
		/>
	);
}

// Assignees at creation: the field shows only when the workspace has members,
// offers one checkbox option per member (name, or email when unnamed) —
// deselecting everything leaves the issue unassigned — and follows the same
// caption rule as the other Select fields (PROJ-566).
describe("CreateIssueModal — Assignees field", () => {
	it("renders the Assignees label as a caption with no implicit control", () => {
		render(<AssigneeHarness members={MEMBERS} />);
		const label = screen.getByText("Assignees", { selector: "label" }) as HTMLLabelElement;
		expect(label.control).toBeNull();
	});

	it("leaves the MultiSelect named by its own ariaLabel and lists the members", async () => {
		render(<AssigneeHarness members={MEMBERS} />);
		const select = screen.getByRole("combobox", { name: "Select assignees" });
		expect(select).toBeTruthy();
		// Empty means unassigned — there is no "Unassigned" option to pick.
		expect(select.textContent).toContain("Unassigned");
		fireEvent.click(select);
		expect(await screen.findByRole("option", { name: "Lakkitha" })).toBeTruthy();
		// Nameless member falls back to email, same as IssueDetail's dropdown.
		expect(await screen.findByRole("option", { name: "someone@example.com" })).toBeTruthy();
		expect(screen.queryByRole("option", { name: "Unassigned" })).toBeNull();
	});

	it("picks several members in one pass and shows first +N", async () => {
		render(<AssigneeHarness members={MEMBERS} />);
		fireEvent.click(screen.getByRole("combobox", { name: "Select assignees" }));
		fireEvent.click(await screen.findByRole("option", { name: "Lakkitha" }));
		fireEvent.click(await screen.findByRole("option", { name: "someone@example.com" }));
		expect(screen.getByRole("combobox", { name: "Select assignees" }).textContent).toContain(
			"Lakkitha +1"
		);
	});

	it("hides the field entirely when the workspace has no members", () => {
		render(<AssigneeHarness members={[]} />);
		expect(screen.queryByText("Assignees", { selector: "label" })).toBeNull();
		expect(screen.queryByRole("combobox", { name: "Select assignees" })).toBeNull();
	});
});

describe("defaultStatusLabel", () => {
	it("names the workspace's default status", () => {
		expect(
			defaultStatusLabel([
				{ id: "a", key: "todo", name: "Todo", category: "todo", color: null, is_default: 0 },
				{ id: "b", key: "backlog", name: "Backlog", category: "todo", color: null, is_default: 1 },
			])
		).toBe("Default (Backlog)");
	});
	it("falls back to plain 'Default' when none is flagged", () => {
		expect(defaultStatusLabel([])).toBe("Default");
	});
});

const SPRINTS = [
	{ id: "sp-1", name: "Sprint 1", status: "active" },
	{ id: "sp-2", name: "Sprint 2", status: "planned" },
];

function SprintHarness({ sprints }: { sprints: typeof SPRINTS }) {
	const [, setIssues] = useState<Issue[]>([]);
	const modal = useCreateIssueModal({
		filterProject: "",
		projects: TWO_PROJECTS,
		statuses: STATUSES,
		taskTypes: TASK_TYPES,
		setIssues,
	});
	const [sprintId, setSprintId] = useState("");
	useEffect(() => {
		modal.openCreateModal();
	}, []);
	return (
		<CreateIssueModal
			{...modal}
			projects={TWO_PROJECTS}
			taskTypes={TASK_TYPES}
			statuses={STATUSES}
			createSprintId={sprintId}
			setCreateSprintId={setSprintId}
			sprints={sprints}
		/>
	);
}

// Sprint at creation: the field shows only when the selected project has
// sprints, offers No sprint plus one option per sprint, and follows the same
// caption rule as the other Select fields (PROJ-566).
describe("CreateIssueModal — Sprint field", () => {
	it("renders the Sprint label as a caption with no implicit control", () => {
		render(<SprintHarness sprints={SPRINTS} />);
		const label = screen.getByText("Sprint", { selector: "label" }) as HTMLLabelElement;
		expect(label.control).toBeNull();
	});

	it("leaves the Select named by its own ariaLabel and lists the sprints", async () => {
		render(<SprintHarness sprints={SPRINTS} />);
		const select = screen.getByRole("combobox", { name: "Select sprint" });
		expect(select).toBeTruthy();
		fireEvent.click(select);
		expect(await screen.findByRole("option", { name: "No sprint" })).toBeTruthy();
		expect(await screen.findByRole("option", { name: "Sprint 1" })).toBeTruthy();
		expect(await screen.findByRole("option", { name: "Sprint 2" })).toBeTruthy();
	});

	it("hides the field entirely when the project has no sprints", () => {
		render(<SprintHarness sprints={[]} />);
		expect(screen.queryByText("Sprint", { selector: "label" })).toBeNull();
		expect(screen.queryByRole("combobox", { name: "Select sprint" })).toBeNull();
	});
});

function ProjectSwitchHarness() {
	const [, setIssues] = useState<Issue[]>([]);
	const modal = useCreateIssueModal({
		workspaceSlug: "ws",
		filterProject: "",
		projects: TWO_PROJECTS,
		statuses: STATUSES,
		taskTypes: TASK_TYPES,
		setIssues,
	});
	useEffect(() => {
		modal.openCreateModal();
	}, []);
	return (
		<CreateIssueModal
			{...modal}
			projects={TWO_PROJECTS}
			taskTypes={TASK_TYPES}
			statuses={STATUSES}
		/>
	);
}

describe("CreateIssueModal — sprint list on project switch", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("drops the previous project's sprints while the new project's sprints are still loading", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				const u = String(url);
				if (u.includes("/api/sprints?projectId=p1")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve({ items: SPRINTS }) });
				}
				if (u.includes("/api/sprints?projectId=p2")) {
					return new Promise(() => {});
				}
				return Promise.resolve({ ok: true, json: () => Promise.resolve({ members: [] }) });
			})
		);
		render(<ProjectSwitchHarness />);

		fireEvent.click(await screen.findByRole("combobox", { name: "Select sprint" }));
		expect(await screen.findByRole("option", { name: "Sprint 1" })).toBeTruthy();
		fireEvent.click(screen.getByRole("combobox", { name: "Select sprint" }));

		fireEvent.click(screen.getByRole("combobox", { name: "Select project" }));
		fireEvent.click(await screen.findByRole("option", { name: /Other/ }));

		await waitFor(() =>
			expect(screen.queryByRole("combobox", { name: "Select sprint" })).toBeNull()
		);
		expect(screen.queryByRole("option", { name: "Sprint 1" })).toBeNull();
	});
});

describe("buildCreateIssuePayload — sprint", () => {
	it("includes sprintId when a sprint is picked and omits it when none is", async () => {
		const { buildCreateIssuePayload } = await import("../IssueList-helpers");
		const base = {
			createProjectId: "p1",
			createTitle: "T",
			createBody: "",
			createPriority: "medium",
			createStatusId: "",
			createTypeId: "",
			createAssigneeIds: [],
		};
		expect(buildCreateIssuePayload({ ...base, createSprintId: "sp-1" }).sprintId).toBe("sp-1");
		expect(buildCreateIssuePayload({ ...base, createSprintId: "" }).sprintId).toBeUndefined();
	});
});
