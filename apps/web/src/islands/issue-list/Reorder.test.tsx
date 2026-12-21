import {
	act,
	fireEvent,
	render,
	renderHook,
	screen,
	waitFor,
	within,
} from "@testing-library/preact";
import { useState } from "preact/hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../../utils/api-client";
import {
	type Issue,
	localRank,
	rankTarget,
	sortIssues,
	type TaskStatus,
	topRank,
} from "../board-utils";
import BacklogView from "./BacklogView";
import BoardView from "./BoardView";
import type { Reorder } from "./issue-render-helpers";
import ListSection from "./ListSection";
import { useIssueFetching } from "./useIssueFetching";
import { useIssueMutations } from "./useIssueMutations";

vi.mock("../../utils/api-client", () => ({ apiFetch: vi.fn() }));

const STATUSES: TaskStatus[] = [
	{ id: "st-backlog", key: "backlog", name: "Backlog", category: "todo", color: null },
	{ id: "st-todo", key: "todo", name: "Todo", category: "todo", color: null },
	{ id: "st-doing", key: "in_progress", name: "Doing", category: "in_progress", color: null },
];

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** rank n (< 62) is the bucket-0 integer key "a" + base62 digit n. */
function issue(n: number, rank: number, overrides: Partial<Issue> = {}): Issue {
	return {
		id: `i${n}`,
		number: n,
		title: `Issue ${n}`,
		priority: "none",
		assignee_id: null,
		assignee_name: null,
		assignees: [],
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
		rank: `0|a${BASE62[rank]}`,
		...overrides,
	};
}

const EDIT = {
	projects: [],
	statuses: STATUSES,
	members: [],
	updatingId: null,
	updatingPriorityId: null,
	changeStatus: () => {},
	changePriority: () => {},
	changeAssignees: () => {},
};

function reorder(sortDir: "asc" | "desc" = "asc") {
	return { sortDir, onMove: vi.fn<Reorder["onMove"]>() };
}

function fakeDataTransfer() {
	const store = new Map<string, string>();
	return {
		setData: (type: string, val: string) => store.set(type, val),
		getData: (type: string) => store.get(type) ?? "",
	};
}

function stubPhoneWidth() {
	vi.stubGlobal(
		"matchMedia",
		vi.fn().mockImplementation((q: string) => ({
			matches: true,
			media: q,
			addEventListener: () => {},
			removeEventListener: () => {},
		}))
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.mocked(apiFetch).mockReset();
});

describe("rank placement helpers", () => {
	const list = [issue(1, 10), issue(2, 20), issue(3, 30)];

	it("moves up to just before the neighbour above, and down to just after the one below", () => {
		expect(rankTarget(list, "i2", "i1", "asc")).toEqual({ beforeId: "i1" });
		expect(rankTarget(list, "i2", "i3", "asc")).toEqual({ afterId: "i3" });
		expect(rankTarget(list, "i2", "i2", "asc")).toBeNull();
	});

	it("flips before and after when the list is shown in descending rank", () => {
		const shown = sortIssues(list, "rank", "desc");
		expect(shown.map((i) => i.id)).toEqual(["i3", "i2", "i1"]);
		expect(rankTarget(shown, "i2", "i3", "desc")).toEqual({ afterId: "i3" });
		expect(rankTarget(shown, "i2", "i1", "desc")).toEqual({ beforeId: "i1" });
	});

	it("estimates the server's key with the same library: between, or past either end", () => {
		// i1, i2, i3 hold 0|aA, 0|aK, 0|aU.
		expect(localRank(list, "i3", { beforeId: "i2" })).toBe("0|aB");
		expect(localRank(list, "i1", { afterId: "i3" })).toBe("0|aV");
		expect(localRank(list, "i3", { beforeId: "i1" })).toBe("0|a9");
		expect(localRank([issue(1, 1), issue(2, 2)], "i9", { afterId: "i1" })).toBe("0|a1V");
		expect(localRank(list, "i1", { afterId: "missing" })).toBeUndefined();
	});

	it("puts a new issue's estimate above everything loaded", () => {
		expect(topRank(list)).toBe("0|a9");
		expect(topRank([])).toBe("0|a0");
	});

	it("skips the estimate instead of throwing when loaded keys leave no gap", () => {
		// A stale optimistic key equal to a real one that a later page brought in.
		const tied = [issue(1, 10), issue(2, 10), issue(3, 30)];
		expect(() => localRank(tied, "i3", { beforeId: "i2" })).not.toThrow();
		expect(localRank(tied, "i3", { afterId: "i1" })).toBeUndefined();
		expect(localRank(tied, "i3", { beforeId: "i2" })).toBeUndefined();
	});

	it("ignores unranked issues (rank '') when estimating", () => {
		const withUnranked = [issue(1, 10, { rank: "" }), issue(2, 20), issue(3, 30)];
		expect(localRank(withUnranked, "i3", { beforeId: "i1" })).toBeUndefined();
		expect(localRank(withUnranked, "i3", { beforeId: "i2" })).toBe("0|aJ");
		expect(topRank(withUnranked)).toBe("0|aJ");
	});
});

