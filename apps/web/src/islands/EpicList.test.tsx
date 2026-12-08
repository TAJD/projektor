// EpicList island — mock-fetch tests.
//
// EpicList reads ?projectId= from the URL, fetches task-types (to get the epic
// type ID) and issues (filtered client-side by type_key === "epic") via apiFetch.
// Without a projectId, fetchEpics returns early after setting loading=false.
// The pattern: set the URL, override the stub, await findBy*.
import { fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetProjectStoreForTests } from "../lib/project-context";
import EpicList from "./EpicList";

interface Issue {
	id: string;
	number: number;
	title: string;
	priority: string;
	assignee_id: string | null;
	assignee_name: string | null;
	parent_id: string | null;
	project_key: string | null;
	project_name: string | null;
	type_key: string | null;
	type_name: string | null;
	status_id: string;
	status_key: string;
	status_name: string;
	status_category: string;
	sprint_id: string | null;
	updated_at: number;
	created_at: number;
	// PROJ-441: attached server-side per item when includeRollups=1 is passed.
	rollup?: { done: number; remaining: number; total: number };
}

const EPIC_ISSUE: Issue = {
	id: "e1",
	number: 10,
	title: "Big Epic",
	priority: "high",
	assignee_id: null,
	assignee_name: null,
	parent_id: null,
	project_key: "PROJ",
	project_name: "Projektor",
	type_key: "epic",
	type_name: "Epic",
	status_id: "st-todo",
	status_key: "todo",
	status_name: "Todo",
	status_category: "todo",
	sprint_id: null,
	updated_at: 1000,
	created_at: 1000,
};

// Fixtures for priority sort tests — created_at descending so the API returns them
// in LOW → MEDIUM → URGENT order (newest last); clicking Priority sorts differently.
const URGENT_EPIC: Issue = {
	...EPIC_ISSUE,
	id: "e-urgent",
	number: 11,
	title: "Urgent Epic",
	priority: "urgent",
	created_at: 3000,
};
const MEDIUM_EPIC: Issue = {
	...EPIC_ISSUE,
	id: "e-medium",
	number: 12,
	title: "Medium Epic",
	priority: "medium",
	created_at: 2000,
};
const LOW_EPIC: Issue = {
	...EPIC_ISSUE,
	id: "e-low",
	number: 13,
	title: "Low Epic",
	priority: "low",
	created_at: 1000,
};

function mockFetchEpics(issues: readonly Issue[] = [EPIC_ISSUE]) {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockImplementation((url: string) => {
			const u = String(url);
			if (u.includes("/api/task-types")) {
				return Promise.resolve({
					ok: true,
					json: () => Promise.resolve([{ id: "tt1", key: "epic", name: "Epic" }]),
				});
			}
			if (u.includes("/api/projects")) {
				return Promise.resolve({
					ok: true,
					json: () => Promise.resolve([{ id: "p1", key: "PROJ", name: "Projektor" }]),
				});
			}
			if (u.includes("/api/issues")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve({ items: issues }) });
			}
			return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
		})
	);
}

beforeEach(() => {
	__resetProjectStoreForTests();
	history.replaceState(null, "", "/");
	localStorage.clear();
});

afterEach(() => {
	history.replaceState(null, "", "/");
	localStorage.clear();
});

