import {
	act,
	cleanup,
	fireEvent,
	render,
	renderHook,
	screen,
	waitFor,
	within,
} from "@testing-library/preact";
import { useState } from "preact/hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderUiError } from "../../i18n";
import { hitTest, mouseDrag, pointerDown, pointerMove, pointerUp } from "../../test/pointer";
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
import { LONG_PRESS_MS } from "./usePointerDrag";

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

/** Lay out a list's items top to bottom, 40px tall with 10px gaps (jsdom has no layout). */
function stackRects(items: Element[]) {
	items.forEach((item, i) => {
		const top = i * 50;
		item.getBoundingClientRect = () => ({ top, bottom: top + 40, height: 40 }) as DOMRect;
	});
}

/** Hold a finger on `source` until it lifts, then drop it on `target`. */
function longPressDrag(source: Element, target: Element) {
	vi.useFakeTimers();
	hitTest(source);
	pointerDown(source, 100, 100, "touch");
	act(() => {
		vi.advanceTimersByTime(LONG_PRESS_MS);
	});
	hitTest(target);
	act(() => pointerMove(100, 160, "touch"));
	act(() => pointerUp(100, 160, "touch"));
	vi.useRealTimers();
}

const liveRegion = () => document.querySelector("[aria-live]")?.textContent;