describe("list view reorder", () => {
	function renderList(issues: Issue[], r: Reorder | null) {
		return render(
			<ListSection
				{...EDIT}
				issues={issues}
				sortBy="rank"
				sortDir="asc"
				onSort={() => {}}
				nextCursor={null}
				loadingMore={false}
				loadMore={() => {}}
				reorder={r}
			/>
		);
	}

	it("moves a row with its buttons and disables them at the ends", () => {
		const r = reorder();
		renderList([issue(1, 1), issue(2, 2), issue(3, 3)], r);
		expect(screen.getByRole("button", { name: "Move PROJ-1 up" })).toHaveProperty("disabled", true);
		expect(screen.getByRole("button", { name: "Move PROJ-3 down" })).toHaveProperty(
			"disabled",
			true
		);
		fireEvent.click(screen.getByRole("button", { name: "Move PROJ-2 up" }));
		fireEvent.click(screen.getByRole("button", { name: "Move PROJ-2 down" }));
		expect(r.onMove.mock.calls).toEqual([
			["i2", { beforeId: "i1" }],
			["i2", { afterId: "i3" }],
		]);
	});

	it("drops a dragged row below the row it lands on when moving down", () => {
		const r = reorder();
		renderList([issue(1, 1), issue(2, 2), issue(3, 3)], r);
		const row = (n: number) => screen.getByText(`Issue ${n}`).closest("tr") as HTMLElement;
		const dataTransfer = fakeDataTransfer();
		fireEvent.dragStart(row(1), { dataTransfer });
		fireEvent.dragOver(row(3), { dataTransfer });
		fireEvent.drop(row(3), { dataTransfer });
		expect(r.onMove).toHaveBeenCalledWith("i1", { afterId: "i3" });
	});

	it("shows no reorder controls unless sorted by rank", () => {
		renderList([issue(1, 1), issue(2, 2)], null);
		expect(screen.queryByRole("button", { name: /Move PROJ-/ })).toBeNull();
		expect(screen.getByText("Issue 1").closest("tr")?.getAttribute("draggable")).toBeNull();
	});

	it("gives phone cards Move up / Move down buttons", () => {
		stubPhoneWidth();
		const r = reorder();
		renderList([issue(1, 1), issue(2, 2)], r);
		expect(screen.queryByRole("table")).toBeNull();
		const down = screen.getByRole("button", { name: "Move PROJ-1 down" });
		expect(down.className).toContain("btn-icon");
		fireEvent.click(down);
		expect(r.onMove).toHaveBeenCalledWith("i1", { afterId: "i2" });
	});
});

