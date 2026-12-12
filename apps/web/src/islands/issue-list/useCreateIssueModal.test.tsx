// PROJ-414: submitCreate must distinguish an offline (network) failure from a
// generic HTTP error, since CreateIssueModal shows whatever message createError holds.
import { fireEvent, render, screen } from "@testing-library/preact";
import { useEffect, useState } from "preact/hooks";
import { describe, expect, it, vi } from "vitest";
import type { Issue } from "../board-utils";
import CreateIssueModal from "./CreateIssueModal";
import { useCreateIssueModal } from "./useCreateIssueModal";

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
	// The real flow sets createProjectId via openCreateModal() when the "New issue"
	// button is clicked; this harness skips that button and opens the modal directly.
	useEffect(() => {
		modal.openCreateModal();
	}, []);
	return <CreateIssueModal {...modal} projects={PROJECTS} taskTypes={[]} statuses={[]} />;
}

describe("useCreateIssueModal — offline submit", () => {
	it("shows an offline-specific message when the create request fails due to network failure", async () => {
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

		render(<Harness />);
		fireEvent.input(screen.getByPlaceholderText("Issue title"), {
			target: { value: "Fix the thing" },
		});
		fireEvent.click(screen.getByRole("button", { name: /create issue/i }));

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toMatch(/you're offline/i);
	});

	it("shows a generic message for a non-offline (HTTP) failure", async () => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }));

		render(<Harness />);
		fireEvent.input(screen.getByPlaceholderText("Issue title"), {
			target: { value: "Fix the thing" },
		});
		fireEvent.click(screen.getByRole("button", { name: /create issue/i }));

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toMatch(/failed to create issue/i);
		expect(alert.textContent).not.toMatch(/you're offline/i);
	});
});

// Assignees at creation: the hook loads workspace members for the modal's
// Assignees field and sends the chosen ids as assigneeIds on create; the
// optimistic issue carries the members' names so the list shows them at once.
const MEMBERS = [{ id: "m1", name: "Lakkitha", email: "lakkitha@projektor.local" }];

function AssigneeSubmitHarness() {
	const [issues, setIssues] = useState<Issue[]>([]);
	const modal = useCreateIssueModal({
		workspaceSlug: "projektor",
		filterProject: "",
		projects: PROJECTS,
		statuses: [],
		taskTypes: [],
		setIssues,
	});
	useEffect(() => {
		modal.openCreateModal();
	}, []);
	// Pick the assignees once the members load.
	const members = modal.members;
	useEffect(() => {
		if (members.length > 0) modal.setCreateAssigneeIds(["m1"]);
	}, [members]);
	return (
		<>
			<CreateIssueModal {...modal} projects={PROJECTS} taskTypes={[]} statuses={[]} />
			<ul>
				{issues.map((i) => (
					<li key={i.id}>
						{i.title} — {i.assignee_name ?? "none"}
					</li>
				))}
			</ul>
		</>
	);
}

describe("useCreateIssueModal — assignees at creation", () => {
	it("loads members, sends assigneeIds on create, and shows the assignee on the new issue", async () => {
		const calls: Array<{ url: unknown; init: { body?: string } | undefined }> = [];
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: unknown, init?: { body?: string }) => {
				calls.push({ url, init });
				if (String(url).startsWith("/api/workspaces/")) {
					return Promise.resolve({
						ok: true,
						status: 200,
						json: async () => ({ members: MEMBERS }),
					});
				}
				return Promise.resolve({
					ok: true,
					status: 201,
					json: async () => ({ id: "i1", number: 7 }),
				});
			})
		);

		render(<AssigneeSubmitHarness />);
		expect(await screen.findByRole("combobox", { name: "Select assignees" })).toBeTruthy();

		fireEvent.input(screen.getByPlaceholderText("Issue title"), {
			target: { value: "Fix the thing" },
		});
		fireEvent.click(screen.getByRole("button", { name: /create issue/i }));

		await screen.findByText("Fix the thing — Lakkitha");
		const post = calls.find((c) => String(c.url) === "/api/issues");
		expect(post).toBeTruthy();
		expect(JSON.parse(post?.init?.body ?? "{}")).toMatchObject({ assigneeIds: ["m1"] });
	});

	it("hides the Assignees field when the members fetch fails", async () => {
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

		render(<AssigneeSubmitHarness />);
		expect(await screen.findByPlaceholderText("Issue title")).toBeTruthy();
		expect(screen.queryByRole("combobox", { name: "Select assignee" })).toBeNull();
	});
});

describe("useCreateIssueModal — no workspaceSlug prop", () => {
	function Bare() {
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

	it("still loads the project's sprints", async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({ items: [] }),
		});
		vi.stubGlobal("fetch", fetchMock);
		render(<Bare />);
		await vi.waitFor(() => {
			expect(
				fetchMock.mock.calls.some(([u]) => String(u).startsWith("/api/sprints?projectId=p1"))
			).toBe(true);
		});
	});

	it("fetches members using the hostname-derived workspace slug", async () => {
		vi.stubGlobal("location", { ...window.location, hostname: "acme.example.com" });
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({ members: MEMBERS, items: [] }),
		});
		vi.stubGlobal("fetch", fetchMock);
		render(<Bare />);
		await vi.waitFor(() => {
			expect(fetchMock.mock.calls.some(([u]) => String(u) === "/api/workspaces/acme")).toBe(true);
		});
		vi.unstubAllGlobals();
	});
});