function altKey(el: Element, key: "ArrowUp" | "ArrowDown") {
	fireEvent.keyDown(el, { key, altKey: true });
}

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

	const handleOf = (n: number) =>
		within(screen.getByText(`Issue ${n}`).closest("[data-drag-id]") as HTMLElement).getByTestId(
			"drag-handle"
		);

	it("drops a row dragged by its handle below the row it lands on when moving down", () => {
		const r = reorder();
		renderList([issue(1, 1), issue(2, 2), issue(3, 3)], r);
		mouseDrag(handleOf(1), screen.getByText("Issue 3"));
		expect(r.onMove).toHaveBeenCalledWith("i1", { afterId: "i3" });
	});

	it("drops a row above the row it lands on when moving up", () => {
		const r = reorder();
		renderList([issue(1, 1), issue(2, 2), issue(3, 3)], r);
		mouseDrag(handleOf(3), screen.getByText("Issue 2"));
		expect(r.onMove).toHaveBeenCalledWith("i3", { beforeId: "i2" });
	});

	it("drops nothing on the row it started from or off the list", () => {
		const r = reorder();
		renderList([issue(1, 1), issue(2, 2)], r);
		mouseDrag(handleOf(1), screen.getByText("Issue 1"));
		mouseDrag(handleOf(1), document.body);
		expect(r.onMove).not.toHaveBeenCalled();
	});

	it("drops a row released in the gap below the last row after that row", () => {
		const r = reorder();
		const { container } = renderList([issue(1, 1), issue(2, 2), issue(3, 3)], r);
		const list = container.querySelector("[data-drag-list]") as HTMLElement;
		stackRects(Array.from(list.querySelectorAll("[data-drag-id]")));
		// mouseDrag lets go at y=140: below the last row, which ends at 140 - 10.
		mouseDrag(handleOf(1), list);
		expect(r.onMove).toHaveBeenCalledWith("i1", { afterId: "i3" });
	});

	it("makes the handle a keyboard control: Alt+Arrow moves the row and says where", () => {
		const r = reorder();
		renderList([issue(1, 1), issue(2, 2), issue(3, 3)], r);
		const handle = screen.getByRole("button", { name: "Reorder PROJ-2" });
		expect(handle.getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowUp Alt+ArrowDown");
		altKey(handle, "ArrowUp");
		expect(r.onMove).toHaveBeenLastCalledWith("i2", { beforeId: "i1" });
		expect(liveRegion()).toBe("PROJ-2 moved to position 1 of 3");
		altKey(handle, "ArrowDown");
		expect(r.onMove).toHaveBeenLastCalledWith("i2", { afterId: "i3" });
		expect(liveRegion()).toBe("PROJ-2 moved to position 3 of 3");
	});

	it("moves nothing past the ends, ignores arrows without Alt, and says why", () => {
		const r = reorder();
		renderList([issue(1, 1), issue(2, 2)], r);
		altKey(screen.getByRole("button", { name: "Reorder PROJ-1" }), "ArrowUp");
		expect(liveRegion()).toBe("PROJ-1 is already first");
		altKey(screen.getByRole("button", { name: "Reorder PROJ-2" }), "ArrowDown");
		expect(liveRegion()).toBe("PROJ-2 is already last");
		fireEvent.keyDown(screen.getByRole("button", { name: "Reorder PROJ-2" }), { key: "ArrowUp" });
		expect(r.onMove).not.toHaveBeenCalled();
	});

	it("has no arrow buttons, and no drag unless sorted by rank", () => {
		renderList([issue(1, 1), issue(2, 2)], reorder());
		expect(screen.queryByRole("button", { name: /Move PROJ-/ })).toBeNull();
		cleanup();
		renderList([issue(1, 1), issue(2, 2)], null);
		expect(screen.queryAllByTestId("drag-handle")).toHaveLength(0);
		expect(screen.getByText("Issue 1").closest("[data-drag-id]")).toBeNull();
	});

	it("gives phone cards a touch drag handle", () => {
		stubPhoneWidth();
		const r = reorder();
		renderList([issue(1, 1), issue(2, 2)], r);
		expect(screen.queryByRole("table")).toBeNull();
		const handle = handleOf(1);
		expect(handle.className).toContain("touch-none");
		expect(handle.className).toContain("pointer-coarse:min-h-11");
		hitTest(handle);
		pointerDown(handle, 100, 100, "touch");
		hitTest(screen.getByText("Issue 2"));
		pointerMove(100, 160, "touch");
		pointerUp(100, 160, "touch");
		expect(r.onMove).toHaveBeenCalledWith("i1", { afterId: "i2" });
	});

	it.each(["table row", "phone card"])("lifts a %s on a long press on its title", (layout) => {
		if (layout === "phone card") stubPhoneWidth();
		const r = reorder();
		renderList([issue(1, 1), issue(2, 2)], r);
		longPressDrag(screen.getByText("Issue 1"), screen.getByText("Issue 2"));
		expect(r.onMove).toHaveBeenCalledWith("i1", { afterId: "i2" });
	});

	it("doesn't drag a row by mouse from outside its handle", () => {
		const r = reorder();
		renderList([issue(1, 1), issue(2, 2)], r);
		mouseDrag(screen.getByText("Issue 1"), screen.getByText("Issue 2"));
		expect(r.onMove).not.toHaveBeenCalled();
	});

	it("lets a phone card's handle reorder by keyboard too", () => {
		stubPhoneWidth();
		const r = reorder();
		renderList([issue(1, 1), issue(2, 2)], r);
		altKey(screen.getByRole("button", { name: "Reorder PROJ-1" }), "ArrowDown");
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

	const table = (section: string) =>
		within(within(screen.getByRole("region", { name: section })).getByRole("table"));
	const rowHandle = (section: string, n: number) =>
		within(table(section).getByText(`Issue ${n}`).closest("tr") as HTMLElement).getByTestId(
			"drag-handle"
		);

	it("reorders inside a sprint section against that section's rows only", () => {
		const r = reorder();
		renderBacklog(r);
		fireEvent.click(screen.getByRole("button", { name: "Sprint 1" }));
		mouseDrag(rowHandle("Sprint 1", 3), table("Backlog").getByText("Issue 2"));
		expect(r.onMove).not.toHaveBeenCalled();
		mouseDrag(rowHandle("Sprint 1", 3), table("Sprint 1").getByText("Issue 1"));
		expect(r.onMove).toHaveBeenCalledWith("i3", { beforeId: "i1" });
	});

	it("reorders a backlog row by keyboard against its own section only", () => {
		const r = reorder();
		renderBacklog(r);
		altKey(table("Backlog").getByRole("button", { name: "Reorder PROJ-2" }), "ArrowDown");
		expect(r.onMove).toHaveBeenCalledWith("i2", { afterId: "i4" });
		expect(liveRegion()).toBe("PROJ-2 moved to position 2 of 2");
	});

	it("reorders the Backlog section by drag", () => {
		const r = reorder();
		renderBacklog(r);
		mouseDrag(rowHandle("Backlog", 4), table("Backlog").getByText("Issue 2"));
		expect(r.onMove).toHaveBeenLastCalledWith("i4", { beforeId: "i2" });
	});

	it("lifts a table row or phone card on a long press on its title", () => {
		const r = reorder();
		renderBacklog(r);
		const [row1, card1] = screen.getAllByText("Issue 2");
		const [row2, card2] = screen.getAllByText("Issue 4");
		longPressDrag(row1, row2);
		longPressDrag(card2, card1);
		expect(r.onMove.mock.calls).toEqual([
			["i2", { afterId: "i4" }],
			["i4", { beforeId: "i2" }],
		]);
	});

	it("gives phone cards in every section a drag handle and no arrow buttons", () => {
		const { container } = renderBacklog(reorder());
		fireEvent.click(screen.getByRole("button", { name: "Sprint 1" }));
		const cardLists = container.querySelectorAll(".max-sm\\:flex-col");
		expect(cardLists).toHaveLength(2);
		for (const cards of cardLists) {
			expect(within(cards as HTMLElement).getAllByTestId("drag-handle")).toHaveLength(2);
		}
		expect(screen.queryByRole("button", { name: /^Move PROJ-/ })).toBeNull();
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

	const card = (n: number) => screen.getByText(`Issue ${n}`).closest("article") as HTMLElement;

	it("ranks a card dropped on a card in its own column without changing its status", () => {
		const r = reorder();
		const changeStatus = renderBoard(r);
		mouseDrag(card(2), screen.getByText("Issue 1"));
		expect(r.onMove).toHaveBeenCalledWith("i2", { beforeId: "i1" });
		expect(changeStatus).not.toHaveBeenCalled();
	});

	it("still changes status when a card is dropped on a card in another column", () => {
		const r = reorder();
		const changeStatus = renderBoard(r);
		mouseDrag(card(1), screen.getByText("Issue 3"));
		expect(r.onMove).not.toHaveBeenCalled();
		expect(changeStatus).toHaveBeenCalledWith("i1", "st-doing");
	});

	it("changes nothing when a card is dropped on its own column's header", () => {
		const r = reorder();
		const changeStatus = renderBoard(r);
		mouseDrag(card(1), screen.getByRole("region", { name: "Todo column" }));
		expect(r.onMove).not.toHaveBeenCalled();
		expect(changeStatus).not.toHaveBeenCalled();
	});

	it("puts a card dropped below the last card of its column at the end", () => {
		const r = reorder();
		const changeStatus = renderBoard(r);
		const cards = within(screen.getByRole("region", { name: "Todo column" }));
		const list = cards.getByText("Issue 1").closest("[data-drag-list]") as HTMLElement;
		stackRects(Array.from(list.querySelectorAll("[data-drag-id]")));
		mouseDrag(card(1), list);
		expect(r.onMove).toHaveBeenCalledWith("i1", { afterId: "i2" });
		expect(changeStatus).not.toHaveBeenCalled();
	});

	it("changes no status for a card that vanished mid-drag (a refetch dropped it)", () => {
		const r = reorder();
		const changeStatus = vi.fn();
		const props = {
			projects: [],
			statuses: STATUSES,
			members: [],
			changeStatus,
			changeAssignees: () => {},
			reorder: r,
		};
		const { rerender } = render(<BoardView {...props} issues={[issue(1, 1), issue(2, 2)]} />);
		hitTest(card(1));
		pointerDown(card(1), 100, 100);
		pointerMove(100, 140);
		rerender(<BoardView {...props} issues={[issue(2, 2)]} />);
		hitTest(screen.getByRole("region", { name: "In Progress column" }));
		pointerMove(100, 400);
		pointerUp(100, 400);
		fireEvent.click(document.body);
		expect(changeStatus).not.toHaveBeenCalled();
		expect(r.onMove).not.toHaveBeenCalled();
	});

	it("reorders a focused card's link with Alt+Arrow within its column", () => {
		const r = reorder();
		renderBoard(r);
		const link = screen.getByText("Issue 1").closest("a") as HTMLElement;
		expect(link.getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowUp Alt+ArrowDown");
		altKey(link, "ArrowDown");
		expect(r.onMove).toHaveBeenCalledWith("i1", { afterId: "i2" });
		expect(liveRegion()).toBe("PROJ-1 moved to position 2 of 2");
		altKey(screen.getByText("Issue 3").closest("a") as HTMLElement, "ArrowUp");
		expect(liveRegion()).toBe("PROJ-3 is already first");
	});

	it("has no arrow buttons on cards", () => {
		renderBoard(reorder());
		expect(screen.queryByRole("button", { name: /^Move PROJ-/ })).toBeNull();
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
		expect(renderUiError(result.current.updateError)).toContain("Reorder failed");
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
