// SprintManager island — mock-fetch tests.
//
// SprintManager reads ?projectId= from the URL, then fetches /api/projects/:id
// and /api/sprints?projectId=... in parallel via raw fetch + buildHeaders.
// loading starts as true so the loading state is immediately visible.
// The pattern: set the URL, override the stub, await findBy*.
import { fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	__resetProjectStoreForTests,
	currentProject,
	projectError,
	projectReady,
	projectsList,
} from "../lib/project-context";
import SprintManager, { type Sprint } from "./SprintManager";

const PROJECT = { id: "p1", name: "Projektor", key: "PROJ" };

const SPRINT: Sprint = {
	id: "s1",
	name: "Sprint 1",
	goal: "Ship it",
	status: "planned",
	startDate: null,
	endDate: null,
	projectId: "p1",
	createdAt: 1000,
};

function mockFetchSprints(
	sprints: readonly Sprint[] = [SPRINT],
	projects: readonly (typeof PROJECT)[] = [PROJECT]
) {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockImplementation((url: string) => {
			const u = String(url);
			if (u.endsWith("/api/projects")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve(projects) });
			}
			if (u.includes("/api/projects/")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve(PROJECT) });
			}
			if (u.includes("/api/sprints")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve({ items: sprints }) });
			}
			return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
		})
	);
}

beforeEach(() => {
	__resetProjectStoreForTests();
	history.replaceState(null, "", "/");
});

afterEach(() => {
	history.replaceState(null, "", "/");
});