describe("EpicList", () => {
	it("renders loading state while a fetch is pending", () => {
		// With a projectId in the URL and a never-resolving fetch, epicTypeId is
		// never set so fetchEpics returns early without clearing loading.
		history.replaceState(null, "", "?projectId=p1");
		vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise(() => {})));
		render(<EpicList />);
		expect(screen.getByText(/Loading/i)).toBeTruthy();
	});

	it("shows empty state in global mode when there is no projectId in the URL", async () => {
		mockFetchEpics([]);
		render(<EpicList />);
		// No projectId → global mode: the workspace-wide issues fetch runs and
		// returns no epics → empty state
		expect(await screen.findByText(/No epics yet/i)).toBeTruthy();
	});

	it("ignores a stale localStorage project id in global mode — no fallback, no project filter", async () => {
		// No projectId in the URL; localStorage points at a project that no longer exists.
		localStorage.setItem("projektor-last-project-id", "stale-deleted-project");
		const calledUrls: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				const u = String(url);
				calledUrls.push(u);
				if (u.includes("/api/task-types")) {
					return Promise.resolve({
						ok: true,
						json: () => Promise.resolve([{ id: "tt1", key: "epic", name: "Epic" }]),
					});
				}
				if (u.includes("/api/projects")) {
					return Promise.resolve({
						ok: true,
						json: () => Promise.resolve([{ id: "p1", key: "PROJ", name: "Projektor" }]),
					});
				}
				if (u.includes("/api/issues")) {
					return Promise.resolve({
						ok: true,
						json: () => Promise.resolve({ items: [EPIC_ISSUE] }),
					});
				}
				return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
			})
		);

		render(<EpicList />);

		// Global mode renders the epic without scoping to any project.
		expect((await screen.findAllByText("Big Epic")).length).toBeGreaterThan(0);

		// The stale id never reached an API call, and the issues fetch carries
		// no project filter at all.
		expect(calledUrls.some((u) => u.includes("stale-deleted-project"))).toBe(false);
		expect(calledUrls.some((u) => u.includes("/api/issues") && u.includes("project="))).toBe(false);
		expect(localStorage.getItem("projektor-last-project-id")).toBe("stale-deleted-project");
	});

	it("lists epics from every project with a Project column in global mode", async () => {
		const otherEpic: Issue = {
			...EPIC_ISSUE,
			id: "e2",
			number: 11,
			title: "Other Epic",
			project_key: "OTH",
			project_name: "Other",
		};
		mockFetchEpics([EPIC_ISSUE, otherEpic]);
		render(<EpicList />);
		// Desktop table + mobile card both render the title; assert on the set.
		expect((await screen.findAllByText("Big Epic")).length).toBeGreaterThan(0);
		expect(screen.getAllByText("Other Epic").length).toBeGreaterThan(0);
		expect(screen.getByRole("columnheader", { name: "Project" })).toBeTruthy();
		expect(screen.getAllByText("Projektor").length).toBeGreaterThan(0);
		expect(screen.getAllByText("Other").length).toBeGreaterThan(0);
	});

	it("shows no Project column when scoped to one project", async () => {
		history.replaceState(null, "", "?projectId=p1");
		mockFetchEpics([EPIC_ISSUE]);
		render(<EpicList />);
		expect((await screen.findAllByText("Big Epic")).length).toBeGreaterThan(0);
		expect(screen.queryByRole("columnheader", { name: "Project" })).toBeNull();
	});

	it("renders epic rows after fetch resolves", async () => {
		history.replaceState(null, "", "?projectId=p1");
		mockFetchEpics([EPIC_ISSUE]);
		render(<EpicList />);
		expect((await screen.findAllByText("Big Epic")).length).toBeGreaterThan(0);
		expect(screen.getAllByText("High").length).toBeGreaterThan(0);
	});

	it("renders a mobile-card fallback alongside the desktop table", async () => {
		history.replaceState(null, "", "?projectId=p1");
		mockFetchEpics([EPIC_ISSUE]);
		render(<EpicList />);
		// Desktop table + mobile card both render (CSS hides one per viewport).
		expect((await screen.findAllByText("Big Epic")).length).toBe(2);
	});

	it("requests includeRollups=1 and renders the rollup embedded on each item (PROJ-441)", async () => {
		history.replaceState(null, "", "?projectId=p1");
		const calledUrls: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				const u = String(url);
				calledUrls.push(u);
				if (u.includes("/api/task-types")) {
					return Promise.resolve({
						ok: true,
						json: () => Promise.resolve([{ id: "tt1", key: "epic", name: "Epic" }]),
					});
				}
				if (u.includes("/api/issues")) {
					return Promise.resolve({
						ok: true,
						json: () =>
							Promise.resolve({
								items: [{ ...EPIC_ISSUE, rollup: { done: 1, remaining: 2, total: 3 } }],
							}),
					});
				}
				if (u.includes("/api/projects")) {
					return Promise.resolve({
						ok: true,
						json: () => Promise.resolve([{ id: "p1", key: "PROJ", name: "Projektor" }]),
					});
				}
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			})
		);
		render(<EpicList />);
		await screen.findAllByText("Big Epic");

		const issuesCall = calledUrls.find((u) => u.includes("/api/issues?"));
		expect(issuesCall).toContain("includeRollups=1");
		// No more per-epic getIssue fan-out for rollups (fetchEpicRollups removed).
		expect(calledUrls.some((u) => /\/api\/issues\/e1$/.test(u))).toBe(false);
		expect(screen.getAllByText("1 done · 2 remaining").length).toBeGreaterThan(0);
	});

	it("shows '+ New Epic' button when the epic task type is available", async () => {
		history.replaceState(null, "", "?projectId=p1");
		mockFetchEpics([EPIC_ISSUE]);
		render(<EpicList />);
		await screen.findAllByText("Big Epic");
		expect(screen.getByRole("button", { name: /New Epic/i })).toBeTruthy();
	});

	it("gives the create-epic panel a dvh-bounded scroll region so nothing lands off-screen (CD-294)", async () => {
		// The panel had no max-height and no scroll region: inside the `fixed inset-0`
		// backdrop (bottom-anchored on phones) anything taller than the visual viewport
		// overflowed off the top with no way to reach it. `vh` wouldn't do — iOS never
		// shrinks it for the keyboard or an expanded URL bar.
		history.replaceState(null, "", "?projectId=p1");
		mockFetchEpics([EPIC_ISSUE]);
		render(<EpicList />);
		await screen.findAllByText("Big Epic");
		fireEvent.click(screen.getByRole("button", { name: /New Epic/i }));

		const panel = screen.getByRole("dialog", { name: "Create new epic" });
		expect(panel.className).toContain("max-h-[80dvh]");
		expect(panel.className).toContain("max-sm:max-h-[90dvh]");
		expect(panel.className).toContain("overflow-y-auto");
		expect(panel.className).toContain("overscroll-contain");
		expect(panel.className).not.toMatch(/max-h-\[\d+vh\]/);
	});

	it("sends completedAfter/completedBefore query params when a date-range filter is set via the URL", async () => {
		history.replaceState(
			null,
			"",
			"?projectId=p1&dateField=completed&dateFrom=2024-01-01&dateTo=2024-01-31"
		);
		const calledUrls: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				const u = String(url);
				calledUrls.push(u);
				if (u.includes("/api/task-types")) {
					return Promise.resolve({
						ok: true,
						json: () => Promise.resolve([{ id: "tt1", key: "epic", name: "Epic" }]),
					});
				}
				if (u.includes("/api/issues")) {
					return Promise.resolve({
						ok: true,
						json: () => Promise.resolve({ items: [EPIC_ISSUE] }),
					});
				}
				if (u.includes("/api/projects")) {
					return Promise.resolve({
						ok: true,
						json: () => Promise.resolve([{ id: "p1", key: "PROJ", name: "Projektor" }]),
					});
				}
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			})
		);
		render(<EpicList />);
		await screen.findAllByText("Big Epic");
		const issuesCall = calledUrls.find((u) => u.includes("/api/issues?"));
		expect(issuesCall).toContain("completedAfter=");
		expect(issuesCall).toContain("completedBefore=");
	});

	it("shows the Filters button with an active count when a date-range filter is applied", async () => {
		history.replaceState(
			null,
			"",
			"?projectId=p1&dateField=completed&dateFrom=2024-01-01&dateTo=2024-01-31"
		);
		mockFetchEpics([EPIC_ISSUE]);
		render(<EpicList />);
		await screen.findAllByText("Big Epic");
		expect(screen.getByRole("button", { name: /Filters \(1\)/i })).toBeTruthy();
	});

	it("shows an error message when the issues fetch fails", async () => {
		history.replaceState(null, "", "?projectId=p1");
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				const u = String(url);
				if (u.includes("/api/task-types")) {
					return Promise.resolve({
						ok: true,
						json: () => Promise.resolve([{ id: "tt1", key: "epic", name: "Epic" }]),
					});
				}
				if (u.includes("/api/issues")) {
					return Promise.resolve({ ok: false, status: 500 });
				}
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			})
		);
		render(<EpicList />);
		expect(await screen.findByRole("alert")).toBeTruthy();
	});
});