describe("backlog view reorder", () => {
	const SPRINT = { id: "s1", number: 1, name: "Sprint 1", status: "active" };
	const backlogIssue = (n: number, rank: number) =>
		issue(n, rank, { status_id: "st-backlog", status_key: "backlog", status_name: "Backlog" });

	function renderBacklog(r: Reorder | null) {
		return render(
			<BacklogView
				{...EDIT}
				issues={[
					issue(1, 1, { sprint_id: "s1" }),
					backlogIssue(2, 2),
					issue(3, 3, { sprint_id: "s1" }),
					backlogIssue(4, 4),
				]}
				sprints={[SPRINT]}
				projectKey="PROJ"
				sortBy="rank"
				sortDir="asc"
				onSort={() => {}}
				reorder={r}
			/>
		);
	}

	it("reorders inside a sprint section against that section's neighbours only", () => {
		const r = reorder();
		renderBacklog(r);
		fireEvent.click(screen.getByRole("button", { name: "Sprint 1" }));
		const sprint = within(
			within(screen.getByRole("region", { name: "Sprint 1" })).getByRole("table")
		);
		expect(sprint.getByRole("button", { name: "Move PROJ-3 down" })).toHaveProperty(
			"disabled",
			true
		);
		fireEvent.click(sprint.getByRole("button", { name: "Move PROJ-3 up" }));
		expect(r.onMove).toHaveBeenCalledWith("i3", { beforeId: "i1" });
	});

	it("reorders the Backlog section by button and by drag", () => {
		const r = reorder();
		renderBacklog(r);
		const backlog = within(
			within(screen.getByRole("region", { name: "Backlog" })).getByRole("table")
		);
		fireEvent.click(backlog.getByRole("button", { name: "Move PROJ-2 down" }));
		expect(r.onMove).toHaveBeenLastCalledWith("i2", { afterId: "i4" });

		const row = (n: number) => backlog.getByText(`Issue ${n}`).closest("tr") as HTMLElement;
		const dataTransfer = fakeDataTransfer();
		fireEvent.dragStart(row(4), { dataTransfer });
		fireEvent.dragOver(row(2), { dataTransfer });
		fireEvent.drop(row(2), { dataTransfer });
		expect(r.onMove).toHaveBeenLastCalledWith("i4", { beforeId: "i2" });
	});

	it("gives phone cards in every section the buttons", () => {
		const { container } = renderBacklog(reorder());
		fireEvent.click(screen.getByRole("button", { name: "Sprint 1" }));
		const cardLists = container.querySelectorAll(".max-sm\\:flex-col");
		expect(cardLists).toHaveLength(2);
		for (const cards of cardLists) {
			const labels = within(cards as HTMLElement)
				.getAllByRole("button", { name: /^Move PROJ-\d+ (up|down)$/ })
				.map((b) => b.getAttribute("aria-label"));
			expect(labels).toHaveLength(4);
		}
	});
});

describe("board view reorder within a column", () => {
	function renderBoard(r: Reorder | null, changeStatus = vi.fn()) {
		render(
			<BoardView
				issues={[
					issue(1, 1),
					issue(2, 2),
					issue(3, 3, {
						status_id: "st-doing",
						status_key: "in_progress",
						status_category: "in_progress",
					}),
				]}
				projects={[]}
				statuses={STATUSES}
				members={[]}
				changeStatus={changeStatus}
				changeAssignees={() => {}}
				reorder={r}
			/>
		);
		return changeStatus;
	}

	it("moves a card with its buttons using the column's neighbours", () => {
		const r = reorder();
		renderBoard(r);
		expect(screen.getByRole("button", { name: "Move PROJ-3 up" })).toHaveProperty("disabled", true);
		fireEvent.click(screen.getByRole("button", { name: "Move PROJ-1 down" }));
		expect(r.onMove).toHaveBeenCalledWith("i1", { afterId: "i2" });
	});

	it("ranks a card dropped on a card in its own column without changing its status", () => {
		const r = reorder();
		const changeStatus = renderBoard(r);
		const dataTransfer = fakeDataTransfer();
		fireEvent.dragStart(screen.getByText("Issue 2").closest("a") as HTMLElement, { dataTransfer });
		const target = screen.getByText("Issue 1").closest("article") as HTMLElement;
		fireEvent.dragOver(target, { dataTransfer });
		fireEvent.drop(target, { dataTransfer });
		expect(r.onMove).toHaveBeenCalledWith("i2", { beforeId: "i1" });
		expect(changeStatus).not.toHaveBeenCalled();
	});

	it("still changes status when a card is dropped on a card in another column", () => {
		const r = reorder();
		const changeStatus = renderBoard(r);
		const dataTransfer = fakeDataTransfer();
		fireEvent.dragStart(screen.getByText("Issue 1").closest("a") as HTMLElement, { dataTransfer });
		fireEvent.drop(screen.getByText("Issue 3").closest("article") as HTMLElement, { dataTransfer });
		expect(r.onMove).not.toHaveBeenCalled();
		expect(changeStatus).toHaveBeenCalledWith("i1", "st-doing");
	});
});

