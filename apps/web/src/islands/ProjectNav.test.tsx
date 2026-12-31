// ProjectNav island — canonical mock-fetch test. ProjectNav reads the URL on mount and,
// if a project id/key is in the query, fetches it — set the URL with history.pushState
// first, stub fetch with vi.stubGlobal per case, then await findByText for the async update.
import { fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { render as preactRender } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderUiError } from "../i18n";
import { __resetProjectStoreForTests, URL_CANONICALISED } from "../lib/project-context";
import ProjectNav from "./ProjectNav";

const PROJECT: {
	id: string;
	key: string;
	name: string;
	slug: string;
	color: string | null;
} = { id: "p1", key: "PROJ", name: "Projektor", slug: "projektor", color: null };

function mockFetchProject(project: typeof PROJECT | null) {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockImplementation((url: string) => {
			if (String(url).endsWith("/api/projects?orderBy=recent")) {
				return Promise.resolve({
					ok: true,
					json: () => Promise.resolve(project ? [project] : []),
				});
			}
			return Promise.resolve({ ok: true, json: () => Promise.resolve(project) });
		})
	);
}

// Priority+ overflow: jsdom never computes real layout, so ProjectNav's width/tab
// measurements (nav.clientWidth, each tab span's offsetWidth) are 0 unless stubbed here.
// stubNavMeasurements fixes the nav's clientWidth and every tab's offsetWidth so the
// overflow math in ProjectNav is exercised deterministically.
let offsetWidthDescriptor: PropertyDescriptor | undefined;
let clientWidthDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
	__resetProjectStoreForTests();
	localStorage.clear();
	offsetWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
	clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
});

afterEach(() => {
	if (offsetWidthDescriptor)
		Object.defineProperty(HTMLElement.prototype, "offsetWidth", offsetWidthDescriptor);
	if (clientWidthDescriptor)
		Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidthDescriptor);
});

function stubNavMeasurements(containerWidth: number, tabWidth: number) {
	Object.defineProperty(HTMLElement.prototype, "clientWidth", {
		configurable: true,
		get(this: HTMLElement) {
			return this.getAttribute("aria-label") === "Project sections" ? containerWidth : 0;
		},
	});
	Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
		configurable: true,
		get(this: HTMLElement) {
			return this.querySelector?.("a")?.textContent?.trim() ? tabWidth : 0;
		},
	});
}

