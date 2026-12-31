import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetProjectStoreForTests, currentProject } from "../lib/project-context";
import { recordPreviousPage } from "../utils/previous-page";
import IssueDetail from "./IssueDetail";

// PROJ-344: on mobile the two-column body collapses to a column (items-start),
// so the main column must be pinned to full width — otherwise it grows to its
// widest child (a wide table / long code line) and the whole page overflows,
// leaving BodySection's own overflow-x-auto with nothing to scroll against.
describe("IssueDetail — mobile main-column width", () => {
	it("pins the main column to full width on mobile so wide body content can't widen the page", () => {
		const source = readFileSync(join(__dirname, "IssueDetail.tsx"), "utf-8");
		expect(source).toMatch(/class="flex-1 min-w-0 max-sm:w-full"/);
	});

	// Status/priority/assignee are what you open an issue on a phone to check or change;
	// they must lead the stacked column, not sit below the comment composer.
	it("puts the properties sidebar first in DOM order, shown on the right on desktop", () => {
		const source = readFileSync(join(__dirname, "IssueDetail.tsx"), "utf-8");
		// DOM order = phone visual order = keyboard/screen-reader order (WCAG 1.3.2, 2.4.3).
		expect(source.indexOf('data-testid="issue-sidebar"')).toBeLessThan(
			source.indexOf("── Main column ──")
		);
		// No CSS reordering on phones that would desync focus order from what's seen.
		expect(source).not.toMatch(/max-sm:order-first/);
		// Desktop keeps the sidebar on the right.
		expect(source).toMatch(/class="flex flex-row-reverse gap-8 items-start max-sm:flex-col"/);
	});
});

// ─── Fixtures ────────────────────────────────────────────────────────────────

const EPIC_DATA = {
	id: "epic-1",
	number: 5,
	title: "Big Epic",
	body: null,
	priority: "high",
	assignee_id: null,
	assignee_name: null,
	parent_id: null,
	project_key: "PROJ",
	project_name: "Project",
	type_key: "epic",
	type_name: "Epic",
	status_id: "st-todo",
	status_key: "todo",
	status_name: "Todo",
	status_category: "todo",
	created_at: 1000,
	updated_at: 1000,
	customFields: [],
};

const CHILD_ISSUE_DATA = {
	id: "child-1",
	number: 6,
	title: "Child Task",
	body: null,
	priority: "medium",
	assignee_id: null,
	assignee_name: null,
	parent_id: "epic-1",
	project_key: "PROJ",
	project_name: "Project",
	type_key: null,
	type_name: null,
	status_id: "st-todo",
	status_key: "todo",
	status_name: "Todo",
	status_category: "todo",
	created_at: 1000,
	updated_at: 1000,
	customFields: [],
};

const PLAIN_ISSUE_DATA = {
	id: "plain-1",
	number: 7,
	title: "Plain Task",
	body: null,
	priority: "low",
	assignee_id: null,
	assignee_name: null,
	parent_id: null,
	project_key: "PROJ",
	project_name: "Project",
	type_key: null,
	type_name: null,
	status_id: "st-todo",
	status_key: "todo",
	status_name: "Todo",
	status_category: "todo",
	created_at: 1000,
	updated_at: 1000,
	customFields: [],
};

const STORY_PARENT_DATA = {
	id: "story-1",
	number: 3,
	title: "A Story",
	body: null,
	priority: "medium",
	assignee_id: null,
	assignee_name: null,
	parent_id: null,
	project_key: "PROJ",
	project_name: "Project",
	type_key: "story",
	type_name: "Story",
	status_id: "st-todo",
	status_key: "todo",
	status_name: "Todo",
	status_category: "todo",
	created_at: 1000,
	updated_at: 1000,
	customFields: [],
};

const CHILD_OF_STORY_DATA = {
	id: "child-2",
	number: 8,
	title: "Task Under Story",
	body: null,
	priority: "low",
	assignee_id: null,
	assignee_name: null,
	parent_id: "story-1",
	project_key: "PROJ",
	project_name: "Project",
	type_key: null,
	type_name: null,
	status_id: "st-todo",
	status_key: "todo",
	status_name: "Todo",
	status_category: "todo",
	created_at: 1000,
	updated_at: 1000,
	customFields: [],
};

interface IssueFixture {
	id: string;
	number: number;
	title: string;
	body: string | null;
	priority: string;
	assignee_id: string | null;
	assignee_name: string | null;
	parent_id: string | null;
	project_id?: string | null;
	project_key: string | null;
	project_name: string | null;
	type_key: string | null;
	type_name: string | null;
	status_id: string | null;
	status_key: string | null;
	status_name: string | null;
	status_category: string | null;
	created_at: number;
	updated_at: number;
	customFields: unknown[];
}

function setupFetch(issueData: IssueFixture, parentData?: IssueFixture) {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockImplementation((url: string) => {
			const u = String(url);
			if (u.includes("/comments")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			}
			if (u.includes("/links")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			}
			if (u.includes("task-statuses")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			}
			if (u.includes("task-types")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			}
			// Parent fetch: /api/issues/<parent_id>
			if (parentData && issueData.parent_id && u.endsWith(`/api/issues/${issueData.parent_id}`)) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve(parentData) });
			}
			// Child list
			if (u.includes("?parentId=")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve({ items: [] }) });
			}
			// Main issue
			return Promise.resolve({ ok: true, json: () => Promise.resolve(issueData) });
		})
	);
}

// ─── Setup / teardown ────────────────────────────────────────────────────────

beforeEach(() => {
	localStorage.clear();
	history.replaceState(null, "", "/");
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	localStorage.clear();
});

// ─── Parent badge ─────────────────────────────────────────────────────────────

describe("parent badge in IssueDetail", () => {
	it("shows the parent badge with epic styling when the parent type_key is 'epic'", async () => {
		setupFetch(CHILD_ISSUE_DATA, EPIC_DATA);
		render(<IssueDetail issueId="child-1" />);

		await waitFor(() => {
			expect(screen.getByText(/Epic:/i)).toBeDefined();
			expect(screen.getByText(/PROJ-5/)).toBeDefined();
			expect(screen.getByText(/Big Epic/)).toBeDefined();
		});
	});

	it("does not show any parent badge when the issue has no parent", async () => {
		setupFetch(PLAIN_ISSUE_DATA);
		render(<IssueDetail issueId="plain-1" />);

		await waitFor(() => screen.getByText("Plain Task"));

		expect(screen.queryByText(/Epic:/i)).toBeNull();
		expect(screen.queryByText(/Story:/i)).toBeNull();
	});

	it("shows the parent badge for a non-epic parent using the parent's type_name", async () => {
		setupFetch(CHILD_OF_STORY_DATA, STORY_PARENT_DATA);
		render(<IssueDetail issueId="child-2" />);

		await waitFor(() => {
			expect(screen.getByText(/Story:/i)).toBeDefined();
			expect(screen.getByText(/PROJ-3/)).toBeDefined();
			expect(screen.getByText(/A Story/)).toBeDefined();
		});

		// Epic-specific text must not appear
		expect(screen.queryByText(/Epic:/i)).toBeNull();
	});
});

// ─── URL path parsing ─────────────────────────────────────────────────────────

