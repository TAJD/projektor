import { act, renderHook } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderUiError } from "../../i18n";
import { apiFetch } from "../../utils/api-client";
import type { Issue, TaskStatus } from "../board-utils";
import { useIssueMutations } from "./useIssueMutations";

vi.mock("../../utils/api-client", () => ({ apiFetch: vi.fn() }));

const STATUSES = [
	{ id: "st-todo", key: "todo", name: "To do", category: "todo" },
	{ id: "st-done", key: "done", name: "Done", category: "done" },
] as TaskStatus[];

function setup() {
	const calls: Array<{ path: string; body: unknown; done: () => void; fail: () => void }> = [];
	vi.mocked(apiFetch).mockImplementation(
		(path: string, opts?: { body?: unknown }) =>
			new Promise<void>((done, reject) => {
				calls.push({ path, body: opts?.body, done, fail: () => reject(new Error("403")) });
			}) as never
	);
	const setIssues = vi.fn() as unknown as (u: (prev: Issue[]) => Issue[]) => void;
	const fetchIssues = vi.fn().mockResolvedValue(undefined);
	const { result } = renderHook(() =>
		useIssueMutations("ws", STATUSES, setIssues as never, fetchIssues)
	);
	return { calls, result, setIssues: vi.mocked(setIssues), fetchIssues };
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

	it("applies an assignee change at once and saves the ids", async () => {
		const { calls, result, setIssues } = setup();

		act(() => {
			result.current.changeAssignees("i1", [{ id: "u1", name: "Ana" }]);
		});

		const update = setIssues.mock.calls[0][0] as (prev: Issue[]) => Issue[];
		const [next] = update([{ id: "i1", assignee_id: null, assignee_name: null } as Issue]);
		expect(next.assignees).toEqual([{ id: "u1", name: "Ana" }]);
		expect(next.assignee_id).toBe("u1");
		expect(next.assignee_name).toBe("Ana");
		expect(calls.map((c) => [c.path, c.body])).toEqual([
			["/api/issues/i1", { assigneeIds: ["u1"] }],
		]);
		await act(async () => calls[0].done());
	});

	it("sends only the latest assignee set once the in-flight save finishes", async () => {
		const { calls, result } = setup();

		act(() => {
			result.current.changeAssignees("i1", [{ id: "u1", name: "Ana" }]);
			result.current.changeAssignees("i1", [
				{ id: "u1", name: "Ana" },
				{ id: "u2", name: "Ben" },
			]);
			result.current.changeAssignees("i1", [{ id: "u2", name: "Ben" }]);
		});
		expect(calls).toHaveLength(1);

		await act(async () => calls[0].done());
		expect(calls.map((c) => c.body)).toEqual([{ assigneeIds: ["u1"] }, { assigneeIds: ["u2"] }]);

		await act(async () => calls[1].done());
		act(() => {
			result.current.changeAssignees("i1", []);
		});
		expect(calls.map((c) => c.body)).toHaveLength(3);
		await act(async () => calls[2].done());
	});

	it("reports a refused assignee change and reloads the authoritative issues", async () => {
		const { calls, result, fetchIssues } = setup();

		act(() => {
			result.current.changeAssignees("i1", [{ id: "u1", name: "Ana" }]);
		});
		await act(async () => calls[0].fail());

		expect(result.current.updateError).toMatchObject({
			key: "issues.error.assigneeUpdate",
			params: { error: "Error: 403" },
		});
		expect(renderUiError(result.current.updateError)).toContain("Assignee update failed");
		expect(fetchIssues).toHaveBeenCalledTimes(1);
	});
});