describe("ProjectNav", () => {
	it("has no All Projects mode: a list page with no project anywhere renders nothing (PROJ-1155)", async () => {
		window.history.pushState({}, "", "/sprints");
		mockFetchProject(PROJECT);
		const { container } = render(<ProjectNav pageLabel="Sprints" />);
		const { projectReady } = await import("../lib/project-context");
		await waitFor(() => expect(projectReady.value).toBe(true));
		expect(container.textContent).toBe("");
		expect(screen.queryByText("All Projects")).toBeNull();
		expect(screen.queryByText("Projektor")).toBeNull();
	});

	it("carries the in-memory project onto a page with no project in the URL", async () => {
		const { currentProject, projectReady } = await import("../lib/project-context");
		currentProject.value = { ...PROJECT };
		projectReady.value = true;
		window.history.pushState({}, "", "/feedback/src-1");
		render(<ProjectNav />);
		expect(await screen.findByText("Projektor")).toBeTruthy();
		expect(screen.getByRole("link", { name: "Sprints" }).getAttribute("href")).toBe(
			"/sprints?projectId=p1"
		);
	});

	it("never shows the previous page's Project not found while resolving a project that exists (PROJ-1155)", async () => {
		const { ensureProjectResolved, projectError } = await import("../lib/project-context");
		mockFetchProject(PROJECT);
		await ensureProjectResolved(undefined, "gone", undefined, false);
		expect(renderUiError(projectError.value)).toBe("Project not found");
		window.history.pushState({}, "", "/sprints?projectId=p1");
		render(<ProjectNav />);
		expect(screen.queryByRole("alert")).toBeNull();
		expect(await screen.findByText("Projektor")).toBeTruthy();
	});

	it("renders nothing on /issues without ?project=, which IssueList redirects", async () => {
		const { currentProject, projectReady } = await import("../lib/project-context");
		currentProject.value = { ...PROJECT };
		projectReady.value = true;
		window.history.pushState({}, "", "/issues?sprintId=s1");
		const { container } = render(<ProjectNav />);
		expect(container.textContent).toBe("");
	});

	it("renders nothing until mounted, even with a project in the store (PROJ-1130 hydration)", async () => {
		const { currentProject, projectReady } = await import("../lib/project-context");
		currentProject.value = { ...PROJECT };
		projectReady.value = true;
		window.history.pushState({}, "", "/sprints?projectId=p1");
		const host = document.createElement("div");
		preactRender(<ProjectNav />, host);
		expect(host.innerHTML).toBe("");
		preactRender(null, host);
	});

	it("resolves the project from a /projects/<KEY>/issues/<N>/… path", async () => {
		const ATLAS = {
			id: "p-atlas",
			key: "ATLAS",
			name: "Atlas - STK",
			slug: "atlas-stk",
			color: null,
		};
		const VODA = { id: "p-voda", key: "VODAFONE", name: "Vodafone", slug: "vodafone", color: null };
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				if (String(url).endsWith("/api/projects?orderBy=recent")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve([ATLAS, VODA]) });
				}
				return Promise.resolve({ ok: true, json: () => Promise.resolve(ATLAS) });
			})
		);
		try {
			window.history.pushState({}, "", "/projects/ATLAS/issues/3/quiz-ui");
			render(<ProjectNav />);
			expect(await screen.findByText("Atlas - STK")).toBeTruthy();
			expect(screen.getByText("ATLAS")).toBeTruthy();
			expect(screen.queryByText("Vodafone")).toBeNull();
			expect(screen.getByRole("link", { name: "Issues" }).getAttribute("href")).toBe(
				"/issues?project=ATLAS"
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("never shows a stale project that contradicts the URL hint", async () => {
		// The shared store still holds the previous page's project
		// (Vodafone) when the nav mounts on an Atlas issue: the first
		// render must not show it — the hinted project resolves instead.
		const { currentProject } = await import("../lib/project-context");
		const ATLAS = {
			id: "p-atlas",
			key: "ATLAS",
			name: "Atlas - STK",
			slug: "atlas-stk",
			color: null,
		};
		const VODA = { id: "p-voda", key: "VODAFONE", name: "Vodafone", slug: "vodafone", color: null };
		currentProject.value = { ...VODA };
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				if (String(url).endsWith("/api/projects?orderBy=recent")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve([ATLAS, VODA]) });
				}
				return Promise.resolve({ ok: true, json: () => Promise.resolve(ATLAS) });
			})
		);
		try {
			window.history.pushState({}, "", "/projects/ATLAS/issues/3/quiz-ui");
			render(<ProjectNav />);
			expect(screen.queryByText("Vodafone")).toBeNull();
			expect(await screen.findByText("Atlas - STK")).toBeTruthy();
			expect(screen.queryByText("Vodafone")).toBeNull();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("does not rewrite the URL when resolving the project on an issue detail path", async () => {
		window.history.pushState({}, "", "/projects/PROJ/issues/7/some-title");
		mockFetchProject(PROJECT);
		render(<ProjectNav />);
		expect(await screen.findByText("Projektor")).toBeTruthy();
		expect(window.location.search).toBe("");
	});

	it("resolves the project from a sprint board's pretty path and leaves the tab title to the board (PROJ-1187)", async () => {
		window.history.pushState({}, "", "/projects/PROJ/sprints/3/sprint-3");
		document.title = "Sprint 3 — PROJ";
		mockFetchProject(PROJECT);
		render(<ProjectNav pageLabel="Issues" />);
		expect(await screen.findByText("Projektor")).toBeTruthy();
		expect(window.location.search).toBe("");
		expect(screen.getByRole("link", { name: "Issues" }).getAttribute("aria-current")).toBe("page");
		await new Promise((r) => setTimeout(r, 0));
		expect(document.title).toBe("Sprint 3 — PROJ");
	});

	it("renders nothing — no sticky project, no error — on /issues/view?id=… with no project key yet", () => {
		// The /issues/view?id=<issue-uuid> entry carries no project key in
		// the URL (?id= is the issue id, not a project id). The header
		// waits for the issue to publish its own project; it must not
		// resolve the sticky fallback and must not error on the unknown id.
		window.history.pushState({}, "", "/issues/view?id=some-issue-uuid");
		const fetchMock = vi.fn().mockRejectedValue(new Error("must not fetch"));
		vi.stubGlobal("fetch", fetchMock);
		try {
			const { container } = render(<ProjectNav />);
			expect(container.textContent).toBe("");
			expect(fetchMock).not.toHaveBeenCalled();
			expect(screen.queryByRole("alert")).toBeNull();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("shows the header on /issues/view?id=… once the issue canonicalises the URL", async () => {
		window.history.pushState({}, "", "/issues/view?id=some-issue-uuid");
		mockFetchProject(PROJECT);
		render(<ProjectNav />);
		window.history.replaceState({}, "", "/projects/PROJ/issues/1/title");
		window.dispatchEvent(new Event(URL_CANONICALISED));
		expect(await screen.findByText("Projektor")).toBeTruthy();
	});

	it("renders the project name and key badge once the fetch resolves", async () => {
		window.history.pushState({}, "", "/issues?id=p1");
		mockFetchProject(PROJECT);
		render(<ProjectNav />);
		expect(await screen.findByText("Projektor")).toBeTruthy();
		expect(screen.getByText("PROJ")).toBeTruthy();
	});

	it("tints the key badge with the project's colour", async () => {
		window.history.pushState({}, "", "/issues?id=p1");
		mockFetchProject({ ...PROJECT, color: "#e5484d" });
		render(<ProjectNav />);
		await screen.findByText("Projektor");
		expect(screen.getByText("PROJ").style.borderColor).toBe("rgb(229, 72, 77)");
	});

	it("leaves the key badge untinted when the project has no colour", async () => {
		window.history.pushState({}, "", "/issues?id=p1");
		mockFetchProject(PROJECT);
		render(<ProjectNav />);
		await screen.findByText("Projektor");
		expect(screen.getByText("PROJ").style.borderColor).toBe("");
	});

	it("marks the tab matching the current pathname as active", async () => {
		window.history.pushState({}, "", "/issues?id=p1");
		mockFetchProject(PROJECT);
		render(<ProjectNav />);
		await screen.findByText("Projektor");
		// pathname is /issues, so the Issues tab gets aria-current="page".
		const issuesTab = screen.getByRole("link", { name: "Issues" });
		expect(issuesTab.getAttribute("aria-current")).toBe("page");
		const wikiTab = screen.getByRole("link", { name: "Wiki" });
		expect(wikiTab.getAttribute("aria-current")).toBeNull();
	});

	it("marks the tab active on a trailing-slash pathname, as a deployed instance serves it", async () => {
		window.history.pushState({}, "", "/issues/?id=p1");
		mockFetchProject(PROJECT);
		render(<ProjectNav />);
		await screen.findByText("Projektor");
		expect(screen.getByRole("link", { name: "Issues" }).getAttribute("aria-current")).toBe("page");
		expect(screen.getByRole("link", { name: "Wiki" }).getAttribute("aria-current")).toBeNull();
	});

	it("keeps the Feedback tab active on a source's page", async () => {
		window.history.pushState({}, "", "/feedback/view?sourceId=s1&projectId=p1");
		mockFetchProject(PROJECT);
		render(<ProjectNav />);
		await screen.findByText("Projektor");
		expect(screen.getByRole("link", { name: "Feedback" }).getAttribute("aria-current")).toBe(
			"page"
		);
		expect(screen.getByRole("link", { name: "Issues" }).getAttribute("aria-current")).toBeNull();
	});

	it("sets the document title to '<pageLabel> — <project name>' once resolved", async () => {
		window.history.pushState({}, "", "/epics?id=p1");
		mockFetchProject(PROJECT);
		render(<ProjectNav pageLabel="Epics" />);
		await screen.findByText("Projektor");
		expect(document.title).toBe("Epics — Projektor");
	});

	it("leaves the document title untouched when no pageLabel is given", async () => {
		document.title = "unchanged";
		window.history.pushState({}, "", "/issues?id=p1");
		mockFetchProject(PROJECT);
		render(<ProjectNav />);
		await screen.findByText("Projektor");
		expect(document.title).toBe("unchanged");
	});

	// jsdom doesn't compute layout, so this only proves the compacting classes are
	// present at render time — not that they actually shrink the nav in a real
	// viewport. See PROJ-346; real-viewport confirmation happens separately.
	it("applies compact-mobile classes to the header and tab row", async () => {
		window.history.pushState({}, "", "/issues?id=p1");
		mockFetchProject(PROJECT);
		render(<ProjectNav />);
		await screen.findByText("Projektor");

		const issuesTab = screen.getByRole("link", { name: "Issues" });
		expect(issuesTab.className).toContain("max-sm:px-2.5");

		const heading = screen.getByText("Projektor");
		expect(heading.className).toContain("max-sm:text-ui");
	});

	// PROJ-376: pretty project URLs (/projects/view/<slug>).
	it("resolves the project from a /projects/view/<slug> path with no query param", async () => {
		window.history.pushState({}, "", "/projects/view/projektor");
		mockFetchProject(PROJECT);
		render(<ProjectNav />);
		expect(await screen.findByText("Projektor")).toBeTruthy();
	});

	it("builds the Overview tab link and header link from the project's slug", async () => {
		window.history.pushState({}, "", "/issues?id=p1");
		mockFetchProject(PROJECT);
		render(<ProjectNav />);
		await screen.findByText("Projektor");
		const overviewTab = screen.getByRole("link", { name: "Overview" });
		expect(overviewTab.getAttribute("href")).toBe("/projects/view/projektor");
		const headerLink = screen.getByText("Projektor").closest("a");
		expect(headerLink?.getAttribute("href")).toBe("/projects/view/projektor");
	});

	it("marks Overview active when on its slug path, even without a matching plain-path tab", async () => {
		window.history.pushState({}, "", "/projects/view/projektor");
		mockFetchProject(PROJECT);
		render(<ProjectNav />);
		await screen.findByText("Projektor");
		const overviewTab = screen.getByRole("link", { name: "Overview" });
		expect(overviewTab.getAttribute("aria-current")).toBe("page");
	});

	it("renders no GlossaryHelp icon next to the Sprints or Epics tabs", async () => {
		window.history.pushState({}, "", "/issues?id=p1");
		mockFetchProject(PROJECT);
		render(<ProjectNav />);
		await screen.findByText("Projektor");
		expect(screen.queryByRole("button", { name: /about sprint/i })).toBeNull();
		expect(screen.queryByRole("button", { name: /about epic/i })).toBeNull();
	});

	it("scopes every tab to the current project", async () => {
		window.history.pushState({}, "", "/issues?id=p1");
		mockFetchProject(PROJECT);
		render(<ProjectNav />);
		await screen.findByText("Projektor");
		expect(screen.getByRole("link", { name: "Overview" }).getAttribute("href")).toBe(
			"/projects/view/projektor"
		);
		// Issues filters by project key; the rest resolve the project by id.
		expect(screen.getByRole("link", { name: "Issues" }).getAttribute("href")).toBe(
			"/issues?project=PROJ"
		);
		for (const label of ["Wiki", "Sprints", "Epics", "Metrics", "Feedback"]) {
			expect(screen.getByRole("link", { name: label }).getAttribute("href")).toBe(
				`/${label.toLowerCase()}?projectId=p1`
			);
		}
	});

	it("renders a Feedback tab linking to /feedback?projectId", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				const project = { id: "p1", key: "PROJ", name: "Proj", slug: null };
				if (String(url).endsWith("/api/projects?orderBy=recent")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve([project]) });
				}
				if (String(url).includes("/api/projects/")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve(project) });
				}
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			})
		);
		window.history.pushState({}, "", "/metrics?projectId=p1");
		render(<ProjectNav workspaceSlug="my-ws" />);
		const link = (await screen.findByText("Feedback")) as HTMLAnchorElement;
		expect(link.getAttribute("href")).toBe("/feedback?projectId=p1");
	});
});