describe("URL path parsing (pretty-URL fallback)", () => {
	it("resolves issue from /projects/KEY/issues/N/title when no issueId prop is provided", async () => {
		history.replaceState(null, "", "/projects/PROJ/issues/87/some-title");

		const mockFetch = vi.fn().mockImplementation((url: string) => {
			const u = String(url);
			if (u.includes("/comments"))
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			if (u.includes("/links"))
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			if (u.includes("task-statuses"))
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			if (u.includes("?parentId="))
				return Promise.resolve({ ok: true, json: () => Promise.resolve({ items: [] }) });
			// Ref lookup: GET /api/issues/PROJ-87 returns the whole issue, not just its id
			if (u.endsWith("/api/issues/PROJ-87")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve(PLAIN_ISSUE_DATA) });
			}
			// Full issue fetch by UUID
			return Promise.resolve({ ok: true, json: () => Promise.resolve(PLAIN_ISSUE_DATA) });
		});
		vi.stubGlobal("fetch", mockFetch);

		render(<IssueDetail />);

		expect(await screen.findByText("Plain Task")).toBeTruthy();

		// The ref-lookup call must have been made
		const calls = (mockFetch.mock.calls as [string, unknown][]).map(([u]) => String(u));
		expect(calls.some((u) => u.endsWith("/api/issues/PROJ-87"))).toBe(true);
	});

	it("does NOT parse the URL path when an issueId prop is already provided", async () => {
		history.replaceState(null, "", "/projects/OTHER/issues/99/ignore-this");

		const mockFetch = makeFetchForDetail(PLAIN_ISSUE_DATA);
		vi.stubGlobal("fetch", mockFetch);

		// issueId prop supplied directly — path must be ignored
		render(<IssueDetail issueId="plain-1" />);

		await waitFor(() => screen.getByText("Plain Task"));

		const calls = (mockFetch.mock.calls as [string, unknown][]).map(([u]) => String(u));
		expect(calls.some((u) => u.endsWith("/api/issues/OTHER-99"))).toBe(false);
	});
});

// ─── Publishes the issue's project to the shared store (custom.11) ────────
// On the /issues/view?id=… entry the URL carries no project key until the
// issue loads and canonicalises the address bar, and ProjectNav deliberately
// does not resolve from the sticky fallback there — so the issue publishes
// its own project for the page header instead.
describe("publishes the issue's project to the shared project store", () => {
	const ATLAS_ISSUE: IssueFixture = {
		...PLAIN_ISSUE_DATA,
		id: "atlas-issue-1",
		number: 3,
		title: "Atlas Task",
		project_id: "p-atlas",
		project_key: "ATLAS",
		project_name: "Atlas - STK",
	};

	beforeEach(() => {
		__resetProjectStoreForTests();
	});

	afterEach(() => {
		__resetProjectStoreForTests();
	});

	it("sets the shared project to the issue's own project once the issue loads", async () => {
		setupFetch(ATLAS_ISSUE);
		render(<IssueDetail issueId="atlas-issue-1" />);

		await waitFor(() => screen.getByText("Atlas Task"));
		await waitFor(() => {
			expect(currentProject.value?.id).toBe("p-atlas");
			expect(currentProject.value?.key).toBe("ATLAS");
			expect(currentProject.value?.name).toBe("Atlas - STK");
		});
	});

	it("replaces a stale different project in the store with the issue's own project", async () => {
		currentProject.value = {
			id: "p-voda",
			key: "VODAFONE",
			name: "Vodafone",
			slug: "vodafone",
			color: null,
		};
		setupFetch(ATLAS_ISSUE);
		render(<IssueDetail issueId="atlas-issue-1" />);

		await waitFor(() => screen.getByText("Atlas Task"));
		await waitFor(() => expect(currentProject.value?.id).toBe("p-atlas"));
		expect(currentProject.value?.name).toBe("Atlas - STK");
	});

	it("does not overwrite a full summary for the same project with the partial one", async () => {
		currentProject.value = {
			id: "p-atlas",
			key: "ATLAS",
			name: "Atlas - STK",
			slug: "atlas-stk",
			color: "#0369a1",
		};
		setupFetch(ATLAS_ISSUE);
		render(<IssueDetail issueId="atlas-issue-1" />);

		await waitFor(() => screen.getByText("Atlas Task"));
		// The publish must leave the already-resolved summary alone — the
		// slug and colour it carries would otherwise be lost.
		await waitFor(() => expect(currentProject.value?.id).toBe("p-atlas"));
		expect(currentProject.value?.slug).toBe("atlas-stk");
		expect(currentProject.value?.color).toBe("#0369a1");
	});
});

// ─── PROJ-98: workspace-slug header contract ──────────────────────────────────

function makeFetchForDetail(issueData: IssueFixture) {
	return vi.fn().mockImplementation((url: string) => {
		const u = String(url);
		if (u.includes("/comments"))
			return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
		if (u.includes("/links")) return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
		if (u.includes("task-statuses"))
			return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
		if (u.includes("?parentId="))
			return Promise.resolve({ ok: true, json: () => Promise.resolve({ items: [] }) });
		return Promise.resolve({ ok: true, json: () => Promise.resolve(issueData) });
	});
}

// ─── PROJ-226: tab title reflects the loaded issue ────────────────────────────

describe("document title (PROJ-226)", () => {
	it("sets the tab title to '<ref> - <title>' once the issue loads", async () => {
		setupFetch(PLAIN_ISSUE_DATA);
		render(<IssueDetail issueId="plain-1" />);

		await waitFor(() => {
			expect(document.title).toBe("PROJ-7 - Plain Task");
		});
	});
});

describe("workspace-slug header contract (PROJ-98)", () => {
	it("includes X-Workspace-Slug header when workspaceSlug prop is passed", async () => {
		const mockFetch = makeFetchForDetail(PLAIN_ISSUE_DATA);
		vi.stubGlobal("fetch", mockFetch);

		render(<IssueDetail issueId="plain-1" workspaceSlug="my-workspace" />);
		await waitFor(() => screen.getByText("Plain Task"));

		const calls = mockFetch.mock.calls as [string, RequestInit][];
		// Every call must carry the slug; spot-check the primary issue fetch
		const issueCall = calls.find(
			([url]) => String(url).includes("/api/issues/plain-1") && !String(url).includes("?")
		);
		expect(issueCall).toBeDefined();
		const headers = (issueCall?.[1].headers as Record<string, string>) ?? {};
		expect(headers["X-Workspace-Slug"]).toBe("my-workspace");
	});

	it("omits X-Workspace-Slug header when workspaceSlug prop is not passed", async () => {
		const mockFetch = makeFetchForDetail(PLAIN_ISSUE_DATA);
		vi.stubGlobal("fetch", mockFetch);

		render(<IssueDetail issueId="plain-1" />);
		await waitFor(() => screen.getByText("Plain Task"));

		const calls = mockFetch.mock.calls as [string, RequestInit][];
		for (const [, init] of calls) {
			const headers = (init?.headers as Record<string, string>) ?? {};
			expect(headers["X-Workspace-Slug"]).toBeUndefined();
		}
	});

	it("does NOT read workspace slug from localStorage — stale value never appears in fetch headers", async () => {
		localStorage.setItem("workspace-slug", "stale-slug");

		const mockFetch = makeFetchForDetail(PLAIN_ISSUE_DATA);
		vi.stubGlobal("fetch", mockFetch);

		render(<IssueDetail issueId="plain-1" workspaceSlug="real-slug" />);
		await waitFor(() => screen.getByText("Plain Task"));

		const calls = mockFetch.mock.calls as [string, RequestInit][];
		for (const [, init] of calls) {
			const headers = (init?.headers as Record<string, string>) ?? {};
			expect(headers["X-Workspace-Slug"]).not.toBe("stale-slug");
			if (headers["X-Workspace-Slug"] !== undefined) {
				expect(headers["X-Workspace-Slug"]).toBe("real-slug");
			}
		}
	});
});

// ─── PROJ-431: first-paint path ───────────────────────────────────────────────