describe("SprintManager", () => {
	it("renders loading state initially when a projectId is present", () => {
		// loading starts true — visible immediately without any fetch resolving
		history.replaceState(null, "", "?projectId=p1");
		mockFetchSprints([]);
		render(<SprintManager />);
		expect(screen.getByText(/Loading sprints/i)).toBeTruthy();
	});

	it("no URL param is global mode: shows the empty state instead of 'No project specified' (PROJ-424 superseded by global views)", async () => {
		mockFetchSprints([], []);
		render(<SprintManager />);
		expect(await screen.findByText(/No sprints yet/i)).toBeTruthy();
		expect(screen.queryByText(/No project specified/i)).toBeNull();
	});

	it("renders sprint list after fetch resolves", async () => {
		history.replaceState(null, "", "?projectId=p1");
		mockFetchSprints([SPRINT]);
		render(<SprintManager />);
		expect(await screen.findByText("Sprint 1")).toBeTruthy();
		expect(screen.getByText("Ship it")).toBeTruthy();
	});

	it("copies the absolute sprint board link", async () => {
		history.replaceState(null, "", "?projectId=p1");
		mockFetchSprints([SPRINT]);
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		render(<SprintManager />);
		fireEvent.click(await screen.findByRole("button", { name: "Copy link to sprint Sprint 1" }));
		expect(await screen.findByText("Copied")).toBeTruthy();
		expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/issues?sprintId=s1`);
	});

	it("shows no date row for an undated sprint, and a compact range once dated", async () => {
		history.replaceState(null, "", "?projectId=p1");
		const start = Date.UTC(2026, 10, 3, 12) / 1000;
		const end = Date.UTC(2026, 10, 17, 12) / 1000;
		mockFetchSprints([
			SPRINT,
			{ ...SPRINT, id: "s2", name: "Sprint 2", startDate: start, endDate: end },
		]);
		render(<SprintManager />);
		await screen.findByText("Sprint 2");
		expect(screen.queryByText(/Start:/)).toBeNull();
		const rows = screen.getAllByTestId("sprint-dates");
		expect(rows).toHaveLength(1);
		expect(rows[0].textContent).toMatch(/Nov \d+.*→.*Nov \d+/);
	});

	it("does not fall back to the stored project id when no URL param is present — global mode lists every project (PROJ-723 superseded by global views)", async () => {
		localStorage.setItem("projektor-last-project-id", "p1");
		const calledUrls: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				calledUrls.push(String(url));
				const u = String(url);
				if (u.endsWith("/api/projects")) {
					return Promise.resolve({
						ok: true,
						json: () => Promise.resolve([PROJECT, { id: "p2", name: "Other", key: "OTH" }]),
					});
				}
				if (u.includes("/api/sprints")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve({ items: [SPRINT] }) });
				}
				return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
			})
		);
		render(<SprintManager />);
		expect(await screen.findByText("Sprint 1")).toBeTruthy();
		// The global list fetch carries no projectId query — nothing was scoped
		// to the stored project, and the stored id was left untouched.
		expect(calledUrls.some((u) => u.includes("/api/sprints") && u.includes("projectId="))).toBe(
			false
		);
		expect(calledUrls.some((u) => u.includes("p1") && u.includes("/api/projects/"))).toBe(false);
		expect(localStorage.getItem("projektor-last-project-id")).toBe("p1");
		localStorage.removeItem("projektor-last-project-id");
	});

	it("surfaces a failing global sprint list as an error, not the empty state", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				const u = String(url);
				if (u.endsWith("/api/projects")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve([PROJECT]) });
				}
				if (u.includes("/api/sprints")) {
					return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) });
				}
				return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
			})
		);
		render(<SprintManager />);
		expect((await screen.findByRole("alert")).textContent).toBe(
			"Couldn't load sprints. Try again."
		);
		expect(screen.queryByText(/No sprints yet/i)).toBeNull();
	});

	it("surfaces a failing scoped sprint list as an error, not the empty state", async () => {
		history.replaceState(null, "", "?projectId=p1");
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				const u = String(url);
				if (u.includes("/api/sprints")) {
					return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) });
				}
				if (u.endsWith("/api/projects")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve([PROJECT]) });
				}
				if (u.includes("/api/projects/")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve(PROJECT) });
				}
				return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
			})
		);
		render(<SprintManager />);
		expect((await screen.findByRole("alert")).textContent).toBe(
			"Couldn't load sprints. Try again."
		);
		expect(screen.queryByText(/No sprints yet/i)).toBeNull();
	});

	it("ignores a stale shared project error in global mode", async () => {
		projectError.value = "Project not found";
		mockFetchSprints();
		render(<SprintManager />);
		expect(await screen.findByText("Sprint 1")).toBeTruthy();
		expect(screen.queryByText("Project not found")).toBeNull();
	});

	it("does not render the velocity chart in global mode", async () => {
		mockFetchSprints([{ ...SPRINT, id: "s9", name: "Done sprint", status: "completed" }]);
		render(<SprintManager />);
		expect(await screen.findByText("Done sprint")).toBeTruthy();
		expect(screen.queryByRole("heading", { name: "Velocity" })).toBeNull();
	});

	it("groups sprints by project in global mode", async () => {
		const otherProject = { id: "p2", name: "Other", key: "OTH" };
		const otherSprint: Sprint = {
			...SPRINT,
			id: "s2",
			name: "Sprint 2",
			projectId: "p2",
		};
		mockFetchSprints([SPRINT, otherSprint], [PROJECT, otherProject]);
		render(<SprintManager />);
		expect(await screen.findByText("Sprint 1")).toBeTruthy();
		expect(screen.getByText("Sprint 2")).toBeTruthy();
		// Both project groups are headed by their project name.
		expect(screen.getByText("Projektor")).toBeTruthy();
		expect(screen.getByText("Other")).toBeTruthy();
		expect(screen.getByText("2 sprints")).toBeTruthy();
	});

	it("shows a project picker on the create form in global mode, and posts to the picked project", async () => {
		const otherProject = { id: "p2", name: "Other", key: "OTH" };
		const mockFetch = vi.fn().mockImplementation((url: string) => {
			const u = String(url);
			if (u.endsWith("/api/projects")) {
				return Promise.resolve({
					ok: true,
					json: () => Promise.resolve([PROJECT, otherProject]),
				});
			}
			if (u.includes("/api/sprints")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve({ items: [] }) });
			}
			return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
		});
		vi.stubGlobal("fetch", mockFetch);
		render(<SprintManager />);
		await screen.findByText(/No sprints yet/i);

		fireEvent.click(screen.getByRole("button", { name: /New sprint/i }));
		const picker = (await screen.findByLabelText(/Project/i)) as HTMLSelectElement;
		expect(picker.value).toBe("p1");
		fireEvent.change(picker, { target: { value: "p2" } });

		fireEvent.input(screen.getByLabelText(/Name/i), { target: { value: "Sprint 9" } });
		const form = screen.getByRole("button", { name: /Create sprint/i }).closest("form");
		if (!form) throw new Error("Create sprint form not found");
		fireEvent.submit(form);

		await waitFor(() => {
			const calls = mockFetch.mock.calls as [string, RequestInit][];
			const postCall = calls.find(
				([url, init]) => String(url).includes("/api/sprints") && init?.method === "POST"
			);
			expect(postCall).toBeDefined();
			if (!postCall) return;
			expect(JSON.parse(String(postCall[1].body)).projectId).toBe("p2");
		});
	});

	it("shows no project picker on the create form when scoped to one project", async () => {
		history.replaceState(null, "", "?projectId=p1");
		mockFetchSprints([]);
		render(<SprintManager />);
		await screen.findByText(/No sprints yet/i);

		fireEvent.click(screen.getByRole("button", { name: /New sprint/i }));
		await screen.findByText("New sprint");
		expect(screen.queryByLabelText(/Project/i)).toBeNull();
	});

	it("shows empty state when no sprints are returned", async () => {
		history.replaceState(null, "", "?projectId=p1");
		mockFetchSprints([]);
		render(<SprintManager />);
		expect(await screen.findByText(/No sprints yet/i)).toBeTruthy();
	});

	it("renders the create sprint form when '+ New sprint' is clicked", async () => {
		history.replaceState(null, "", "?projectId=p1");
		mockFetchSprints([]);
		render(<SprintManager />);
		await screen.findByText(/No sprints yet/i);

		fireEvent.click(screen.getByRole("button", { name: /New sprint/i }));
		expect(await screen.findByText("New sprint")).toBeTruthy();
		expect(screen.getByLabelText(/Name/i)).toBeTruthy();
	});

	it("calls POST /api/sprints when the create form is submitted", async () => {
		history.replaceState(null, "", "?projectId=p1");
		const mockFetch = vi.fn().mockImplementation((url: string) => {
			const u = String(url);
			if (u.endsWith("/api/projects")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve([PROJECT]) });
			}
			if (u.includes("/api/projects/")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve(PROJECT) });
			}
			return Promise.resolve({ ok: true, json: () => Promise.resolve({ items: [] }) });
		});
		vi.stubGlobal("fetch", mockFetch);

		render(<SprintManager />);
		await screen.findByText(/No sprints yet/i);

		fireEvent.click(screen.getByRole("button", { name: /New sprint/i }));
		await screen.findByText("New sprint");

		fireEvent.input(screen.getByLabelText(/Name/i), {
			target: { value: "Sprint 2" },
		});

		const form = screen.getByRole("button", { name: /Create sprint/i }).closest("form");
		if (!form) throw new Error("Create sprint form not found");
		fireEvent.submit(form);

		await waitFor(() => {
			const calls = mockFetch.mock.calls as [string, RequestInit][];
			const postCall = calls.find(
				([url, init]) => String(url).includes("/api/sprints") && init?.method === "POST"
			);
			expect(postCall).toBeDefined();
		});
	});
});

// PROJ-875: the create form's "YYYY-MM-DD" values are sent as unix seconds (the API
// schema's type), not raw strings — which used to fail with a 400.
describe("SprintManager after a client-side switch to another project (PROJ-1151)", () => {
	it("never fetches the previous project's sprints", async () => {
		const alpha = { id: "p-alpha", key: "ALPHA", name: "Alpha", slug: "alpha", color: null };
		const zulu = { id: "p-zulu", key: "ZULU", name: "Zulu", slug: "zulu", color: null };
		projectsList.value = [alpha, zulu];
		currentProject.value = alpha;
		projectReady.value = true;
		history.replaceState(null, "", "?projectId=p-zulu");
		const calledUrls: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				calledUrls.push(String(url));
				const u = String(url);
				if (u.includes("/api/projects/")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve(zulu) });
				}
				return Promise.resolve({
					ok: true,
					json: () => Promise.resolve({ items: [{ ...SPRINT, name: "Zulu Sprint" }] }),
				});
			})
		);

		render(<SprintManager />);

		expect(await screen.findByText("Zulu Sprint")).toBeTruthy();
		expect(calledUrls.filter((u) => u.includes("p-alpha"))).toEqual([]);
		expect(calledUrls).toContain("/api/sprints?projectId=p-zulu");
	});
});

describe("buildCreateSprintBody (PROJ-875)", () => {
	it("sends start/end dates as unix seconds at local midnight", async () => {
		const { buildCreateSprintBody } = await import("./SprintManager");
		const body = buildCreateSprintBody("p1", " Sprint 1 ", "", "2026-09-23", "2026-10-07");
		expect(body).toEqual({
			name: "Sprint 1",
			projectId: "p1",
			startDate: new Date(2026, 8, 23).getTime() / 1000,
			endDate: new Date(2026, 9, 7).getTime() / 1000,
		});
	});
});