describe("moveIssue", () => {
	function setup(initial: Issue[]) {
		const fetchIssues = vi.fn().mockResolvedValue(undefined);
		const hook = renderHook(() => {
			const [issues, setIssues] = useState(initial);
			return { issues, ...useIssueMutations("ws", STATUSES, setIssues, fetchIssues) };
		});
		return { ...hook, fetchIssues };
	}

	it("applies the move at once, posts it, and keeps the server's rank", async () => {
		vi.mocked(apiFetch).mockResolvedValue({ id: "i3", rank: "0|a1G" } as never);
		const { result, fetchIssues } = setup([issue(1, 1), issue(2, 2), issue(3, 3)]);
		let done: Promise<void> | undefined;
		act(() => {
			done = result.current.moveIssue("i3", { beforeId: "i2" });
		});
		expect(result.current.issues.find((i) => i.id === "i3")?.rank).toBe("0|a1V");
		await act(() => done);
		expect(result.current.issues.find((i) => i.id === "i3")?.rank).toBe("0|a1G");
		expect(fetchIssues).not.toHaveBeenCalled();
		expect(apiFetch).toHaveBeenCalledWith("/api/issues/i3/rank", {
			method: "POST",
			workspaceSlug: "ws",
			body: { beforeId: "i2" },
		});
		expect(result.current.updateError).toBeNull();
	});

	it("rolls the issue back to its old rank when the save fails", async () => {
		vi.mocked(apiFetch).mockRejectedValue(new Error("403"));
		const { result } = setup([issue(1, 1), issue(2, 2)]);
		let done: Promise<void> | undefined;
		act(() => {
			done = result.current.moveIssue("i2", { beforeId: "i1" });
		});
		expect(result.current.issues.find((i) => i.id === "i2")?.rank).toBe("0|a0");
		await act(() => done);
		expect(result.current.issues.find((i) => i.id === "i2")?.rank).toBe("0|a2");
		expect(result.current.updateError).toContain("Reorder failed");
	});

	it("sends quick successive moves one after another", async () => {
		const resolvers: Array<() => void> = [];
		vi.mocked(apiFetch).mockImplementation(
			() =>
				new Promise((resolve) => {
					resolvers.push(() => resolve({ rank: "0|Zz" } as never));
				}) as never
		);
		const { result } = setup([issue(1, 1), issue(2, 2), issue(3, 3)]);
		let second: Promise<void> | undefined;
		act(() => {
			result.current.moveIssue("i3", { beforeId: "i2" });
			second = result.current.moveIssue("i3", { beforeId: "i1" });
		});
		await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
		await act(async () => resolvers[0]());
		await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
		await act(async () => {
			resolvers[1]();
			await second;
		});
		expect(
			vi.mocked(apiFetch).mock.calls.map(([, opts]) => (opts as { body: unknown }).body)
		).toEqual([{ beforeId: "i2" }, { beforeId: "i1" }]);
	});
});

const RANK_FILTERS: Parameters<typeof useIssueFetching>[2] = {
	filterStatuses: [],
	filterPriorities: [],
	filterProject: "",
	filterType: "",
	filterEpicId: "",
	filterSprintId: "",
	hideEpics: false,
	filterDateField: "",
	filterDateFrom: "",
	filterDateTo: "",
	orderBy: "rank",
};

describe("loading more of the rank order", () => {
	it("skips an issue the next page repeats (one moved since the last page)", async () => {
		vi.mocked(apiFetch)
			.mockResolvedValueOnce({
				items: [issue(1, 1), issue(2, 2)],
				nextCursor: "c",
				total: 3,
			} as never)
			.mockResolvedValueOnce({
				items: [issue(2, 3), issue(3, 4)],
				nextCursor: null,
				total: null,
			} as never);
		const { result } = renderHook(() => useIssueFetching("ws", "list", RANK_FILTERS, [], []));
		await waitFor(() => expect(result.current.issues).toHaveLength(2));
		await act(async () => result.current.loadMore());
		expect(result.current.issues.map((i) => i.id)).toEqual(["i1", "i2", "i3"]);
	});
});

describe("sprint view request", () => {
	it("asks for the sprint's issues in rank order", async () => {
		vi.mocked(apiFetch).mockResolvedValue({ items: [], nextCursor: null, total: 0 } as never);
		renderHook(() =>
			useIssueFetching("ws", "board", { ...RANK_FILTERS, filterSprintId: "sprint-1" }, [], [])
		);
		await waitFor(() => expect(apiFetch).toHaveBeenCalled());
		for (const [path] of vi.mocked(apiFetch).mock.calls) {
			const qs = new URL(path as string, "http://x").searchParams;
			expect(qs.get("sprintId")).toBe("sprint-1");
			expect(qs.get("orderBy")).toBe("rank");
		}
	});
});