describe("PROJ-431 — first paint", () => {
	// /api/issues/KEY-N returns the same payload as /api/issues/{uuid}, so the resolve
	// step already holds a complete issue. Refetching by UUID before rendering put a
	// second serial round trip (~1.3s on mobile) in front of first paint.
	it("renders from the resolve response without waiting for the UUID-keyed refetch", async () => {
		history.replaceState(null, "", "/projects/PROJ/issues/7/plain-task");

		let releaseRefetch: (() => void) | undefined;
		const refetchGate = new Promise<void>((r) => {
			releaseRefetch = r;
		});
		let uuidFetches = 0;

		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				const u = String(url);
				if (u.includes("/comments") || u.includes("/links")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
				}
				if (u.includes("task-statuses") || u.includes("/api/files")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
				}
				if (u.endsWith("/api/issues/PROJ-7")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve(PLAIN_ISSUE_DATA) });
				}
				if (u.endsWith("/api/issues/plain-1")) {
					uuidFetches++;
					// Never settles until released — if render waited on it, nothing would paint.
					return refetchGate.then(() => ({
						ok: true,
						json: () => Promise.resolve(PLAIN_ISSUE_DATA),
					}));
				}
				return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
			})
		);

		render(<IssueDetail />);

		await waitFor(() => expect(screen.getByText("Plain Task")).toBeDefined());
		// PROJ-438: was 1 — the resolve response already *is* the issue, so the UUID-keyed
		// fetch was a second copy of a payload we held, 100ms behind the first.
		expect(uuidFetches).toBe(0);
		releaseRefetch?.();
	});

	// The page used to gate on Promise.all over all seven requests, so title and body
	// waited behind /api/files, /api/task-statuses and /api/workspaces/{slug}.
	it("paints the issue before the secondary requests settle", async () => {
		let releaseSecondary: (() => void) | undefined;
		const secondaryGate = new Promise<void>((r) => {
			releaseSecondary = r;
		});

		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				const u = String(url);
				if (u.endsWith("/api/issues/plain-1")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve(PLAIN_ISSUE_DATA) });
				}
				// Everything else — statuses, files, links, comments, members — hangs.
				return secondaryGate.then(() => ({ ok: true, json: () => Promise.resolve([]) }));
			})
		);

		render(<IssueDetail issueId="plain-1" />);

		// The full view is on screen (title + breadcrumb), not the page-level placeholder.
		// Individual sections may still show their own loading state — that's the point.
		await waitFor(() => expect(screen.getByText("Plain Task")).toBeDefined());
		expect(screen.getByRole("article")).toBeDefined();
		releaseSecondary?.();
	});

	// issueId is empty for the whole resolve round trip, so the "no issue ID" branch
	// used to render as a ~1.3s error flash on the canonical pretty URL.
	it("shows a loading state, not 'No issue ID provided', while resolving a pretty URL", async () => {
		history.replaceState(null, "", "/projects/PROJ/issues/7/plain-task");

		let release: ((v: unknown) => void) | undefined;
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation(
				() =>
					new Promise((r) => {
						release = r;
					})
			)
		);

		render(<IssueDetail />);

		await waitFor(() => expect(screen.getByText(/Loading/)).toBeDefined());
		expect(screen.queryByText(/No issue ID provided/)).toBeNull();
		release?.({ ok: true, json: () => Promise.resolve(PLAIN_ISSUE_DATA) });
	});

	it("still reports 'No issue ID provided' when there is genuinely nothing to resolve", async () => {
		history.replaceState(null, "", "/issues/view");
		vi.stubGlobal("fetch", vi.fn());

		render(<IssueDetail />);

		await waitFor(() => expect(screen.getByText(/No issue ID provided/)).toBeDefined());
	});
});

describe("canonical URL keeps the router's history state (PROJ-1137)", () => {
	it("rewrites the address bar without wiping history.state", async () => {
		const routerState = { index: 3, scrollX: 0, scrollY: 0 };
		history.replaceState(routerState, "", "/issues/view?id=plain-1");
		setupFetch(PLAIN_ISSUE_DATA);

		render(<IssueDetail issueId="plain-1" />);

		await waitFor(() => expect(window.location.pathname).toMatch(/^\/projects\/PROJ\/issues\/7\//));
		expect(history.state).toEqual(routerState);
	});
});

// ─── PROJ-438: critical path ──────────────────────────────────────────────────

describe("PROJ-438 — critical path", () => {
	function stubFetch(impl?: (url: string) => unknown) {
		const mock = vi.fn().mockImplementation((url: string) => {
			const u = String(url);
			const custom = impl?.(u);
			if (custom) return custom;
			if (u.endsWith("/api/issues/PROJ-7")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve(PLAIN_ISSUE_DATA) });
			}
			if (u.endsWith("/api/issues/plain-1")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve(PLAIN_ISSUE_DATA) });
			}
			return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
		});
		vi.stubGlobal("fetch", mock);
		return mock;
	}

	// Comments and links used to wait for the ref→UUID resolve to come back before they
	// could name the issue. They accept the ref now, so they go out on it.
	it("requests comments and links by ref, without waiting for the UUID", async () => {
		history.replaceState(null, "", "/projects/PROJ/issues/7/plain-task");

		// The resolve never settles: anything that fired anyway did so without the UUID.
		const mock = stubFetch((u) =>
			u.endsWith("/api/issues/PROJ-7") ? new Promise(() => {}) : undefined
		);

		render(<IssueDetail />);

		await waitFor(() => {
			const calls = (mock.mock.calls as [string][]).map(([u]) => String(u));
			expect(calls).toContain("/api/issues/PROJ-7/comments");
			expect(calls).toContain("/api/issues/PROJ-7/links");
		});
	});

	// The whole reason readKey is set once and never swapped: keying these on the UUID as
	// soon as it landed would fetch every one of them a second time.
	it("does not re-request comments or links once the UUID resolves", async () => {
		history.replaceState(null, "", "/projects/PROJ/issues/7/plain-task");
		const mock = stubFetch();

		render(<IssueDetail />);
		await waitFor(() => expect(screen.getByText("Plain Task")).toBeDefined());

		const calls = (mock.mock.calls as [string][]).map(([u]) => String(u));
		expect(calls.filter((u) => u.endsWith("/comments"))).toHaveLength(1);
		expect(calls.filter((u) => u.endsWith("/links"))).toHaveLength(1);
	});

	// Attachments render below body, children and relations, and were the slowest call in
	// the mount fan-out. They must not be in flight before the issue paints.
	it("does not request attachments before the issue is on screen", async () => {
		history.replaceState(null, "", "/projects/PROJ/issues/7/plain-task");
		const mock = stubFetch();

		render(<IssueDetail />);
		await waitFor(() => expect(screen.getByText("Plain Task")).toBeDefined());

		const atFirstPaint = (mock.mock.calls as [string][]).map(([u]) => String(u));
		expect(atFirstPaint.some((u) => u.includes("/api/files"))).toBe(false);

		// …but they do still arrive.
		await waitFor(() => {
			const later = (mock.mock.calls as [string][]).map(([u]) => String(u));
			expect(later.some((u) => u.includes("/api/files"))).toBe(true);
		});
	});

	describe("inline prefetch handoff", () => {
		afterEach(() => {
			delete (window as unknown as Record<string, unknown>).__projektorIssuePrefetch;
		});

		it("uses the prefetched response instead of issuing its own request", async () => {
			history.replaceState(null, "", "/projects/PROJ/issues/7/plain-task");
			(window as unknown as Record<string, unknown>).__projektorIssuePrefetch = {
				key: "PROJ-7",
				t: Date.now(),
				response: Promise.resolve({
					ok: true,
					json: () => Promise.resolve(PLAIN_ISSUE_DATA),
				}),
			};
			const mock = stubFetch();

			render(<IssueDetail />);
			await waitFor(() => expect(screen.getByText("Plain Task")).toBeDefined());

			const calls = (mock.mock.calls as [string][]).map(([u]) => String(u));
			expect(calls).not.toContain("/api/issues/PROJ-7");
		});

		// A prefetch that 401s or 404s must not become the user's error. apiFetch owns
		// re-authentication (PROJ-430); the prefetch deliberately knows nothing about it.
		it("falls back to a normal fetch when the prefetch came back non-ok", async () => {
			history.replaceState(null, "", "/projects/PROJ/issues/7/plain-task");
			(window as unknown as Record<string, unknown>).__projektorIssuePrefetch = {
				key: "PROJ-7",
				t: Date.now(),
				response: Promise.resolve({ ok: false, status: 401 }),
			};
			const mock = stubFetch();

			render(<IssueDetail />);
			await waitFor(() => expect(screen.getByText("Plain Task")).toBeDefined());

			const calls = (mock.mock.calls as [string][]).map(([u]) => String(u));
			expect(calls).toContain("/api/issues/PROJ-7");
		});

		// Stale handoff from a previous page — must never be served for a different issue.
		it("ignores a prefetch that was issued for a different issue", async () => {
			history.replaceState(null, "", "/projects/PROJ/issues/7/plain-task");
			(window as unknown as Record<string, unknown>).__projektorIssuePrefetch = {
				key: "PROJ-999",
				t: Date.now(),
				response: Promise.resolve({
					ok: true,
					json: () => Promise.resolve({ ...PLAIN_ISSUE_DATA, title: "Wrong Issue" }),
				}),
			};
			const mock = stubFetch();

			render(<IssueDetail />);
			await waitFor(() => expect(screen.getByText("Plain Task")).toBeDefined());

			expect(screen.queryByText("Wrong Issue")).toBeNull();
			const calls = (mock.mock.calls as [string][]).map(([u]) => String(u));
			expect(calls).toContain("/api/issues/PROJ-7");
		});
	});
});

