// ProjectLanding island — mock-fetch tests.
//
// ProjectLanding reads ?id= from the URL, then fetches the project, its issues,
// and its wiki pages in parallel via raw fetch + buildHeaders.
// loading starts true, so the loading state appears immediately.
// The pattern: set the URL, override the stub, await findBy*.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderUiError } from "../i18n";
import {
	__resetProjectStoreForTests,
	currentProject,
	ensureProjectResolved,
	projectError,
	projectReady,
} from "../lib/project-context";
import { stubLocation } from "../test/stub-location";
import ProjectLanding from "./ProjectLanding";

const PROJECT = {
	id: "p1",
	name: "Projektor",
	key: "PROJ",
	slug: "projektor",
	description: "An issue tracker.",
	color: null,
	archivedAt: null,
	workspaceId: "w1",
	createdAt: 0,
	updatedAt: 0,
};

const ISSUE = {
	id: "i1",
	number: 1,
	title: "Fix the bug",
	project_key: "PROJ",
	status_name: "Todo",
	status_key: "todo",
	status_category: "todo",
	updated_at: 1000,
};

const WIKI_PAGE = {
	id: "w1",
	slug: "getting-started",
	title: "Getting Started",
	updated_at: 1000,
};

function mockFetchProject(
	issues: readonly (typeof ISSUE)[] = [ISSUE],
	wiki: readonly unknown[] = [],
	flowMetrics: unknown = { throughputOverTime: [], cfdOverTime: [] },
	project: unknown = PROJECT,
	projectsList: readonly unknown[] = [project],
	meEmail = "real-user@example.com"
) {
	const fetchMock = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
		const u = String(url);
		if (u.includes("/auth/me")) {
			return Promise.resolve({
				ok: true,
				json: () => Promise.resolve({ user: { id: "u1", email: meEmail, name: "User" } }),
			});
		}
		if (u.endsWith("/api/projects?orderBy=recent")) {
			return Promise.resolve({ ok: true, json: () => Promise.resolve(projectsList) });
		}
		if (u.includes("/api/issues")) {
			return Promise.resolve({ ok: true, json: () => Promise.resolve({ items: issues }) });
		}
		if (u.includes("/api/wiki")) {
			return Promise.resolve({ ok: true, json: () => Promise.resolve(wiki) });
		}
		if (u.includes("/flow-metrics")) {
			return Promise.resolve({ ok: true, json: () => Promise.resolve(flowMetrics) });
		}
		if (u.includes("/access")) {
			return Promise.resolve({ ok: true, json: () => Promise.resolve({ grants: [] }) });
		}
		if (u.includes("/api/workspaces/")) {
			return Promise.resolve({
				ok: true,
				json: () =>
					Promise.resolve({
						members: [],
						currentUserRole: "owner",
						currentUserCanCreateProjects: true,
					}),
			});
		}
		if (opts?.method === "PATCH") {
			return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
		}
		return Promise.resolve({ ok: true, json: () => Promise.resolve(project) });
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

beforeEach(() => {
	__resetProjectStoreForTests();
	history.replaceState(null, "", "/");
});

afterEach(() => {
	history.replaceState(null, "", "/");
});

describe("ProjectLanding", () => {
	it("renders loading state initially (no projectId)", () => {
		render(<ProjectLanding />);
		expect(screen.getByText(/Loading/i)).toBeTruthy();
	});

	it("shows Project not found for a second missing project opened in-app, not Loading forever (PROJ-1155)", async () => {
		mockFetchProject();
		await ensureProjectResolved(undefined, "gone1", undefined, false);
		expect(renderUiError(projectError.value)).toBe("Project not found");
		history.replaceState(null, "", "/projects/view/gone2");
		render(<ProjectLanding />);
		expect((await screen.findByRole("alert")).textContent).toBe("Project not found");
	});

	it("with no id, slug or in-memory project, sends the user to the project picker (PROJ-1155)", async () => {
		localStorage.setItem("projektor-last-project-id", "p1");
		const loc = stubLocation("/projects/view");
		mockFetchProject();
		try {
			const { container } = render(<ProjectLanding />);
			await waitFor(() => expect(loc.replace).toHaveBeenCalledWith("/"));
			expect(container.textContent).toBe("");
		} finally {
			loc.restore();
			localStorage.clear();
		}
	});

	it("uses the in-memory project when the URL names none", async () => {
		currentProject.value = { id: "p1", key: "PROJ", name: "Projektor", slug: null, color: null };
		projectReady.value = true;
		mockFetchProject();
		render(<ProjectLanding />);
		expect(await screen.findByRole("heading", { name: "Projektor" })).toBeTruthy();
	});

	it("renders project name and description after fetch", async () => {
		history.replaceState(null, "", "?id=p1");
		mockFetchProject();
		render(<ProjectLanding />);
		// Use heading role to target the <h1> specifically — "Projektor" also appears in the breadcrumb nav.
		expect(await screen.findByRole("heading", { name: "Projektor" })).toBeTruthy();
		expect(screen.getByText("An issue tracker.")).toBeTruthy();
	});

	it("renders recent issues list after fetch", async () => {
		history.replaceState(null, "", "?id=p1");
		mockFetchProject([ISSUE]);
		render(<ProjectLanding />);
		expect(await screen.findByText("Fix the bug")).toBeTruthy();
	});

	it("shows recent-issue dates in the app's 'Mon D, YYYY' style, not the locale's numeric one", async () => {
		history.replaceState(null, "", "?id=p1");
		mockFetchProject([{ ...ISSUE, updated_at: Date.UTC(2026, 0, 15, 12) / 1000 }]);
		render(<ProjectLanding />);
		expect(await screen.findByText("Jan 15, 2026")).toBeTruthy();
	});

	it("shows 'No issues yet.' when the project has no issues", async () => {
		history.replaceState(null, "", "?id=p1");
		mockFetchProject([]);
		render(<ProjectLanding />);
		await screen.findByRole("heading", { name: "Projektor" });
		expect(screen.getByText(/No issues yet/i)).toBeTruthy();
	});

	it("shows an error message when the project fetch fails", async () => {
		history.replaceState(null, "", "?id=p1");
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }));
		render(<ProjectLanding />);
		expect(await screen.findByRole("alert")).toBeTruthy();
	});

	it("shows an empty state for the flow charts on a project with no history", async () => {
		history.replaceState(null, "", "?id=p1");
		mockFetchProject([ISSUE], [], { throughputOverTime: [], cfdOverTime: [] });
		render(<ProjectLanding />);
		await screen.findByRole("heading", { name: "Projektor" });
		expect(await screen.findByText(/Flow \(last 6 weeks\)/i)).toBeTruthy();
		expect(screen.getAllByText(/No (completed issues|issues in this window)/i).length).toBe(2);
	});

	it("renders throughput and cumulative flow charts when the project has flow history", async () => {
		history.replaceState(null, "", "?id=p1");
		mockFetchProject([ISSUE], [], {
			throughputOverTime: [{ bucketStart: "2024-01-01", count: 3 }],
			cfdOverTime: [
				{ bucketStart: "2024-01-01", backlogTodo: 2, inProgress: 1, inReview: 0, done: 3 },
			],
		});
		render(<ProjectLanding />);
		await screen.findByRole("heading", { name: "Projektor" });
		expect(await screen.findByText(/Flow \(last 6 weeks\)/i)).toBeTruthy();
		expect(screen.getByText("Throughput")).toBeTruthy();
		expect(screen.getByText("Cumulative flow")).toBeTruthy();
	});

	it("recent-wiki links carry no project param (PROJ-728) — the store carries identity across the ClientRouter nav", async () => {
		history.replaceState(null, "", "?id=p1");
		mockFetchProject([ISSUE], [WIKI_PAGE]);
		render(<ProjectLanding />);
		const link = (await screen.findByText("Getting Started")).closest("a");
		expect(link?.getAttribute("href")).toBe("/wiki/getting-started");
	});

	// PROJ-376: pretty project URLs (/projects/view/<slug>) resolve via the path,
	// not just ?id=.
	it("resolves the project from a /projects/view/<slug> path with no query param", async () => {
		history.replaceState(null, "", "/projects/view/projektor");
		mockFetchProject();
		render(<ProjectLanding />);
		expect(await screen.findByRole("heading", { name: "Projektor" })).toBeTruthy();
	});

	it("breadcrumb has no redundant 'Projektor /' prefix (PROJ-353)", async () => {
		history.replaceState(null, "", "?id=p1");
		mockFetchProject();
		render(<ProjectLanding />);
		await screen.findByRole("heading", { name: "Projektor" });
		const nav = screen.getByRole("navigation");
		expect(nav.textContent?.trim()).toBe("Projects / Projektor");
	});
});