describe("ProjectNav — Priority+ overflow menu", () => {
	it("renders every tab directly with no More trigger when they all fit", async () => {
		window.history.pushState({}, "", "/issues?id=p1");
		mockFetchProject(PROJECT);
		stubNavMeasurements(2000, 80);
		render(<ProjectNav />);
		await screen.findByText("Projektor");

		for (const label of ["Overview", "Issues", "Wiki", "Sprints", "Epics", "Metrics", "Feedback"]) {
			expect(screen.getByRole("link", { name: label })).toBeTruthy();
		}
		expect(screen.queryByRole("button", { name: /more/i })).toBeNull();
	});

	it("moves trailing tabs into the More menu once the nav is too narrow to fit them all", async () => {
		window.history.pushState({}, "", "/issues?id=p1");
		mockFetchProject(PROJECT);
		stubNavMeasurements(340, 90);
		render(<ProjectNav />);
		await screen.findByText("Projektor");

		expect(screen.getByRole("link", { name: "Overview" })).toBeTruthy();
		expect(screen.getByRole("link", { name: "Issues" })).toBeTruthy();
		expect(screen.queryByRole("link", { name: "Wiki" })).toBeNull();
		expect(screen.queryByRole("link", { name: "Feedback" })).toBeNull();

		const more = screen.getByRole("button", { name: /more/i });
		expect(more.getAttribute("aria-haspopup")).toBe("menu");
		expect(more.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("keeps tabs in the More menu when the fonts finish loading (PROJ-1318)", async () => {
		let fontsLoaded = () => {};
		const ready = new Promise<void>((resolve) => (fontsLoaded = resolve));
		Object.defineProperty(document, "fonts", { configurable: true, value: { ready } });
		window.history.pushState({}, "", "/issues?id=p1");
		mockFetchProject(PROJECT);
		stubNavMeasurements(340, 90);
		render(<ProjectNav />);
		await screen.findByRole("button", { name: /more/i });

		const added: Node[] = [];
		const observer = new MutationObserver((changes) => {
			for (const change of changes) added.push(...Array.from(change.addedNodes));
		});
		observer.observe(screen.getByRole("navigation"), { childList: true });
		stubNavMeasurements(340, 60);
		fontsLoaded();
		// The narrower font makes room for one more tab, and for no others.
		await screen.findByRole("link", { name: "Wiki" });
		observer.disconnect();
		Reflect.deleteProperty(document, "fonts");

		expect(added.map((node) => node.textContent)).toEqual(["Wiki"]);
		expect(screen.getByRole("button", { name: /more/i })).toBeTruthy();
	});

	it("collapses into More after an in-app navigation, when the store already holds the project (PROJ-1155)", async () => {
		const { currentProject, projectReady, projectsList } = await import("../lib/project-context");
		currentProject.value = { ...PROJECT };
		projectsList.value = [{ ...PROJECT }];
		projectReady.value = true;
		const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
		vi.stubGlobal("fetch", fetchMock);
		window.history.pushState({}, "", "/sprints?projectId=p1");
		stubNavMeasurements(340, 90);
		render(<ProjectNav />);
		await screen.findByText("Projektor");

		expect(await screen.findByRole("button", { name: /more/i })).toBeTruthy();
		expect(screen.queryByRole("link", { name: "Feedback" })).toBeNull();
		expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/projects/p1/view"]);
	});

	it("highlights the More trigger when the active tab has overflowed into the menu", async () => {
		window.history.pushState({}, "", "/feedback?id=p1");
		mockFetchProject(PROJECT);
		stubNavMeasurements(340, 90);
		render(<ProjectNav />);
		await screen.findByText("Projektor");

		const more = screen.getByRole("button", { name: /more/i });
		expect(more.getAttribute("aria-current")).toBe("true");

		fireEvent.click(more);
		const feedbackItem = screen.getByRole("menuitem", { name: "Feedback" });
		expect(feedbackItem.getAttribute("aria-current")).toBe("page");
	});

	it("opens the menu with hidden tabs' project-scoped hrefs, and closes it on selection", async () => {
		window.history.pushState({}, "", "/issues?id=p1");
		mockFetchProject(PROJECT);
		stubNavMeasurements(340, 90);
		render(<ProjectNav />);
		await screen.findByText("Projektor");

		fireEvent.click(screen.getByRole("button", { name: /more/i }));
		const menu = screen.getByRole("menu", { name: "More project sections" });
		expect(menu).toBeTruthy();

		const wikiItem = screen.getByRole("menuitem", { name: "Wiki" });
		expect(wikiItem.getAttribute("href")).toBe("/wiki?projectId=p1");
		const feedbackItem = screen.getByRole("menuitem", { name: "Feedback" });
		expect(feedbackItem.getAttribute("href")).toBe("/feedback?projectId=p1");

		fireEvent.click(wikiItem);
		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("renders no GlossaryHelp icon for Sprints or Epics inside the More menu", async () => {
		window.history.pushState({}, "", "/issues?id=p1");
		mockFetchProject(PROJECT);
		stubNavMeasurements(340, 90);
		render(<ProjectNav />);
		await screen.findByText("Projektor");

		fireEvent.click(screen.getByRole("button", { name: /more/i }));
		expect(screen.getByRole("menu")).toBeTruthy();
		expect(screen.queryByRole("button", { name: /about sprint/i })).toBeNull();
		expect(screen.queryByRole("button", { name: /about epic/i })).toBeNull();
	});

	it("closes the menu on Escape and on an outside click", async () => {
		window.history.pushState({}, "", "/issues?id=p1");
		mockFetchProject(PROJECT);
		stubNavMeasurements(340, 90);
		render(<ProjectNav />);
		await screen.findByText("Projektor");

		fireEvent.click(screen.getByRole("button", { name: /more/i }));
		expect(screen.getByRole("menu")).toBeTruthy();
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.queryByRole("menu")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: /more/i }));
		expect(screen.getByRole("menu")).toBeTruthy();
		fireEvent.mouseDown(document.body);
		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("renders the same first frame regardless of the window location", () => {
		const firstFrame = (url: string) => {
			window.history.pushState({}, "", url);
			const host = document.createElement("div");
			preactRender(<ProjectNav />, host);
			const html = host.innerHTML;
			preactRender(null, host);
			return html;
		};
		const bare = firstFrame("/somewhere-else");
		expect(firstFrame("/issues")).toBe(bare);
		expect(firstFrame("/projects/WEB/issues/3/x")).toBe(bare);
		expect(bare).toBe("");
	});
});

describe("ProjectNav — recording the view (PROJ-1197)", () => {
	const OTHER = { ...PROJECT, id: "p2", key: "OTHR", name: "Other", slug: "other" };

	function mockFetch(viewResponse: () => Promise<unknown>) {
		const mock = vi.fn().mockImplementation((url: string) => {
			if (String(url).endsWith("/view")) return viewResponse();
			return Promise.resolve({ ok: true, json: () => Promise.resolve([PROJECT, OTHER]) });
		});
		vi.stubGlobal("fetch", mock);
		return () =>
			mock.mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => String(url));
	}

	async function open(path: string, name: string) {
		window.history.pushState({}, "", path);
		const view = render(<ProjectNav />);
		await screen.findByText(name);
		view.unmount();
	}

	it.each([
		["/projects/view/projektor"],
		["/issues?project=PROJ"],
		["/projects/PROJ/sprints/3/name"],
		["/projects/PROJ/issues/7/title"],
		["/wiki?projectId=p1"],
	])("records the project opened at %s", async (path) => {
		const posts = mockFetch(() => Promise.resolve({ ok: true, status: 204 }));
		await open(path, "Projektor");
		expect(posts()).toEqual(["/api/projects/p1/view"]);
	});

	it("records once per project while moving between its pages, and again after a switch", async () => {
		const posts = mockFetch(() => Promise.resolve({ ok: true, status: 204 }));
		await open("/issues?project=PROJ", "Projektor");
		await open("/sprints?projectId=p1", "Projektor");
		await open("/issues?project=OTHR", "Other");
		await open("/issues?project=PROJ", "Projektor");
		expect(posts()).toEqual([
			"/api/projects/p1/view",
			"/api/projects/p2/view",
			"/api/projects/p1/view",
		]);
	});

	it("tries again on the next page after a failed recording", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const posts = mockFetch(() =>
			Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) })
		);
		await open("/issues?project=PROJ", "Projektor");
		await waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
		await open("/sprints?projectId=p1", "Projektor");
		expect(posts()).toEqual(["/api/projects/p1/view", "/api/projects/p1/view"]);
		await waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
		warn.mockRestore();
	});

	it("still renders, and logs, when recording fails", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		mockFetch(() => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) }));
		window.history.pushState({}, "", "/issues?project=PROJ");
		render(<ProjectNav />);
		expect(await screen.findByText("Projektor")).toBeTruthy();
		await waitFor(() => expect(warn).toHaveBeenCalled());
		warn.mockRestore();
	});
});