// The ?id=<uuid> form gets the same prefetch — the inline script keys on whichever
// identifier the URL carries, and this is the fetch that would otherwise duplicate it.
describe("PROJ-438 — prefetch on the ?id= form", () => {
	afterEach(() => {
		delete (window as unknown as Record<string, unknown>).__projektorIssuePrefetch;
	});

	it("claims a prefetch keyed by UUID instead of refetching", async () => {
		(window as unknown as Record<string, unknown>).__projektorIssuePrefetch = {
			key: "plain-1",
			t: Date.now(),
			response: Promise.resolve({ ok: true, json: () => Promise.resolve(PLAIN_ISSUE_DATA) }),
		};
		const mock = makeFetchForDetail(PLAIN_ISSUE_DATA);
		vi.stubGlobal("fetch", mock);

		render(<IssueDetail issueId="plain-1" />);
		await waitFor(() => expect(screen.getByText("Plain Task")).toBeDefined());

		const calls = (mock.mock.calls as [string][]).map(([u]) => String(u));
		expect(calls).not.toContain("/api/issues/plain-1");
	});
});

// A handoff nobody claims outlives the page that made it — ClientRouter swaps the body,
// not the window — and a seeded issue skips the refetch, so a stale claim would never be
// corrected. Bounded by age rather than trusted.
describe("PROJ-438 — stale prefetch handoff", () => {
	afterEach(() => {
		delete (window as unknown as Record<string, unknown>).__projektorIssuePrefetch;
	});

	it("ignores a handoff older than the freshness bound and fetches instead", async () => {
		history.replaceState(null, "", "/projects/PROJ/issues/7/plain-task");
		(window as unknown as Record<string, unknown>).__projektorIssuePrefetch = {
			key: "PROJ-7",
			t: Date.now() - 60_000,
			response: Promise.resolve({
				ok: true,
				json: () => Promise.resolve({ ...PLAIN_ISSUE_DATA, title: "Hour-old Title" }),
			}),
		};
		const mock = makeFetchForDetail(PLAIN_ISSUE_DATA);
		vi.stubGlobal("fetch", mock);

		render(<IssueDetail />);
		await waitFor(() => expect(screen.getByText("Plain Task")).toBeDefined());

		expect(screen.queryByText("Hour-old Title")).toBeNull();
		const calls = (mock.mock.calls as [string][]).map(([u]) => String(u));
		expect(calls).toContain("/api/issues/PROJ-7");
	});

	it("still uses a handoff issued moments ago", async () => {
		history.replaceState(null, "", "/projects/PROJ/issues/7/plain-task");
		(window as unknown as Record<string, unknown>).__projektorIssuePrefetch = {
			key: "PROJ-7",
			t: Date.now() - 200,
			response: Promise.resolve({ ok: true, json: () => Promise.resolve(PLAIN_ISSUE_DATA) }),
		};
		const mock = makeFetchForDetail(PLAIN_ISSUE_DATA);
		vi.stubGlobal("fetch", mock);

		render(<IssueDetail />);
		await waitFor(() => expect(screen.getByText("Plain Task")).toBeDefined());

		const calls = (mock.mock.calls as [string][]).map(([u]) => String(u));
		expect(calls).not.toContain("/api/issues/PROJ-7");
	});
});

// The inline script is the half these tests can't execute, so pin its contract against
// the source: it must survive ClientRouter's script de-duplication, agree with the
// island on which identifier wins, and stamp the handoff so it can go stale.
describe("PROJ-438 — inline prefetch script contract", () => {
	const source = readFileSync(join(__dirname, "../pages/issues/view.astro"), "utf-8");

	it("opts out of ClientRouter's run-once script de-duplication", () => {
		expect(source).toMatch(/<script is:inline data-astro-rerun/);
	});

	it("stamps the handoff with a timestamp", () => {
		expect(source).toMatch(/t: Date\.now\(\)/);
	});

	it("clears a leftover handoff before the router swaps in a new page", () => {
		expect(source).toMatch(/astro:before-swap/);
		expect(source).toMatch(/delete window\.__projektorIssuePrefetch/);
	});

	// Both sides must agree, or a URL carrying both forms is prefetched under one key
	// and claimed under the other.
	it("prefers ?id= over the pretty path, matching the island", () => {
		const idFirst = source.indexOf("URLSearchParams(location.search).get('id')");
		const pathFallback = source.indexOf("pretty[1] + '-' + pretty[2]");
		expect(idFirst).toBeGreaterThan(-1);
		expect(pathFallback).toBeGreaterThan(idFirst);
	});
});

// ─── PROJ-567: change issue type from the sidebar ─────────────────────────────

describe("PROJ-567 — issue type change in the sidebar", () => {
	const TASK_TYPES = [
		{ id: "type-story", key: "story", name: "Story" },
		{ id: "type-bug", key: "bug", name: "Bug" },
	];

	function setupFetchWithTypes(issueData: IssueFixture) {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string) => {
				const u = String(url);
				if (u.includes("/comments")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
				}
				if (u.includes("/links")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
				}
				if (u.includes("task-statuses")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
				}
				if (u.includes("task-types")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve(TASK_TYPES) });
				}
				if (u.includes("?parentId=")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve({ items: [] }) });
				}
				return Promise.resolve({ ok: true, json: () => Promise.resolve(issueData) });
			})
		);
	}

	it("renders a Type select in the sidebar once task types load", async () => {
		setupFetchWithTypes(PLAIN_ISSUE_DATA);
		render(<IssueDetail issueId="plain-1" />);

		await waitFor(() => {
			expect(screen.getByLabelText(/^Change type(:|$)/)).toBeTruthy();
		});
	});

	it("PATCHes the issue's typeId when a new type is chosen", async () => {
		const fetchMock = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
			const u = String(url);
			if (opts?.method === "PATCH") {
				return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
			}
			if (u.includes("/comments"))
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			if (u.includes("/links"))
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			if (u.includes("task-statuses"))
				return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
			if (u.includes("task-types"))
				return Promise.resolve({ ok: true, json: () => Promise.resolve(TASK_TYPES) });
			if (u.includes("?parentId="))
				return Promise.resolve({ ok: true, json: () => Promise.resolve({ items: [] }) });
			return Promise.resolve({ ok: true, json: () => Promise.resolve(PLAIN_ISSUE_DATA) });
		});
		vi.stubGlobal("fetch", fetchMock);

		render(<IssueDetail issueId="plain-1" />);

		const trigger = await screen.findByRole("combobox", { name: /^Change type(:|$)/ });
		fireEvent.click(trigger);
		fireEvent.click(await screen.findByRole("option", { name: "Bug" }));

		await waitFor(() => {
			const patchCall = (fetchMock.mock.calls as [string, RequestInit][]).find(
				([, opts]) => opts?.method === "PATCH"
			);
			expect(patchCall).toBeDefined();
			const body = JSON.parse(String(patchCall?.[1]?.body));
			expect(body.typeId).toBe("type-bug");
		});
	});
});

