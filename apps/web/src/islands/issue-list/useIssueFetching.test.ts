import { act, renderHook, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../../utils/api-client";
import type { ViewMode } from "./types-view";
import { applyTagFilterParams, useIssueFetching } from "./useIssueFetching";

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

describe("applyTagFilterParams (PROJ-1167)", () => {
	it("adds nothing without tags", () => {
		expect(applyTagFilterParams(new URLSearchParams(), [], "any").toString()).toBe("");
	});

	it("sends one labels param per tag so a comma stays inside its name", () => {
		const qs = applyTagFilterParams(new URLSearchParams(), ["bug", "a,b"], "all");
		expect(qs.getAll("labels")).toEqual(["bug", "a,b"]);
		expect(qs.has("labelsMode")).toBe(false);
	});

	it("keeps a lone tag with a comma whole by sending labels as a JSON array", () => {
		const qs = applyTagFilterParams(new URLSearchParams(), ["a,b"], "all");
		expect(qs.getAll("labels")).toEqual(['["a,b"]']);
		expect(applyTagFilterParams(new URLSearchParams(), ["bug"], "all").toString()).toBe(
			"labels=bug"
		);
	});

	it("sends labelsMode=any only when it changes the result", () => {
		expect(
			applyTagFilterParams(new URLSearchParams(), ["bug", "ui"], "any").get("labelsMode")
		).toBe("any");
		expect(applyTagFilterParams(new URLSearchParams(), ["bug"], "any").has("labelsMode")).toBe(
			false
		);
	});
});

describe("useIssueFetching tag filter is applied server-side (PROJ-1167)", () => {
	afterEach(() => vi.mocked(apiFetch).mockReset());

	it.each<ViewMode>(["list", "board", "backlog"])(
		"every %s request carries the tags",
		async (view) => {
			vi.mocked(apiFetch).mockResolvedValue({ items: [], nextCursor: null, total: 0 } as never);
			renderHook(() =>
				useIssueFetching(
					"ws",
					view,
					{ ...NO_FILTERS, filterTags: ["bug", "ui"], filterTagsMode: "any" },
					[],
					[]
				)
			);
			await waitFor(() => expect(apiFetch).toHaveBeenCalled());
			for (const [path] of vi.mocked(apiFetch).mock.calls) {
				const qs = new URL(path as string, "http://x").searchParams;
				expect(qs.getAll("labels")).toEqual(["bug", "ui"]);
				expect(qs.get("labelsMode")).toBe("any");
			}
		}
	);
});

describe("follow-up pages keep the tag filter (PROJ-1167 review)", () => {
	afterEach(() => vi.mocked(apiFetch).mockReset());

	const TAGGED = { ...NO_FILTERS, filterTags: ["bug", "ui"], filterTagsMode: "any" as const };
	const pageCalls = () =>
		vi
			.mocked(apiFetch)
			.mock.calls.map(([p]) => new URL(p as string, "http://x").searchParams)
			.filter((qs) => qs.has("cursor"));

	it.each<ViewMode>(["board", "backlog"])(
		"%s pages past the first carry the tags",
		async (view) => {
			vi.mocked(apiFetch).mockImplementation((path: string) => {
				const cursor = new URL(path, "http://x").searchParams.get("cursor");
				return Promise.resolve({ items: [], nextCursor: cursor ? null : "c1", total: 0 }) as never;
			});
			renderHook(() => useIssueFetching("ws", view, TAGGED, [], []));
			await waitFor(() => expect(pageCalls().length).toBeGreaterThan(0));
			for (const qs of pageCalls()) {
				expect(qs.get("cursor")).toBe("c1");
				expect(qs.getAll("labels")).toEqual(["bug", "ui"]);
				expect(qs.get("labelsMode")).toBe("any");
			}
		}
	);

	it("list loadMore carries the tags", async () => {
		vi.mocked(apiFetch).mockResolvedValue({ items: [], nextCursor: "c1", total: 40 } as never);
		const { result } = renderHook(() => useIssueFetching("ws", "list", TAGGED, [], []));
		await waitFor(() => expect(result.current.nextCursor).toBe("c1"));
		await act(() => result.current.loadMore());
		const [qs] = pageCalls();
		expect(qs.get("cursor")).toBe("c1");
		expect(qs.getAll("labels")).toEqual(["bug", "ui"]);
		expect(qs.get("labelsMode")).toBe("any");
	});
});