describe("EpicList — priority sort", () => {
	it("sorts epics by priority ascending (urgent first) when the Priority header is clicked", async () => {
		history.replaceState(null, "", "?projectId=p1");
		// API returns in created_at desc order: URGENT(3000) → MEDIUM(2000) → LOW(1000)
		mockFetchEpics([URGENT_EPIC, MEDIUM_EPIC, LOW_EPIC]);
		render(<EpicList />);

		// Wait for render
		await screen.findAllByText("Urgent Epic");

		// Click the Priority column header to sort ascending
		fireEvent.click(screen.getByRole("columnheader", { name: /Priority/i }));

		const dataRows = screen.getAllByRole("row").slice(1); // drop header row
		expect(dataRows[0].textContent).toContain("Urgent Epic");
		expect(dataRows[1].textContent).toContain("Medium Epic");
		expect(dataRows[2].textContent).toContain("Low Epic");
	});

	it("reverses to priority descending (low first) when the Priority header is clicked twice", async () => {
		history.replaceState(null, "", "?projectId=p1");
		mockFetchEpics([URGENT_EPIC, MEDIUM_EPIC, LOW_EPIC]);
		render(<EpicList />);

		await screen.findAllByText("Urgent Epic");

		const header = screen.getByRole("columnheader", { name: /Priority/i });
		fireEvent.click(header); // asc
		fireEvent.click(header); // desc

		const dataRows = screen.getAllByRole("row").slice(1);
		expect(dataRows[0].textContent).toContain("Low Epic");
		expect(dataRows[1].textContent).toContain("Medium Epic");
		expect(dataRows[2].textContent).toContain("Urgent Epic");
	});

	it("shows a sort direction indicator on the Priority header after clicking", async () => {
		history.replaceState(null, "", "?projectId=p1");
		mockFetchEpics([URGENT_EPIC, MEDIUM_EPIC, LOW_EPIC]);
		render(<EpicList />);

		await screen.findAllByText("Urgent Epic");

		const header = screen.getByRole("columnheader", { name: /Priority/i });

		// Before clicking: no indicator
		expect(header.querySelector("svg")).toBeNull();

		// After first click: ascending indicator (ArrowUpIcon)
		fireEvent.click(header);
		expect(header.querySelector("svg path")?.getAttribute("d")).toContain("M4.5 10.5");

		// After second click: descending indicator (ArrowDownIcon)
		fireEvent.click(header);
		expect(header.querySelector("svg path")?.getAttribute("d")).toContain("M19.5 13.5");
	});
});