// ─── Epic children paging (#417 class of bug) ────────────────────────────────

describe("epic children", () => {
	it("follows nextCursor so children beyond the first page are listed", async () => {
		const child = (n: number) => ({
			...CHILD_ISSUE_DATA,
			id: `child-${n}`,
			number: 100 + n,
			title: `Paged child ${n}`,
		});
		const fetchMock = vi.fn().mockImplementation((url: string) => {
			const u = String(url);
			const respond = (body: unknown) =>
				Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
			if (u.includes("/comments") || u.includes("/links")) return respond([]);
			if (u.includes("task-statuses") || u.includes("task-types")) return respond([]);
			if (u.includes("?parentId=")) {
				const cursor = new URL(u, "http://localhost").searchParams.get("cursor");
				return cursor === null
					? respond({ items: [child(1)], nextCursor: "page-2" })
					: respond({ items: [child(2)], nextCursor: null });
			}
			return respond(EPIC_DATA);
		});
		vi.stubGlobal("fetch", fetchMock);

		render(<IssueDetail issueId="epic-1" />);

		expect((await screen.findAllByText("Paged child 1")).length).toBeGreaterThan(0);
		expect((await screen.findAllByText("Paged child 2")).length).toBeGreaterThan(0);
	});
});

// ─── Delete button + Sprint field ────────────────────────────────────────────

describe("IssueDetail — delete button and sprint assignment", () => {
	const SPRINTS = [
		{ id: "sp-1", name: "Sprint 1", status: "active" },
		{ id: "sp-2", name: "Sprint 2", status: "planned" },
	];

	function setupDetailFetch(
		issueData: IssueFixture & { project_id?: string | null; sprint_id?: string | null },
		sprints: typeof SPRINTS = SPRINTS
	) {
		const fetchMock = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
			const u = String(url);
			const respond = (body: unknown) =>
				Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
			if (u.includes("/api/sprints")) return respond({ items: sprints });
			if (u.includes("/comments") || u.includes("/links")) return respond([]);
			if (u.includes("task-statuses") || u.includes("task-types")) return respond([]);
			if (u.includes("?parentId=")) return respond({ items: [] });
			if (opts?.method === "DELETE" || opts?.method === "PATCH") return respond({});
			return respond(issueData);
		});
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	}

	it("keeps Delete behind the ⋯ menu next to Share", async () => {
		setupDetailFetch(PLAIN_ISSUE_DATA);
		render(<IssueDetail issueId="plain-1" />);

		await screen.findByText("Plain Task");
		expect(screen.getByRole("button", { name: "Share" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
		expect(screen.getByRole("button", { name: "More issue actions" })).toBeTruthy();
	});

	it("Share POSTs to /api/issues/<id>/share and shows the link", async () => {
		const fetchMock = setupDetailFetch(PLAIN_ISSUE_DATA);
		render(<IssueDetail issueId="plain-1" />);
		await screen.findByText("Plain Task");

		fireEvent.click(screen.getByRole("button", { name: "Share" }));

		await waitFor(() => {
			const posts = fetchMock.mock.calls.filter(
				([url, init]) =>
					String(url).includes("/api/issues/plain-1/share") &&
					(init as RequestInit)?.method === "POST"
			);
			expect(posts).toHaveLength(1);
		});
	});

	it("DELETEs the issue and navigates back to the project's issues after confirm", async () => {
		const fetchMock = setupDetailFetch(PLAIN_ISSUE_DATA);
		const originalLocation = window.location;
		Object.defineProperty(window, "location", {
			value: { ...originalLocation, href: "" },
			writable: true,
		});
		try {
			render(<IssueDetail issueId="plain-1" />);
			await screen.findByText("Plain Task");

			// The confirm is an in-app dialog, not window.confirm: it must be
			// visible in the DOM before any DELETE fires.
			fireEvent.click(screen.getByRole("button", { name: "More issue actions" }));
			fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
			const dialog = await screen.findByRole("dialog", { name: "Delete issue?" });
			expect(
				(fetchMock.mock.calls as [string, RequestInit][]).some(
					([, opts]) => opts?.method === "DELETE"
				)
			).toBe(false);

			fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

			await waitFor(() => {
				const deleteCall = (fetchMock.mock.calls as [string, RequestInit][]).find(
					([, opts]) => opts?.method === "DELETE"
				);
				expect(deleteCall).toBeDefined();
				expect(deleteCall?.[0]).toContain("/api/issues/plain-1");
			});
			// The redirect happens after the DELETE resolves, so it needs its own wait.
			await waitFor(() => expect(window.location.href).toBe("/issues?project=PROJ"));
		} finally {
			Object.defineProperty(window, "location", { value: originalLocation, writable: true });
		}
	});

	it("does not DELETE the issue when the confirm dialog is cancelled", async () => {
		const fetchMock = setupDetailFetch(PLAIN_ISSUE_DATA);
		render(<IssueDetail issueId="plain-1" />);
		await screen.findByText("Plain Task");

		fireEvent.click(screen.getByRole("button", { name: "More issue actions" }));
		fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
		const dialog = await screen.findByRole("dialog", { name: "Delete issue?" });
		fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

		await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete issue?" })).toBeNull());
		expect(
			(fetchMock.mock.calls as [string, RequestInit][]).some(
				([, opts]) => opts?.method === "DELETE"
			)
		).toBe(false);
		expect(screen.getByText("Plain Task")).toBeTruthy();
	});

	it("treats a 404 from the DELETE as already gone and still navigates back", async () => {
		const fetchMock = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
			const u = String(url);
			const respond = (body: unknown, ok = true, status = 200) =>
				Promise.resolve({
					ok,
					status,
					json: () => Promise.resolve(body),
					headers: { get: () => null },
				});
			if (u.includes("/api/sprints")) return respond({ items: [] });
			if (u.includes("/comments") || u.includes("/links")) return respond([]);
			if (u.includes("task-statuses") || u.includes("task-types")) return respond([]);
			if (u.includes("?parentId=")) return respond({ items: [] });
			if (opts?.method === "DELETE")
				return respond({ error: { formErrors: ["Issue not found"], fieldErrors: {} } }, false, 404);
			if (opts?.method === "PATCH") return respond({});
			return respond(PLAIN_ISSUE_DATA);
		});
		vi.stubGlobal("fetch", fetchMock);
		const originalLocation = window.location;
		Object.defineProperty(window, "location", {
			value: { ...originalLocation, href: "" },
			writable: true,
		});
		try {
			render(<IssueDetail issueId="plain-1" />);
			await screen.findByText("Plain Task");

			fireEvent.click(screen.getByRole("button", { name: "More issue actions" }));
			fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
			const dialog = await screen.findByRole("dialog", { name: "Delete issue?" });
			fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

			// The first attempt deleted it but its response was lost (or it was
			// deleted elsewhere); the button must not report a failure for that.
			await waitFor(() => expect(window.location.href).toBe("/issues?project=PROJ"));
			expect(screen.queryByRole("alert")).toBeNull();
		} finally {
			Object.defineProperty(window, "location", { value: originalLocation, writable: true });
		}
	});

	it("shows the Sprint field with the project's sprints and the issue's current sprint", async () => {
		setupDetailFetch({ ...PLAIN_ISSUE_DATA, project_id: "proj-1", sprint_id: "sp-1" });
		render(<IssueDetail issueId="plain-1" />);

		const trigger = await screen.findByRole("combobox", { name: /^Change sprint(:|$)/ });
		expect(trigger.textContent).toContain("Sprint 1");
	});

	it("PATCHes sprintId when a different sprint is chosen", async () => {
		const fetchMock = setupDetailFetch({
			...PLAIN_ISSUE_DATA,
			project_id: "proj-1",
			sprint_id: null,
		});
		render(<IssueDetail issueId="plain-1" />);

		const trigger = await screen.findByRole("combobox", { name: /^Change sprint(:|$)/ });
		fireEvent.click(trigger);
		fireEvent.click(await screen.findByRole("option", { name: "Sprint 2" }));

		await waitFor(() => {
			const patchCall = (fetchMock.mock.calls as [string, RequestInit][]).find(
				([, opts]) => opts?.method === "PATCH"
			);
			expect(patchCall).toBeDefined();
			expect(JSON.parse(String(patchCall?.[1]?.body)).sprintId).toBe("sp-2");
		});
	});

	it("PATCHes sprintId null when 'No sprint' is chosen", async () => {
		const fetchMock = setupDetailFetch({
			...PLAIN_ISSUE_DATA,
			project_id: "proj-1",
			sprint_id: "sp-1",
		});
		render(<IssueDetail issueId="plain-1" />);

		const trigger = await screen.findByRole("combobox", { name: /^Change sprint(:|$)/ });
		fireEvent.click(trigger);
		fireEvent.click(await screen.findByRole("option", { name: "No sprint" }));

		await waitFor(() => {
			const patchCall = (fetchMock.mock.calls as [string, RequestInit][]).find(
				([, opts]) => opts?.method === "PATCH"
			);
			expect(patchCall).toBeDefined();
			expect(JSON.parse(String(patchCall?.[1]?.body)).sprintId).toBeNull();
		});
	});

	it("shows a dash for Sprint when the project has no sprints", async () => {
		setupDetailFetch({ ...PLAIN_ISSUE_DATA, project_id: "proj-1" }, []);
		render(<IssueDetail issueId="plain-1" />);

		await screen.findByText("Plain Task");
		expect(screen.queryByRole("combobox", { name: /^Change sprint(:|$)/ })).toBeNull();
	});
});

