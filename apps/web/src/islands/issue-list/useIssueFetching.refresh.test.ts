import { act, renderHook, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../../utils/api-client";
import type { Issue } from "../board-utils";
import { LIVE_REFRESH_MIN_INTERVAL_MS, useIssueFetching } from "./useIssueFetching";

vi.mock("../../utils/api-client", () => ({ apiFetch: vi.fn() }));

const NO_FILTERS = {
	filterStatuses: [],
	filterPriorities: [],
	filterProject: "",
	filterType: "",
	filterEpicId: "",
	filterSprintId: "",
	hideEpics: false,
	filterDateField: "" as const,
	filterDateFrom: "",
	filterDateTo: "",
};

function issue(number: number, overrides: Partial<Issue> = {}): Issue {
	return {
		id: `i${number}`,
		number,
		title: `Issue ${number}`,
		priority: "medium",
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
		sprint_id: null,
		updated_at: 1000,
		created_at: 1000,
		...overrides,
	};
}

function issuePage(
	items: Issue[],
	nextCursor: string | number | null = null,
	total: number | null = items.length
) {
	return { items, nextCursor, total };
}

function requested(path: string): URLSearchParams {
	return new URL(path, "http://x").searchParams;
}

describe("useIssueFetching.refreshIssues — live reconcile", () => {
	afterEach(() => vi.mocked(apiFetch).mockReset());

	it("list view refetches exactly the pages already loaded and keeps the cursor", async () => {
		const firstPage = Array.from({ length: 30 }, (_, i) => issue(i + 1));
		const secondPage = Array.from({ length: 30 }, (_, i) => issue(i + 31));
		let refreshed = false;
		vi.mocked(apiFetch).mockImplementation((path: string) => {
			const qs = requested(path);
			const cursor = qs.get("cursor");
			if (!refreshed) {
				return Promise.resolve(
					cursor ? issuePage(secondPage, null, null) : issuePage(firstPage, "c1", 60)
				) as never;
			}
			if (!cursor) return Promise.resolve(issuePage(firstPage, "c1", 60)) as never;
			return Promise.resolve(issuePage(secondPage, "c2", null)) as never;
		});

		const { result } = renderHook(() => useIssueFetching("ws", "list", NO_FILTERS, [], []));
		await waitFor(() => expect(result.current.issues).toHaveLength(30));
		await act(() => result.current.loadMore());
		expect(result.current.issues).toHaveLength(60);
		expect(result.current.loading).toBe(false);

		vi.mocked(apiFetch).mockClear();
		refreshed = true;
		await act(() => result.current.refreshIssues());

		const pages = vi.mocked(apiFetch).mock.calls.map(([path]) => requested(path as string));
		expect(pages.map((qs) => qs.get("cursor"))).toEqual([null, "c1"]);
		expect(pages.every((qs) => qs.get("limit") === "30")).toBe(true);
		expect(result.current.issues).toHaveLength(60);
		expect(result.current.nextCursor).toBe("c2");
		expect(result.current.total).toBe(60);
		// A background reconcile never flips the loading banner.
		expect(result.current.loading).toBe(false);
	});

	it("board view re-walks every page of both open and done scopes", async () => {
		const openFirst = [issue(1), issue(2)];
		const openSecond = [issue(3)];
		const done = [issue(4, { status_id: "st-done", status_key: "done", status_category: "done" })];
		let cycle = 0;
		vi.mocked(apiFetch).mockImplementation((path: string) => {
			const qs = requested(path);
			const walk = qs.get("category") === "done" ? "done" : "open";
			if (walk === "done") {
				// The done walk changes between the initial load and the live refresh.
				return Promise.resolve(
					issuePage(cycle === 0 ? [] : done, null, cycle === 0 ? 0 : 1)
				) as never;
			}
			const cursor = qs.get("cursor");
			if (!cursor) return Promise.resolve(issuePage(openFirst, "c1", 3)) as never;
			return Promise.resolve(
				issuePage(cycle === 0 ? openSecond : [issue(3, { title: "Updated third" })], null)
			) as never;
		});

		const { result } = renderHook(() => useIssueFetching("ws", "board", NO_FILTERS, [], []));
		await waitFor(() => expect(result.current.issues).toHaveLength(3));
		await waitFor(() => expect(result.current.loading).toBe(false));
		expect(result.current.total).toBe(3);

		vi.mocked(apiFetch).mockClear();
		cycle = 1;
		await act(() => result.current.refreshIssues());
		await waitFor(() =>
			expect(result.current.issues.some((i) => i.title === "Updated third")).toBe(true)
		);
		const calls = vi.mocked(apiFetch).mock.calls.map(([path]) => requested(path as string));
		expect(calls.some((qs) => qs.get("open") === "true")).toBe(true);
		expect(calls.some((qs) => qs.get("category") === "done")).toBe(true);
		expect(calls.some((qs) => qs.get("cursor") === "c1")).toBe(true);
		expect(result.current.issues).toHaveLength(4);
		expect(result.current.total).toBe(4);
	});

	it("does nothing before the first load has settled", async () => {
		vi.mocked(apiFetch).mockResolvedValue(issuePage([issue(1)], null, 1) as never);
		const { result } = renderHook(() => useIssueFetching("ws", "list", NO_FILTERS, [], []));
		// Refresh requested synchronously from the same tick as mount: no request yet.
		await act(async () => {
			await result.current.refreshIssues();
		});
		const listCalls = vi
			.mocked(apiFetch)
			.mock.calls.filter(([path]) => String(path).startsWith("/api/issues"));
		expect(listCalls.length).toBe(1);
		expect(result.current.issues).toHaveLength(1);
	});

	it("keeps the last loaded state when a background refresh fails", async () => {
		vi.mocked(apiFetch).mockResolvedValue(issuePage([issue(1)], null, 1) as never);
		const { result } = renderHook(() => useIssueFetching("ws", "list", NO_FILTERS, [], []));
		await waitFor(() => expect(result.current.issues).toHaveLength(1));
		vi.mocked(apiFetch).mockRejectedValue(new Error("offline"));
		await act(() => result.current.refreshIssues());
		expect(result.current.issues).toHaveLength(1);
		expect(result.current.error).toBeNull();
	});

	it("is superseded by a filter-driven fetch", async () => {
		vi.mocked(apiFetch).mockResolvedValue(issuePage([issue(1)], null, 1) as never);
		const filters = { ...NO_FILTERS };
		const { result, rerender } = renderHook(
			(props: { statuses: string[] }) =>
				useIssueFetching("ws", "list", { ...filters, filterStatuses: props.statuses }, [], []),
			{ initialProps: { statuses: [] as string[] } }
		);
		await waitFor(() => expect(result.current.issues).toHaveLength(1));

		let releaseRefresh: ((value: unknown) => void) | undefined;
		let calls = 0;
		vi.mocked(apiFetch).mockImplementation(() => {
			calls++;
			if (calls === 1) {
				return new Promise((resolve) => {
					releaseRefresh = resolve;
				}) as never;
			}
			return Promise.resolve(issuePage([issue(2, { title: "Filtered" })], null, 1)) as never;
		});
		const refresh = result.current.refreshIssues();
		rerender({ statuses: ["st-todo"] });
		releaseRefresh?.(issuePage([issue(99, { title: "Stale refresh" })], null, 1));
		await act(async () => {
			await refresh;
		});
		await waitFor(() => expect(result.current.issues[0]?.title).toBe("Filtered"));
	});

	it("never overlaps board walks and coalesces queued hints into one trailing walk", async () => {
		vi.mocked(apiFetch).mockImplementation((path: string) => {
			const qs = requested(path);
			if (qs.get("category") === "done") return Promise.resolve(issuePage([], null, 0)) as never;
			return Promise.resolve(issuePage([issue(1, { title: "Initial" })], null, 1)) as never;
		});
		const { result } = renderHook(() => useIssueFetching("ws", "board", NO_FILTERS, [], []));
		await waitFor(() => expect(result.current.issues[0]?.title).toBe("Initial"));
		await waitFor(() => expect(result.current.loading).toBe(false));

		const pending: Array<{ path: string; resolve: (value: unknown) => void }> = [];
		let concurrent = 0;
		let maxConcurrent = 0;
		vi.mocked(apiFetch).mockImplementation((path: string) => {
			concurrent += 1;
			maxConcurrent = Math.max(maxConcurrent, concurrent);
			return new Promise((resolve) => {
				pending.push({
					path: String(path),
					resolve: (value: unknown) => {
						concurrent -= 1;
						resolve(value);
					},
				});
			}) as never;
		});

		let first!: Promise<void>;
		let second!: Promise<void>;
		act(() => {
			first = result.current.refreshIssues();
			second = result.current.refreshIssues();
		});
		await waitFor(() => expect(pending).toHaveLength(1));
		// The queued hint did not start a second walk while the first is in flight.
		expect(pending).toHaveLength(1);
		expect(maxConcurrent).toBe(1);

		const open1 = pending.shift();
		if (!open1) throw new Error("expected first open-walk page");
		expect(requested(open1.path).get("open")).toBe("true");
		await act(async () => {
			open1.resolve(issuePage([issue(1, { title: "First walk" })], null, 1));
		});
		await waitFor(() => expect(pending).toHaveLength(1));
		const done1 = pending.shift();
		if (!done1) throw new Error("expected first done-walk page");
		expect(requested(done1.path).get("category")).toBe("done");
		await act(async () => {
			done1.resolve(issuePage([], null, 0));
		});

		// The queued walk must wait out the minimum interval, not start immediately.
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(pending).toHaveLength(0);

		await waitFor(() => expect(pending).toHaveLength(1), {
			timeout: LIVE_REFRESH_MIN_INTERVAL_MS + 1_500,
		});
		expect(maxConcurrent).toBe(1);
		const open2 = pending.shift();
		if (!open2) throw new Error("expected trailing open-walk page");
		expect(requested(open2.path).get("open")).toBe("true");
		await act(async () => {
			open2.resolve(issuePage([issue(1, { title: "Final walk" })], null, 1));
		});
		await waitFor(() => expect(pending).toHaveLength(1));
		const done2 = pending.shift();
		if (!done2) throw new Error("expected trailing done-walk page");
		await act(async () => {
			done2.resolve(issuePage([], null, 0));
		});
		await act(async () => {
			await Promise.all([first, second]);
		});

		expect(result.current.issues[0]?.title).toBe("Final walk");
		expect(maxConcurrent).toBe(1);
		expect(pending).toHaveLength(0);
	});
});
