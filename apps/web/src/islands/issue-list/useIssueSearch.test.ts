import { act, renderHook } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../../utils/api-client";
import { useIssueSearch } from "./useIssueSearch";

vi.mock("../../utils/api-client", () => ({ apiFetch: vi.fn() }));

function deferred<T>() {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const hit = (id: string, title: string) => ({
	id,
	number: 1,
	title,
	status: "todo",
	priority: "none",
	project_id: "p1",
	project_key: "PROJ",
	project_name: "Projektor",
});

async function typeQuery(setQuery: (q: string) => void, q: string) {
	act(() => setQuery(q));
	await act(async () => {
		await vi.advanceTimersByTimeAsync(300);
	});
}

describe("useIssueSearch", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => {
		vi.useRealTimers();
		vi.mocked(apiFetch).mockReset();
	});

	it("keeps the newer query's results when an older search answers last", async () => {
		const pending = new Map<string, ReturnType<typeof deferred<unknown>>>();
		vi.mocked(apiFetch).mockImplementation((path: string) => {
			const d = deferred<unknown>();
			pending.set(new URL(path, "http://x").searchParams.get("q") ?? "", d);
			return d.promise as never;
		});
		const { result } = renderHook(() => useIssueSearch("ws"));

		await typeQuery(result.current.setSearchQuery, "ab");
		await typeQuery(result.current.setSearchQuery, "abc");
		await act(async () => pending.get("abc")?.resolve([hit("i2", "abc match")]));
		await act(async () => pending.get("ab")?.resolve([hit("i1", "ab match")]));

		expect(result.current.searchResults?.map((r) => r.title)).toEqual(["abc match"]);
		expect(result.current.searchLoading).toBe(false);
	});

	it("reports a failed search as an error instead of an empty result list", async () => {
		vi.mocked(apiFetch).mockRejectedValue(new Error("HTTP 503"));
		const { result } = renderHook(() => useIssueSearch("ws"));

		await typeQuery(result.current.setSearchQuery, "abc");

		expect(result.current.searchError).toBe("HTTP 503");
		expect(result.current.searchResults).toBeNull();
		expect(result.current.searchLoading).toBe(false);
	});

	it("narrows the search to the active tag filter (PROJ-1167)", async () => {
		vi.mocked(apiFetch).mockResolvedValue([] as never);
		const { result } = renderHook(() => useIssueSearch("ws", ["bug", "ui"], "any"));

		await typeQuery(result.current.setSearchQuery, "crash");

		const qs = new URL(vi.mocked(apiFetch).mock.calls[0][0] as string, "http://x").searchParams;
		expect(qs.get("q")).toBe("crash");
		expect(qs.getAll("labels")).toEqual(["bug", "ui"]);
		expect(qs.get("labelsMode")).toBe("any");
	});
});