// ─── Back button target ──────────────────────────────────────────────────────
// The "← Issues" breadcrumb goes back to the list the issue was opened from
// (the referrer). Regression: the old check required a query string on the
// referrer, so the bare All Projects list (/issues, no query) was rejected
// and the link fell back to the issue's own project list — opening a
// Vodafone issue from All Projects and going back landed on the Vodafone
// project instead of All Projects.

describe("IssueDetail — back button target", () => {
	// A Vodafone issue, mirroring the reported case: opened from All
	// Projects, back must return to All Projects, never to Vodafone.
	const VODAFONE_ISSUE = {
		...PLAIN_ISSUE_DATA,
		project_key: "VODAFONE",
		project_name: "Vodafone",
	};

	function setReferrer(value: string) {
		Object.defineProperty(document, "referrer", { value, configurable: true });
	}

	afterEach(() => {
		// Remove the own property so the prototype getter (empty referrer) applies again.
		delete (document as unknown as Record<string, unknown>).referrer;
	});

	function backLinkHref() {
		const link = screen.getByRole("link", { name: "Issues" });
		return link.getAttribute("href");
	}

	it("goes back to the All Projects list when opened from the bare /issues referrer", async () => {
		setReferrer(`${window.location.origin}/issues`);
		setupFetch(VODAFONE_ISSUE);
		render(<IssueDetail issueId="plain-1" />);
		await screen.findByText("Plain Task");
		await waitFor(() => expect(backLinkHref()).toBe("/issues"));
	});

	it("keeps the scoped list when opened from /issues?project=…", async () => {
		setReferrer(`${window.location.origin}/issues?project=ATLAS`);
		setupFetch(VODAFONE_ISSUE);
		render(<IssueDetail issueId="plain-1" />);
		await screen.findByText("Plain Task");
		await waitFor(() => expect(backLinkHref()).toBe("/issues?project=ATLAS"));
	});

	it("links an epic back to its own project's Epics with no referrer (PROJ-1155)", async () => {
		setupFetch({ ...EPIC_DATA, project_id: "p-proj" });
		render(<IssueDetail issueId="epic-1" />);
		await screen.findByText("Big Epic");
		await waitFor(() =>
			expect(screen.getByRole("link", { name: "Epics" }).getAttribute("href")).toBe(
				"/epics?projectId=p-proj"
			)
		);
	});

	it("falls back to the issue's own project list with no referrer", async () => {
		setupFetch(VODAFONE_ISSUE);
		render(<IssueDetail issueId="plain-1" />);
		await screen.findByText("Plain Task");
		await waitFor(() => expect(backLinkHref()).toBe("/issues?project=VODAFONE"));
	});

	it("ignores a detail-page referrer (/issues/view) instead of linking back to another issue", async () => {
		setReferrer(`${window.location.origin}/issues/view?id=other-1`);
		setupFetch(VODAFONE_ISSUE);
		render(<IssueDetail issueId="plain-1" />);
		await screen.findByText("Plain Task");
		await waitFor(() => expect(backLinkHref()).toBe("/issues?project=VODAFONE"));
	});

	it("ignores a cross-origin referrer", async () => {
		setReferrer("https://example.com/issues");
		setupFetch(VODAFONE_ISSUE);
		render(<IssueDetail issueId="plain-1" />);
		await screen.findByText("Plain Task");
		await waitFor(() => expect(backLinkHref()).toBe("/issues?project=VODAFONE"));
	});

	it("goes back to the bare /epics list when an epic was opened from there", async () => {
		setReferrer(`${window.location.origin}/epics`);
		setupFetch(EPIC_DATA);
		render(<IssueDetail issueId="epic-1" />);
		await screen.findByText("Big Epic");
		const link = screen.getByRole("link", { name: "Epics" });
		await waitFor(() => expect(link.getAttribute("href")).toBe("/epics"));
	});
});

describe("IssueDetail — changeAssignees with a departed assignee", () => {
	it("keeps an assignee who left the workspace when another member is added", async () => {
		const issue = {
			...PLAIN_ISSUE_DATA,
			assignee_id: "gone",
			assignee_name: "Gone User",
			assignees: [{ id: "gone", name: "Gone User" }],
		};
		const fetchMock = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
			const u = String(url);
			const respond = (body: unknown) =>
				Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
			if (u.includes("/api/workspaces/")) {
				return respond({
					members: [
						{ id: "carol", name: "Carol", email: "carol@example.com" },
						{ id: "dave", name: "Dave", email: "dave@example.com" },
					],
				});
			}
			if (u.includes("/api/sprints")) return respond({ items: [] });
			if (u.includes("/comments") || u.includes("/links")) return respond([]);
			if (u.includes("task-statuses") || u.includes("task-types")) return respond([]);
			if (u.includes("?parentId=")) return respond({ items: [] });
			if (opts?.method === "PATCH") return respond({});
			return respond(issue);
		});
		vi.stubGlobal("fetch", fetchMock);
		render(<IssueDetail issueId="plain-1" workspaceSlug="my-ws" />);
		await screen.findByText("Plain Task");

		fireEvent.click(await screen.findByRole("combobox", { name: "Change assignees" }));
		fireEvent.click(await screen.findByRole("option", { name: "Carol" }));

		await waitFor(() => {
			const patch = (fetchMock.mock.calls as [string, RequestInit][]).find(
				([, opts]) => opts?.method === "PATCH"
			);
			expect(patch).toBeDefined();
			expect(JSON.parse(String(patch?.[1].body))).toEqual({ assigneeIds: ["gone", "carol"] });
		});
		expect(screen.getByRole("combobox", { name: "Change assignees" }).textContent).toContain(
			"Gone User +1"
		);
	});
});

