import { act, renderHook } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../../utils/api-client";
import type { Issue, TaskStatus } from "../board-utils";
import { useIssueMutations } from "./useIssueMutations";

vi.mock("../../utils/api-client", () => ({ apiFetch: vi.fn() }));

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

const STATUSES = [
	{ id: "st-todo", key: "todo", name: "To do", category: "todo" },
	{ id: "st-done", key: "done", name: "Done", category: "done" },
] as TaskStatus[];

function setup() {
	const calls: Array<{ path: string; done: () => void }> = [];
	vi.mocked(apiFetch).mockImplementation((path: string) => {
		const d = deferred();
		calls.push({ path, done: d.resolve });
		return d.promise as never;
	});
	const setIssues = vi.fn() as unknown as (u: (prev: Issue[]) => Issue[]) => void;
	const { result } = renderHook(() =>
		useIssueMutations("ws", STATUSES, setIssues as never, vi.fn().mockResolvedValue(undefined))
	);
	return { calls, result };
}

describe("useIssueMutations", () => {
	afterEach(() => vi.mocked(apiFetch).mockReset());

	it("ignores a second status change on an issue whose first change is still saving", async () => {
		const { calls, result } = setup();

		act(() => {
			result.current.changeStatus("i1", "st-done");
			result.current.changeStatus("i1", "st-todo");
		});

		expect(calls.map((c) => c.path)).toEqual(["/api/issues/i1"]);
		await act(async () => calls[0].done());
	});

	it("ignores a second priority change on an issue whose first change is still saving", async () => {
		const { calls, result } = setup();

		act(() => {
			result.current.changePriority("i1", "high");
			result.current.changePriority("i1", "low");
		});

		expect(calls).toHaveLength(1);
		await act(async () => calls[0].done());
	});

	it("keeps another issue marked busy when an earlier save finishes first", async () => {
		const { calls, result } = setup();

		act(() => {
			result.current.changeStatus("i1", "st-done");
		});
		act(() => {
			result.current.changeStatus("i2", "st-done");
		});
		await act(async () => calls[0].done());

		expect(result.current.updatingId).toBe("i2");
		await act(async () => calls[1].done());
		expect(result.current.updatingId).toBeNull();
	});
});