describe("ProjectLanding — archive/unarchive (PROJ-649)", () => {
	it("shows an Archive button and archives the project on click", async () => {
		history.replaceState(null, "", "?id=p1");
		const fetchMock = mockFetchProject([]);
		render(<ProjectLanding />);
		await screen.findByRole("heading", { name: "Projektor" });

		const archiveButton = screen.getByRole("button", { name: "Archive" });
		fireEvent.click(archiveButton);

		expect(await screen.findByRole("button", { name: "Unarchive" })).toBeTruthy();
		expect(screen.getByText("Archived")).toBeTruthy();
		expect(fetchMock).toHaveBeenCalledWith(
			"/api/projects/p1",
			expect.objectContaining({ method: "PATCH", body: JSON.stringify({ archived: true }) })
		);
	});

	it("shows Unarchive for an already-archived project", async () => {
		history.replaceState(null, "", "?id=p1");
		mockFetchProject([], [], undefined, { ...PROJECT, archivedAt: 1700000000 });
		render(<ProjectLanding />);
		expect(await screen.findByRole("button", { name: "Unarchive" })).toBeTruthy();
	});
});

describe("ProjectLanding — public read-only demo viewer (PROJ-580)", () => {
	it("hides the Archive button and the description-edit affordance for the public viewer", async () => {
		history.replaceState(null, "", "?id=p1");
		mockFetchProject([], [], undefined, PROJECT, [PROJECT], "public-viewer@projektor.local");
		render(<ProjectLanding />);
		await screen.findByRole("heading", { name: "Projektor" });

		expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
		expect(screen.queryByLabelText("Edit project description")).toBeNull();
		expect(await screen.findByText("An issue tracker.")).toBeTruthy();
	});

	it("shows the Archive button and the description-edit affordance for a real user", async () => {
		history.replaceState(null, "", "?id=p1");
		mockFetchProject([], [], undefined, PROJECT, [PROJECT], "real-user@example.com");
		render(<ProjectLanding />);
		await screen.findByRole("heading", { name: "Projektor" });

		expect(await screen.findByRole("button", { name: "Archive" })).toBeTruthy();
		expect(screen.getByLabelText("Edit project description")).toBeTruthy();
	});

	it("hides the colour picker for the public viewer", async () => {
		history.replaceState(null, "", "?id=p1");
		mockFetchProject([], [], undefined, PROJECT, [PROJECT], "public-viewer@projektor.local");
		render(<ProjectLanding />);
		await screen.findByText("An issue tracker.");

		// The picker lives in the settings modal, and the public viewer gets no
		// Settings button — so there is no way to reach it.
		expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
		expect(screen.queryByLabelText("Project colour")).toBeNull();
	});

	it("shows None selected and no swatch selected when the project has no colour", async () => {
		history.replaceState(null, "", "?id=p1");
		mockFetchProject([], [], undefined, PROJECT, [PROJECT], "real-user@example.com");
		render(<ProjectLanding />);
		await screen.findByRole("heading", { name: "Projektor" });

		fireEvent.click(screen.getByRole("button", { name: "Settings" }));
		await screen.findByLabelText("Project colour");

		// Null colour = None is the selected option; no swatch may read as
		// selected (a merely focused swatch was misread as selected in
		// verification, so selection is a checkmark + pressed state now).
		expect(screen.getByRole("button", { name: "None" }).getAttribute("aria-pressed")).toBe("true");
		for (const name of ["Red", "Orange", "Amber", "Green", "Teal", "Blue", "Purple", "Pink"]) {
			expect(
				screen.getByRole("button", { name: `Set colour ${name}` }).getAttribute("aria-pressed")
			).toBe("false");
		}
		expect(screen.queryByText("✓")).toBeNull();
		// And no colour swatch renders a check icon either (the check is a
		// Heroicons CheckIcon now, not the "✓" text glyph).
		for (const name of ["Red", "Orange", "Amber", "Green", "Teal", "Blue", "Purple", "Pink"]) {
			expect(
				screen.getByRole("button", { name: `Set colour ${name}` }).querySelector("svg")
			).toBeNull();
		}
	});

	it("sets the project colour from the picker in the settings modal and tints the key badge", async () => {
		history.replaceState(null, "", "?id=p1");
		const fetchMock = mockFetchProject(
			[],
			[],
			undefined,
			PROJECT,
			[PROJECT],
			"real-user@example.com"
		);
		render(<ProjectLanding />);
		await screen.findByRole("heading", { name: "Projektor" });

		// The picker is no longer next to the description — it lives in the
		// settings modal.
		expect(screen.queryByLabelText("Project colour")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Settings" }));
		expect(await screen.findByLabelText("Project colour")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "Set colour Blue" }));
		await vi.waitFor(() =>
			expect(screen.getByText("PROJ").style.borderColor).toBe("rgb(0, 144, 255)")
		);
		const patch = fetchMock.mock.calls.find(
			([, opts]) =>
				(opts as RequestInit | undefined)?.method === "PATCH" &&
				JSON.parse(String((opts as RequestInit).body)).color === "#0090ff"
		);
		expect(patch).toBeTruthy();
	});

	it("clears the project colour from the picker in the settings modal", async () => {
		history.replaceState(null, "", "?id=p1");
		const coloured = { ...PROJECT, color: "#e5484d" };
		const fetchMock = mockFetchProject(
			[],
			[],
			undefined,
			coloured,
			[coloured],
			"real-user@example.com"
		);
		render(<ProjectLanding />);
		await screen.findByRole("heading", { name: "Projektor" });
		expect(screen.getByText("PROJ").style.borderColor).toBe("rgb(229, 72, 77)");

		fireEvent.click(screen.getByRole("button", { name: "Settings" }));
		fireEvent.click(await screen.findByRole("button", { name: "None" }));
		await vi.waitFor(() => expect(screen.getByText("PROJ").style.borderColor).toBe(""));
		const patch = fetchMock.mock.calls.find(
			([, opts]) =>
				(opts as RequestInit | undefined)?.method === "PATCH" &&
				JSON.parse(String((opts as RequestInit).body)).color === null
		);
		expect(patch).toBeTruthy();
	});

	it("opens the settings modal from the header Settings button and closes it with Done", async () => {
		history.replaceState(null, "", "?id=p1");
		mockFetchProject();
		render(<ProjectLanding />);
		await screen.findByRole("heading", { name: "Projektor" });

		fireEvent.click(screen.getByRole("button", { name: "Settings" }));
		expect(await screen.findByRole("dialog", { name: "Settings for Projektor" })).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "Done" }));
		await vi.waitFor(() =>
			expect(screen.queryByRole("dialog", { name: "Settings for Projektor" })).toBeNull()
		);
	});

	it("shows the project's tags in the settings modal", async () => {
		history.replaceState(null, "", "?id=p1");
		const fetchMock = mockFetchProject();
		render(<ProjectLanding />);
		await screen.findByRole("heading", { name: "Projektor" });

		fireEvent.click(screen.getByRole("button", { name: "Settings" }));
		const dialog = await screen.findByRole("dialog", { name: "Settings for Projektor" });
		expect(await within(dialog).findByRole("heading", { name: "Tags" })).toBeTruthy();
		await vi.waitFor(() =>
			expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/projects/p1/tags")).toBe(
				true
			)
		);
	});

	it("shows the direct access section in the settings modal", async () => {
		history.replaceState(null, "", "?id=p1");
		mockFetchProject();
		render(<ProjectLanding />);
		await screen.findByRole("heading", { name: "Projektor" });

		fireEvent.click(screen.getByRole("button", { name: "Settings" }));
		const dialog = await screen.findByRole("dialog", { name: "Settings for Projektor" });
		expect(await within(dialog).findByRole("heading", { name: "Access" })).toBeTruthy();
	});
});
