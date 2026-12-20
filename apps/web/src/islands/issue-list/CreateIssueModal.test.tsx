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
		expect(caption.tagName).toBe("SPAN");
		// The assertion that fails on the old markup: a wrapping label captures the
		// editor's first labelable descendant (the Bold button, or the lazy fallback's
		// textarea before the chunk lands) as its implicit control.
		expect((caption as HTMLLabelElement).control ?? null).toBeNull();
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
			const label = screen.getByText(caption, { selector: "label, span" }) as HTMLLabelElement;
			expect(label.control ?? null).toBeNull();
		});
	}

	it("leaves each Select named by its own ariaLabel", () => {
		render(<FieldsHarness />);
		for (const name of ["Select project", "Select priority", "Select type", "Select status"]) {
			expect(screen.getByRole("combobox", { name })).toBeTruthy();
		}
	});

	it("gives every field in the row the same spacing so they share a baseline (PROJ-1185)", () => {
		render(<FieldsHarness />);
		const boxes = ["Project", "Priority", "Type", "Status"].map(
			(caption) => screen.getByText(caption, { selector: "label, span" }).parentElement?.className
		);
		expect(new Set(boxes).size).toBe(1);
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
		const label = screen.getByText("Assignees", { selector: "label, span" }) as HTMLLabelElement;
		expect(label.control ?? null).toBeNull();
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
		const label = screen.getByText("Sprint", { selector: "label, span" }) as HTMLLabelElement;
		expect(label.control ?? null).toBeNull();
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

describe("CreateIssueModal — Tags field (PROJ-1165)", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	const TAGS_BY_PROJECT: Record<string, Array<{ id: string; name: string; color: string }>> = {
		p1: [
			{ id: "t1", name: "bug", color: "#e5484d" },
			{ id: "t2", name: "only-p1", color: "#0090ff" },
		],
		p2: [{ id: "t3", name: "BUG", color: "#46a758" }],
	};

	function stubFetch(p2Tags: "ok" | "pending" | "fail" = "ok") {
		const respond = (body: unknown) =>
			Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
		const fetchMock = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
			const u = String(url);
			const tags = /\/api\/projects\/(p\d)\/tags/.exec(u);
			if (tags?.[1] === "p2" && p2Tags === "pending") return new Promise(() => {});
			if (tags?.[1] === "p2" && p2Tags === "fail") {
				return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) });
			}
			if (tags) return respond({ items: TAGS_BY_PROJECT[tags[1]] ?? [] });
			if (opts?.method === "POST") return respond({ id: "new-1", number: 9 });
			if (u.includes("/api/sprints")) return respond({ items: [] });
			return respond({ members: [] });
		});
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	}

	function chipNames() {
		const list = screen.queryByRole("list", { name: "Selected tags" });
		return list ? Array.from(list.querySelectorAll("li")).map((li) => li.textContent) : [];
	}

	async function pickTags() {
		fireEvent.click(screen.getByRole("combobox", { name: "Tags" }));
		fireEvent.click(await screen.findByRole("option", { name: "bug" }));
		fireEvent.click(screen.getByRole("option", { name: "only-p1" }));
		fireEvent.input(screen.getByRole("combobox", { name: "Filter tags" }), {
			target: { value: "brand-new" },
		});
		fireEvent.click(screen.getByRole("option", { name: 'Create "brand-new"' }));
		fireEvent.keyDown(screen.getByRole("combobox", { name: "Filter tags" }), { key: "Escape" });
	}

	it("sends the picked and created tags as labels", async () => {
		const fetchMock = stubFetch();
		render(<ProjectSwitchHarness />);
		await pickTags();
		expect(chipNames()).toEqual(["bug", "only-p1", "brand-new"]);

		fireEvent.input(screen.getByPlaceholderText("Issue title"), { target: { value: "Tagged" } });
		fireEvent.click(screen.getByRole("button", { name: "Create issue" }));

		await waitFor(() => {
			const post = (fetchMock.mock.calls as [string, RequestInit | undefined][]).find(
				([, opts]) => opts?.method === "POST"
			);
			expect(JSON.parse(String(post?.[1]?.body)).labels).toEqual(["bug", "only-p1", "brand-new"]);
		});
	});

	it("Escape in the tag filter closes the menu but not the modal", async () => {
		stubFetch();
		render(<ProjectSwitchHarness />);
		await pickTags();
		expect(screen.queryByRole("listbox")).toBeNull();
		expect(screen.getByRole("dialog", { name: "Create new issue" })).toBeTruthy();
	});

	async function switchToOther() {
		fireEvent.click(screen.getByRole("combobox", { name: "Select project" }));
		fireEvent.click(await screen.findByRole("option", { name: /Other/ }));
	}

	async function submittedLabels(fetchMock: ReturnType<typeof vi.fn>) {
		fireEvent.input(screen.getByPlaceholderText("Issue title"), { target: { value: "Moved" } });
		fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
		let body: { projectId?: string; labels?: string[] } = {};
		await waitFor(() => {
			const post = (fetchMock.mock.calls as [string, RequestInit | undefined][]).find(
				([, opts]) => opts?.method === "POST"
			);
			expect(post).toBeDefined();
			body = JSON.parse(String(post?.[1]?.body));
		});
		return body;
	}

	it("changing project keeps only the tags the new project has, in its spelling", async () => {
		stubFetch();
		render(<ProjectSwitchHarness />);
		await pickTags();
		await switchToOther();
		await waitFor(() => expect(chipNames()).toEqual(["BUG"]));
	});

	it("clears the tags at once, so a submit before the new project's tags load sends none", async () => {
		const fetchMock = stubFetch("pending");
		render(<ProjectSwitchHarness />);
		await pickTags();
		await switchToOther();
		expect(chipNames()).toEqual([]);
		const body = await submittedLabels(fetchMock);
		expect(body.projectId).toBe("p2");
		expect(body.labels).toBeUndefined();
	});

	it("sends no old-project tags when the new project's tags fail to load", async () => {
		const fetchMock = stubFetch("fail");
		render(<ProjectSwitchHarness />);
		await pickTags();
		await switchToOther();
		await waitFor(() =>
			expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/api/projects/p2/tags"))).toBe(
				true
			)
		);
		expect(chipNames()).toEqual([]);
		const body = await submittedLabels(fetchMock);
		expect(body.labels).toBeUndefined();
	});
});

describe("buildCreateIssuePayload — tags (PROJ-1165)", () => {
	it("sends labels when tags are picked and omits them when none are", async () => {
		const { buildCreateIssuePayload } = await import("../IssueList-helpers");
		const base = {
			createProjectId: "p1",
			createTitle: "T",
			createBody: "",
			createPriority: "medium",
			createStatusId: "",
			createTypeId: "",
			createAssigneeIds: [],
			createSprintId: "",
		};
		expect(buildCreateIssuePayload({ ...base, createTags: ["bug"] }).labels).toEqual(["bug"]);
		expect(buildCreateIssuePayload({ ...base, createTags: [] }).labels).toBeUndefined();
		expect(buildCreateIssuePayload(base).labels).toBeUndefined();
	});
});