describe("IssueDetail — back link from the in-app previous page", () => {
	afterEach(() => {
		delete (window as { __projektorPreviousPage?: string }).__projektorPreviousPage;
	});

	it("uses the recorded previous page when document.referrer is empty", async () => {
		recordPreviousPage(`${window.location.origin}/issues`);
		setupFetch({ ...PLAIN_ISSUE_DATA, project_key: "VODAFONE", project_name: "Vodafone" });
		render(<IssueDetail issueId="plain-1" />);
		await screen.findByText("Plain Task");
		await waitFor(() =>
			expect(screen.getByRole("link", { name: "Issues" }).getAttribute("href")).toBe("/issues")
		);
	});
});

describe("IssueDetail — serialized assignee saves", () => {
	it("never has two PATCHes in flight and the final PATCH carries the final set", async () => {
		const issue = { ...PLAIN_ISSUE_DATA, assignee_id: null, assignee_name: null, assignees: [] };
		const releases: Array<() => void> = [];
		let inFlight = 0;
		let maxInFlight = 0;
		const bodies: unknown[] = [];
		const respond = (body: unknown) =>
			Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
		const fetchMock = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
			const u = String(url);
			if (opts?.method === "PATCH") {
				bodies.push(JSON.parse(String(opts.body)));
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				return new Promise((resolve) => {
					releases.push(() => {
						inFlight--;
						resolve({ ok: true, json: () => Promise.resolve({}) });
					});
				});
			}
			if (u.includes("/api/workspaces/")) {
				return respond({
					members: [
						{ id: "carol", name: "Carol", email: "carol@example.com" },
						{ id: "dave", name: "Dave", email: "dave@example.com" },
						{ id: "erin", name: "Erin", email: "erin@example.com" },
					],
				});
			}
			if (u.includes("/api/sprints")) return respond({ items: [] });
			if (u.includes("/comments") || u.includes("/links")) return respond([]);
			if (u.includes("task-statuses") || u.includes("task-types")) return respond([]);
			if (u.includes("?parentId=")) return respond({ items: [] });
			return respond(issue);
		});
		vi.stubGlobal("fetch", fetchMock);
		render(<IssueDetail issueId="plain-1" workspaceSlug="my-ws" />);
		await screen.findByText("Plain Task");

		fireEvent.click(await screen.findByRole("combobox", { name: "Change assignees" }));
		fireEvent.click(await screen.findByRole("option", { name: "Carol" }));
		fireEvent.click(await screen.findByRole("option", { name: "Dave" }));
		fireEvent.click(await screen.findByRole("option", { name: "Erin" }));
		expect(bodies).toEqual([{ assigneeIds: ["carol"] }]);

		releases[0]();
		await waitFor(() => expect(bodies.length).toBe(2));
		expect(bodies[1]).toEqual({ assigneeIds: ["carol", "dave", "erin"] });
		releases[1]();
		expect(maxInFlight).toBe(1);
	});
});

describe("IssueDetail — tags in the sidebar (PROJ-1165)", () => {
	const TAGGED = {
		...PLAIN_ISSUE_DATA,
		project_id: "p1",
		labels: ["bug", "ui"],
		tags: [
			{ id: "t1", name: "bug", color: "#e5484d" },
			{ id: "t2", name: "ui", color: "#0090ff" },
		],
	};
	const PROJECT_TAGS = [
		{ id: "t1", name: "bug", color: "#e5484d", usageCount: 3 },
		{ id: "t2", name: "ui", color: "#0090ff", usageCount: 1 },
		{ id: "t3", name: "docs", color: "#46a758", usageCount: 0 },
	];

	function stubTagFetch(patch: () => Promise<unknown> = () => Promise.resolve({})) {
		const respond = (body: unknown) =>
			Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
		const fetchMock = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
			const u = String(url);
			if (opts?.method === "PATCH") return patch();
			if (u.includes("/api/projects/p1/tags")) return respond({ items: PROJECT_TAGS });
			if (u.includes("/api/workspaces/")) return respond({ members: [] });
			if (u.includes("/api/sprints")) return respond({ items: [] });
			if (u.includes("/comments") || u.includes("/links")) return respond([]);
			if (u.includes("task-statuses") || u.includes("task-types")) return respond([]);
			if (u.includes("?parentId=")) return respond({ items: [] });
			return respond(TAGGED);
		});
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	}

	function patchBodies(fetchMock: ReturnType<typeof vi.fn>) {
		return (fetchMock.mock.calls as [string, RequestInit | undefined][])
			.filter(([, opts]) => opts?.method === "PATCH")
			.map(([, opts]) => JSON.parse(String(opts?.body)));
	}

	function tagListCalls(fetchMock: ReturnType<typeof vi.fn>) {
		return (fetchMock.mock.calls as [string][]).filter(([u]) =>
			String(u).includes("/api/projects/p1/tags")
		).length;
	}

	it("shows the issue's tags as chips in the sidebar", async () => {
		stubTagFetch();
		render(<IssueDetail issueId="plain-1" workspaceSlug="my-ws" />);
		const sidebar = await screen.findByTestId("issue-sidebar");
		const chips = within(
			await within(sidebar).findByRole("list", { name: "Selected tags" })
		).getAllByRole("listitem");
		expect(chips.map((c) => c.textContent)).toEqual(["bug", "ui"]);
	});

	it("removing a chip saves the remaining tags", async () => {
		const fetchMock = stubTagFetch();
		render(<IssueDetail issueId="plain-1" workspaceSlug="my-ws" />);
		fireEvent.click(await screen.findByRole("button", { name: "Remove tag bug" }));
		await waitFor(() => expect(patchBodies(fetchMock)).toEqual([{ labels: ["ui"] }]));
		expect(screen.queryByRole("button", { name: "Remove tag bug" })).toBeNull();
	});

	it("adds a project tag from the picker", async () => {
		const fetchMock = stubTagFetch();
		render(<IssueDetail issueId="plain-1" workspaceSlug="my-ws" />);
		fireEvent.click(await screen.findByRole("combobox", { name: "Tags" }));
		fireEvent.click(await screen.findByRole("option", { name: "docs" }));
		await waitFor(() =>
			expect(patchBodies(fetchMock)).toEqual([{ labels: ["bug", "ui", "docs"] }])
		);
	});

	it("creating a tag saves it and reloads the project's tags for its colour", async () => {
		const fetchMock = stubTagFetch();
		render(<IssueDetail issueId="plain-1" workspaceSlug="my-ws" />);
		fireEvent.click(await screen.findByRole("combobox", { name: "Tags" }));
		await screen.findByRole("option", { name: "docs" });
		const before = tagListCalls(fetchMock);
		fireEvent.input(screen.getByRole("combobox", { name: "Filter tags" }), {
			target: { value: "perf" },
		});
		fireEvent.click(screen.getByRole("option", { name: 'Create "perf"' }));
		await waitFor(() =>
			expect(patchBodies(fetchMock)).toEqual([{ labels: ["bug", "ui", "perf"] }])
		);
		await waitFor(() => expect(tagListCalls(fetchMock)).toBe(before + 1));
	});

	it("a rejected save shows why and restores the saved tags", async () => {
		stubTagFetch(() =>
			Promise.resolve({
				ok: false,
				status: 403,
				json: () => Promise.resolve({ error: "Viewers can't edit issues" }),
			})
		);
		render(<IssueDetail issueId="plain-1" workspaceSlug="my-ws" />);
		fireEvent.click(await screen.findByRole("button", { name: "Remove tag bug" }));
		expect((await screen.findByRole("alert")).textContent).toContain("Viewers can't edit issues");
		expect(await screen.findByRole("button", { name: "Remove tag bug" })).toBeTruthy();
	});
});

