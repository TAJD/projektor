import { act, renderHook, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetLiveForTests, subscribeLive } from "../../lib/live";
import { apiFetch } from "../../utils/api-client";
import { getFeatureConfig } from "../../utils/brand";
import type { Issue, TaskStatus } from "../board-utils";
import { useIssueMutations } from "./useIssueMutations";

vi.mock("../../utils/brand", () => ({ getFeatureConfig: vi.fn() }));
vi.mock("../../utils/api-client", () => ({ apiFetch: vi.fn() }));

class MockWebSocket {
	static instances: MockWebSocket[] = [];
	readyState = 0;
	sent: string[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;
	onclose: ((event: CloseEvent) => void) | null = null;
	onerror: ((event: Event) => void) | null = null;

	constructor(url: string) {
		MockWebSocket.instances.push(this);
		void url;
	}

	send(data: string) {
		this.sent.push(data);
	}

	close() {
		this.readyState = 3;
	}

	open() {
		this.readyState = 1;
		this.onopen?.();
	}

	receive(message: unknown) {
		this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent);
	}
}

const STATUSES = [
	{ id: "st-todo", key: "todo", name: "Todo", category: "todo", color: null },
	{ id: "st-done", key: "done", name: "Done", category: "done", color: null },
] as TaskStatus[];

beforeEach(() => {
	__resetLiveForTests();
	MockWebSocket.instances = [];
	vi.stubGlobal("WebSocket", MockWebSocket);
	vi.mocked(getFeatureConfig).mockResolvedValue({
		realtime: { enabled: true },
	});
});

afterEach(() => {
	__resetLiveForTests();
	vi.mocked(apiFetch).mockReset();
	vi.mocked(getFeatureConfig).mockReset();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

async function openLive(): Promise<{ ws: MockWebSocket; onEvent: ReturnType<typeof vi.fn> }> {
	const onEvent = vi.fn();
	offRef = subscribeLive({ projects: ["p1"], eventTypes: ["issue.*"], onEvent }, "ws");
	await waitFor(() => expect(MockWebSocket.instances.length).toBe(1));
	const ws = MockWebSocket.instances[0];
	act(() => {
		ws.open();
		ws.receive({ type: "subscribed", filters: {}, timestamp: 1 });
	});
	return { ws, onEvent };
}
let offRef: (() => void) | null = null;

function setupMutations() {
	const calls: Array<{ path: string; body: unknown; done: (value?: unknown) => void }> = [];
	vi.mocked(apiFetch).mockImplementation(
		(path: string, opts?: { body?: unknown }) =>
			new Promise<unknown>((done) => {
				calls.push({ path, body: opts?.body, done: (value?: unknown) => done(value) });
			}) as never
	);
	const setIssues = vi.fn() as unknown as (u: (prev: Issue[]) => Issue[]) => void;
	const fetchIssues = vi.fn().mockResolvedValue(undefined);
	const { result } = renderHook(() =>
		useIssueMutations("ws", STATUSES, setIssues as never, fetchIssues)
	);
	return { calls, result, fetchIssues };
}

describe("useIssueMutations — own-write echoes over the live socket", () => {
	it("ignores the echo of its own status write and still delivers another writer's", async () => {
		const { ws, onEvent } = await openLive();
		const { calls, result, fetchIssues } = setupMutations();

		act(() => {
			result.current.changeStatus("i1", "st-done");
		});
		expect(calls).toHaveLength(1);

		// The hub broadcasts before the PATCH response is handled; this is our echo.
		act(() => {
			ws.receive({
				type: "issue.status_changed",
				projectId: "p1",
				data: { id: "i1", updates: { statusId: "st-done" } },
			});
		});
		expect(onEvent).not.toHaveBeenCalled();

		await act(async () => calls[0].done());
		expect(fetchIssues).not.toHaveBeenCalled();

		// Another writer's change to the same issue still reaches the view.
		act(() => {
			ws.receive({
				type: "issue.status_changed",
				projectId: "p1",
				data: { id: "i1", updates: { statusId: "st-todo" } },
			});
		});
		expect(onEvent).toHaveBeenCalledTimes(1);
		offRef?.();
	});

	it("ignores the echo of its own priority and reorder writes", async () => {
		const { ws, onEvent } = await openLive();
		const { calls, result } = setupMutations();

		act(() => {
			result.current.changePriority("i1", "high");
		});
		act(() => {
			ws.receive({
				type: "issue.updated",
				projectId: "p1",
				data: { id: "i1", updates: { priority: "high" } },
			});
		});
		expect(onEvent).not.toHaveBeenCalled();
		await act(async () => calls[0].done());

		await act(async () => {
			void result.current.moveIssue("i1", { beforeId: "i2" });
			await Promise.resolve();
		});
		act(() => {
			ws.receive({
				type: "issue.updated",
				projectId: "p1",
				data: { id: "i1", updates: { rank: "0|new" } },
			});
		});
		expect(onEvent).not.toHaveBeenCalled();
		await act(async () => calls[1].done({ rank: "0|new" }));
		offRef?.();
	});
});
