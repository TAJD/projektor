import { act, renderHook } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFeatureConfig } from "../utils/brand";
import { __resetLiveForTests } from "./live";
import { useLive, useLiveBurst } from "./use-live";

vi.mock("../utils/brand", () => ({ getFeatureConfig: vi.fn() }));

class MockWebSocket {
	static instances: MockWebSocket[] = [];
	url: string;
	readyState = 0;
	sent: string[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;
	onclose: ((event: CloseEvent) => void) | null = null;
	onerror: ((event: Event) => void) | null = null;

	constructor(url: string) {
		this.url = url;
		MockWebSocket.instances.push(this);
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

	sentJson(): Array<Record<string, unknown>> {
		return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
	}

	get lastSent(): Record<string, unknown> | undefined {
		const all = this.sentJson();
		return all[all.length - 1];
	}
}

const FEATURES_ON = { realtime: { enabled: true } };

async function flush() {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(0);
	});
}

beforeEach(() => {
	vi.useFakeTimers();
	MockWebSocket.instances = [];
	vi.stubGlobal("WebSocket", MockWebSocket);
	vi.mocked(getFeatureConfig).mockClear();
	vi.mocked(getFeatureConfig).mockResolvedValue(FEATURES_ON);
});

afterEach(() => {
	__resetLiveForTests();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("useLive", () => {
	it("subscribes with the view's filters and resubscribes only when they change", async () => {
		const onEvent = vi.fn();
		const onResync = vi.fn();
		const { rerender, unmount } = renderHook(
			(props: { eventTypes: string[] }) =>
				useLive({
					workspaceSlug: "ws",
					projects: ["p1"],
					eventTypes: props.eventTypes,
					onEvent,
					onResync,
				}),
			{ initialProps: { eventTypes: ["issue.*"] } }
		);
		await flush();
		expect(MockWebSocket.instances).toHaveLength(1);
		const ws = MockWebSocket.instances[0];
		expect(ws.url).toBe(`ws://${location.host}/api/realtime?workspace=ws`);

		await act(async () => {
			ws.open();
		});
		expect(ws.sentJson()).toEqual([
			{ action: "subscribe", projects: ["p1"], eventTypes: ["issue.*"] },
		]);

		// A fresh array with the same contents must not resubscribe.
		rerender({ eventTypes: ["issue.*"] });
		await flush();
		expect(ws.sentJson()).toHaveLength(1);

		// Changed filters update the shared subscription.
		rerender({ eventTypes: ["issue.*", "comment.*"] });
		await flush();
		expect(ws.lastSent).toEqual({
			action: "subscribe",
			projects: ["p1"],
			eventTypes: ["comment.*", "issue.*"],
		});

		unmount();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(1_000);
		});
		expect(ws.readyState).toBe(3);
	});

	it("hands events to the latest callback and calls onResync on the subscribed ack", async () => {
		const first = vi.fn();
		const second = vi.fn();
		const onResync = vi.fn();
		const { rerender } = renderHook(
			(props: { onEvent: (event: unknown) => void }) =>
				useLive({
					workspaceSlug: "ws",
					projects: ["p1"],
					eventTypes: ["issue.*"],
					onEvent: props.onEvent as never,
					onResync,
				}),
			{ initialProps: { onEvent: first } }
		);
		await flush();
		const ws = MockWebSocket.instances[0];
		await act(async () => {
			ws.open();
			ws.receive({ type: "subscribed", filters: {}, timestamp: 1 });
		});
		expect(onResync).toHaveBeenCalledTimes(1);

		rerender({ onEvent: second });
		const event = { type: "issue.created", projectId: "p1", data: { id: "i1" } };
		await act(async () => {
			ws.receive(event);
		});
		expect(second).toHaveBeenCalledWith(event);
		expect(first).not.toHaveBeenCalled();
	});

	it("does not subscribe while disabled and subscribes once enabled", async () => {
		const onEvent = vi.fn();
		const { rerender } = renderHook(
			(props: { enabled: boolean }) =>
				useLive({
					workspaceSlug: "ws",
					projects: ["p1"],
					eventTypes: ["issue.*"],
					enabled: props.enabled,
					onEvent,
				}),
			{ initialProps: { enabled: false } }
		);
		await flush();
		expect(MockWebSocket.instances).toHaveLength(0);

		rerender({ enabled: true });
		await flush();
		expect(MockWebSocket.instances).toHaveLength(1);
	});
});

describe("useLiveBurst", () => {
	it("coalesces a burst into one trailing callback", () => {
		const callback = vi.fn();
		let trigger = () => {};
		renderHook(() => {
			trigger = useLiveBurst(callback, 80);
		});

		act(() => {
			trigger();
			trigger();
			trigger();
		});
		expect(callback).not.toHaveBeenCalled();
		act(() => {
			vi.advanceTimersByTime(79);
		});
		expect(callback).not.toHaveBeenCalled();
		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(callback).toHaveBeenCalledTimes(1);
	});

	it("cancels a pending callback on unmount", () => {
		const callback = vi.fn();
		let trigger = () => {};
		const { unmount } = renderHook(() => {
			trigger = useLiveBurst(callback, 80);
		});
		act(() => {
			trigger();
		});
		unmount();
		act(() => {
			vi.advanceTimersByTime(500);
		});
		expect(callback).not.toHaveBeenCalled();
	});
});