describe("IssueDetail — tags review fixes (PROJ-1165)", () => {
	const TAGGED = {
		...PLAIN_ISSUE_DATA,
		project_id: "p1",
		labels: ["bug"],
		tags: [{ id: "t1", name: "bug", color: "#e5484d" }],
	};
	const BEFORE = [
		{ id: "t1", name: "bug", color: "#e5484d", usageCount: 1 },
		{ id: "t3", name: "docs", color: "#46a758", usageCount: 0 },
	];
	const AFTER = [...BEFORE, { id: "t9", name: "perf", color: "#8e4ec6", usageCount: 1 }];

	function stub(
		overrides: {
			tagList?: (call: number) => Promise<unknown> | undefined;
			me?: { id: string; email: string };
			patchGate?: (call: number) => Promise<void>;
		} = {}
	) {
		const respond = (body: unknown) =>
			Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
		let tagCalls = 0;
		let patchCalls = 0;
		const fetchMock = vi.fn().mockImplementation(async (url: string, opts?: RequestInit) => {
			const u = String(url);
			if (opts?.method === "PATCH") {
				const { labels } = JSON.parse(String(opts.body)) as { labels: string[] };
				const tags = AFTER.filter((t) => labels.includes(t.name)).map(({ id, name, color }) => ({
					id,
					name,
					color,
				}));
				await overrides.patchGate?.(patchCalls++);
				return respond({ ok: true, tags });
			}
			if (u.includes("/api/projects/p1/tags")) {
				return overrides.tagList?.(tagCalls++) ?? respond({ items: BEFORE });
			}
			if (u.includes("/auth/me") && overrides.me) return respond({ user: overrides.me });
			if (u.includes("/api/workspaces/")) return respond({ members: [] });
			if (u.includes("/api/sprints")) return respond({ items: [] });
			if (u.includes("/comments") || u.includes("/links")) return respond([]);
			if (u.includes("task-statuses") || u.includes("task-types")) return respond([]);
			if (u.includes("?parentId=")) return respond({ items: [] });
			return respond(TAGGED);
		});
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	}

	it("colours a created tag's chip from the PATCH response and keeps the option list while the tags reload", async () => {
		let reloadStarted = false;
		stub({
			tagList: (call) => {
				if (call === 0) return undefined;
				reloadStarted = true;
				return new Promise(() => {});
			},
		});
		render(<IssueDetail issueId="plain-1" workspaceSlug="my-ws" />);
		fireEvent.click(await screen.findByRole("combobox", { name: "Tags" }));
		await screen.findByRole("option", { name: "docs" });
		fireEvent.input(screen.getByRole("combobox", { name: "Filter tags" }), {
			target: { value: "perf" },
		});
		fireEvent.click(screen.getByRole("option", { name: 'Create "perf"' }));

		await waitFor(() => expect(reloadStarted).toBe(true));
		expect(screen.getByRole("option", { name: "docs" })).toBeTruthy();
		expect(screen.getByRole("option", { name: "perf" }).getAttribute("aria-selected")).toBe("true");
		const chip = screen.getByText("perf", { selector: "li > span" });
		await waitFor(() =>
			expect(chip.parentElement?.getAttribute("style")).toContain("rgb(142, 78, 198)")
		);
	});

	it("queues a change made while a save is in flight and ignores that save's stale tags", async () => {
		const gates: Array<() => void> = [];
		const order: string[] = [];
		const fetchMock = stub({
			patchGate: (call) =>
				new Promise<void>((release) => {
					order.push(`start ${call}`);
					gates.push(() => {
						order.push(`release ${call}`);
						release();
					});
				}),
		});
		const patchBodies = () =>
			(fetchMock.mock.calls as [string, RequestInit | undefined][])
				.filter(([, opts]) => opts?.method === "PATCH")
				.map(([, opts]) => JSON.parse(String(opts?.body)));
		const chipNames = () =>
			within(screen.getByRole("list", { name: "Selected tags" }))
				.getAllByRole("listitem")
				.map((li) => li.textContent);

		render(<IssueDetail issueId="plain-1" workspaceSlug="my-ws" />);
		fireEvent.click(await screen.findByRole("combobox", { name: "Tags" }));
		fireEvent.click(await screen.findByRole("option", { name: "docs" }));
		await waitFor(() => expect(gates).toHaveLength(1));

		fireEvent.input(screen.getByRole("combobox", { name: "Filter tags" }), {
			target: { value: "perf" },
		});
		fireEvent.click(screen.getByRole("option", { name: 'Create "perf"' }));
		expect(chipNames()).toEqual(["bug", "docs", "perf"]);

		gates[0]();
		await waitFor(() => expect(gates).toHaveLength(2));
		expect(order).toEqual(["start 0", "release 0", "start 1"]);
		expect(chipNames()).toEqual(["bug", "docs", "perf"]);
		expect(patchBodies()).toEqual([
			{ labels: ["bug", "docs"] },
			{ labels: ["bug", "docs", "perf"] },
		]);

		gates[1]();
		await waitFor(() =>
			expect(
				screen.getByText("perf", { selector: "li > span" }).parentElement?.getAttribute("style")
			).toContain("rgb(142, 78, 198)")
		);
		expect(chipNames()).toEqual(["bug", "docs", "perf"]);
	});

	it("shows the public viewer the tags as chips with no picker", async () => {
		stub({ me: { id: "pv", email: "public-viewer@projektor.local" } });
		render(<IssueDetail issueId="plain-1" workspaceSlug="my-ws" />);
		const sidebar = await screen.findByTestId("issue-sidebar");
		await waitFor(() =>
			expect(within(sidebar).queryByRole("combobox", { name: "Tags" })).toBeNull()
		);
		expect(within(sidebar).getByText("bug")).toBeTruthy();
		expect(within(sidebar).queryByRole("button", { name: "Remove tag bug" })).toBeNull();
	});
});

// PROJ-1177: the server moves linked feedback when the issue closes; the page shows it.
describe("IssueDetail — feedback follows a status change", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("refetches the issue after a status change so the feedback status updates", async () => {
		const feedback = (status: string) => ({
			total: 1,
			items: [
				{
					id: "f1",
					rating: 5,
					ratingScale: "five_star",
					body: "Love it",
					submitterLabel: null,
					appVersion: null,
					sourceName: null,
					status,
					createdAt: 1000,
				},
			],
		});
		let closed = false;
		const fetchMock = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
			const u = String(url);
			const respond = (body: unknown) =>
				Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
			if (u.includes("/api/task-statuses"))
				return respond([
					{ id: "st-todo", key: "todo", name: "Todo", category: "todo", position: 0 },
					{ id: "st-done", key: "done", name: "Done", category: "done", position: 1 },
				]);
			if (u.includes("/comments") || u.includes("/links")) return respond([]);
			if (u.includes("?parentId=")) return respond({ items: [] });
			if (opts?.method === "PATCH") {
				closed = true;
				return respond({});
			}
			if (u.includes("/api/issues/plain-1"))
				return respond({
					...PLAIN_ISSUE_DATA,
					feedback: feedback(closed ? "resolved" : "actioned"),
				});
			return respond({ items: [] });
		});
		vi.stubGlobal("fetch", fetchMock);
		render(<IssueDetail issueId="plain-1" />);

		const section = await screen.findByText("Feedback (1)");
		expect(section.closest("section")?.textContent).toContain("Actioned");
		fireEvent.click(await screen.findByRole("combobox", { name: /^Change status(:|$)/ }));
		fireEvent.click(await screen.findByRole("option", { name: "Done" }));

		await waitFor(() =>
			expect(section.closest("section")?.textContent ?? "").toContain("Resolved")
		);
	});
});
