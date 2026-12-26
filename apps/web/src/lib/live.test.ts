import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFeatureConfig } from "../utils/brand";
import {
	__resetLiveForTests,
	getLiveStatus,
	type LiveEvent,
	matchesEventType,
	matchesIssueUpdate,
	reconnectDelayMs,
	subscribeLive,
	suppressLiveEcho,
} from "./live";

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

	serverClose(code = 1006, reason = "") {
		this.readyState = 3;
		this.onclose?.({ code, reason } as CloseEvent);
	}

	sentJson(): Array<Record<string, unknown>> {
		return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
	}
}

const FEATURES_ON = { realtime: { enabled: true } };
const FEATURES_OFF = { realtime: { enabled: false } };

function subscriber(
	options: Partial<Parameters<typeof subscribeLive>[0]> = {}
): Parameters<typeof subscribeLive>[0] {
	return {
		onEvent: vi.fn(),
		onResync: vi.fn(),
		...options,
	};
}

async function flush() {
	await vi.advanceTimersByTimeAsync(0);
}

async function connect(
	overrides: Partial<Parameters<typeof subscribeLive>[0]> = {}
): Promise<{ ws: MockWebSocket; sub: ReturnType<typeof subscriber> }> {
	const sub = subscriber(overrides);
	subscribeLive(sub, "ws");
	await flush();
	const ws = MockWebSocket.instances[MockWebSocket.instances.length - 1];
	ws.open();
	ws.receive({ type: "subscribed", filters: {}, timestamp: 1 });
	return { ws, sub };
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

describe("live connection — feature gate", () => {
	it("opens no socket when realtime is disabled", async () => {
		vi.mocked(getFeatureConfig).mockResolvedValue(FEATURES_OFF);
		const unsubscribe = subscribeLive(subscriber(), "ws");
		await flush();
		expect(MockWebSocket.instances).toHaveLength(0);
		expect(getLiveStatus()).toBe("idle");
		unsubscribe();
	});

	it("opens no socket when the feature config cannot be read", async () => {
		vi.mocked(getFeatureConfig).mockRejectedValue(new Error("offline"));
		const unsubscribe = subscribeLive(subscriber(), "ws");
		await flush();
		expect(MockWebSocket.instances).toHaveLength(0);
		unsubscribe();
	});

	it("reads the feature config once per tab", async () => {
		const unsubscribe = subscribeLive(subscriber(), "ws");
		await flush();
		const second = subscribeLive(subscriber(), "ws");
		await flush();
		expect(getFeatureConfig).toHaveBeenCalledTimes(1);
		second();
		unsubscribe();
	});
});

describe("live connection — shared socket", () => {
	it("connects same-origin with the workspace query and shares one socket", async () => {
		const first = subscriber({ projects: ["p1"], eventTypes: ["issue.*"] });
		const second = subscriber({ projects: ["p2"], eventTypes: ["comment.*"] });
		const offFirst = subscribeLive(first, "ws");
		await flush();
		expect(MockWebSocket.instances).toHaveLength(1);
		const ws = MockWebSocket.instances[0];
		expect(ws.url).toBe(`ws://${location.host}/api/realtime?workspace=ws`);
		ws.open();

		expect(ws.sentJson()[0]).toEqual({
			action: "subscribe",
			projects: ["p1"],
			eventTypes: ["issue.*"],
		});

		const offSecond = subscribeLive(second, "ws");
		await flush();
		expect(MockWebSocket.instances).toHaveLength(1);
		expect(ws.sentJson()[ws.sent.length - 1]).toEqual({
			action: "subscribe",
			projects: ["p1", "p2"],
			eventTypes: ["comment.*", "issue.*"],
		});
		offFirst();
		offSecond();
	});

	it("omits project/type filters when any subscriber wants everything", async () => {
		const first = subscriber({ projects: ["p1"], eventTypes: ["issue.*"] });
		const second = subscriber();
		const offFirst = subscribeLive(first, "ws");
		await flush();
		const ws = MockWebSocket.instances[0];
		ws.open();
		const offSecond = subscribeLive(second, "ws");
		await flush();
		expect(ws.sentJson()[ws.sent.length - 1]).toEqual({
			action: "subscribe",
			projects: [],
			eventTypes: [],
		});
		offFirst();
		offSecond();
	});

	it("closes the socket when the last subscriber leaves and reopens for a new view", async () => {
		const sub = subscriber();
		const unsubscribe = subscribeLive(sub, "ws");
		await flush();
		const ws = MockWebSocket.instances[0];
		ws.open();
		unsubscribe();
		// A short grace lets an in-app navigation reuse the connection.
		expect(ws.readyState).toBe(1);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(ws.readyState).toBe(3);

		subscribeLive(subscriber(), "ws");
		await flush();
		expect(MockWebSocket.instances).toHaveLength(2);
	});

	it("reuses an idle socket when a new view subscribes during the grace window", async () => {
		const first = subscriber({ projects: ["p1"], eventTypes: ["issue.*"] });
		const unsubscribe = subscribeLive(first, "ws");
		await flush();
		const ws = MockWebSocket.instances[0];
		ws.open();
		unsubscribe();

		const next = subscriber({ projects: ["p2"], eventTypes: ["issue.*"] });
		subscribeLive(next, "ws");
		await flush();
		expect(MockWebSocket.instances).toHaveLength(1);
		expect(ws.sentJson()[ws.sent.length - 1]).toEqual({
			action: "subscribe",
			projects: ["p2"],
			eventTypes: ["issue.*"],
		});
	});

	it("resyncs every subscriber when the server acknowledges the subscribe", async () => {
		const first = subscriber({ projects: ["p1"] });
		const second = subscriber({ projects: ["p2"] });
		subscribeLive(first, "ws");
		subscribeLive(second, "ws");
		await flush();
		const ws = MockWebSocket.instances[0];
		ws.open();
		expect(first.onResync).not.toHaveBeenCalled();
		ws.receive({ type: "subscribed", filters: {}, timestamp: 1 });
		expect(first.onResync).toHaveBeenCalledTimes(1);
		expect(second.onResync).toHaveBeenCalledTimes(1);
	});

	it("routes events to matching subscribers only, using the hub's wildcard semantics", async () => {
		const issueView = subscriber({ projects: ["p1"], eventTypes: ["issue.*"] });
		const commentView = subscriber({ projects: ["p2"], eventTypes: ["comment.created"] });
		const offA = subscribeLive(issueView, "ws");
		const offB = subscribeLive(commentView, "ws");
		await flush();
		const ws = MockWebSocket.instances[0];
		ws.open();
		ws.receive({ type: "subscribed", filters: {}, timestamp: 1 });

		const issueEvent: LiveEvent = {
			type: "issue.status_changed",
			projectId: "p1",
			data: { id: "i1", updates: { statusId: "s2" } },
		};
		ws.receive(issueEvent);
		expect(issueView.onEvent).toHaveBeenCalledWith(issueEvent);
		expect(commentView.onEvent).not.toHaveBeenCalled();

		const commentEvent: LiveEvent = {
			type: "comment.created",
			projectId: "p2",
			data: { id: "c1", issueId: "i2", authorId: "u1" },
		};
		ws.receive(commentEvent);
		expect(commentView.onEvent).toHaveBeenCalledWith(commentEvent);
		expect(issueView.onEvent).toHaveBeenCalledTimes(1);

		// project mismatch is dropped even if the type matches
		ws.receive({ type: "issue.created", projectId: "p3", data: { id: "i3" } });
		expect(issueView.onEvent).toHaveBeenCalledTimes(1);
		offA();
		offB();
	});

	it("ignores malformed frames and pongs, and stays usable", async () => {
		const { ws, sub } = await connect({ projects: ["p1"], eventTypes: ["issue.*"] });
		ws.onmessage?.({ data: "not json" } as MessageEvent);
		ws.receive({ type: "pong", timestamp: 1 });
		ws.receive({ type: "subscribed", filters: {}, timestamp: 2 });
		ws.receive({ type: "issue.updated", projectId: "p1", data: { id: "i1" } });
		expect(sub.onEvent).toHaveBeenCalledTimes(1);
		expect(sub.onResync).toHaveBeenCalledTimes(2);
	});

	it("matches event type patterns like the server", () => {
		expect(matchesEventType("issue.*", "issue.created")).toBe(true);
		expect(matchesEventType("issue.*", "issue")).toBe(true);
		expect(matchesEventType("issue.*", "comments.created")).toBe(false);
		expect(matchesEventType("comment.created", "comment.created")).toBe(true);
		expect(matchesEventType("comment.created", "comment.created.extra")).toBe(false);
	});
});

describe("live connection — own-write echoes", () => {
	it("drops the next matching event once and lets the next one through", async () => {
		const { ws, sub } = await connect({ projects: ["p1"], eventTypes: ["issue.*"] });
		const release = suppressLiveEcho((event) =>
			matchesIssueUpdate(event, "i1", { statusId: "s2" })
		);
		const echo: LiveEvent = {
			type: "issue.status_changed",
			projectId: "p1",
			data: { id: "i1", updates: { statusId: "s2" } },
		};
		ws.receive(echo);
		expect(sub.onEvent).not.toHaveBeenCalled();

		// A different write is still delivered; the suppressor was consumed.
		const other: LiveEvent = {
			type: "issue.status_changed",
			projectId: "p1",
			data: { id: "i1", updates: { statusId: "s3" } },
		};
		ws.receive(other);
		expect(sub.onEvent).toHaveBeenCalledWith(other);
		release();
	});

	it("matches exact issue patch echoes only", () => {
		const event: LiveEvent = {
			type: "issue.updated",
			data: { id: "i1", updates: { assigneeIds: ["a", "b"] } },
		};
		expect(matchesIssueUpdate(event, "i1", { assigneeIds: ["a", "b"] })).toBe(true);
		expect(matchesIssueUpdate(event, "i1", { assigneeIds: ["a"] })).toBe(false);
		expect(matchesIssueUpdate(event, "i2", { assigneeIds: ["a", "b"] })).toBe(false);
		expect(
			matchesIssueUpdate({ ...event, type: "issue.created" }, "i1", { assigneeIds: ["a", "b"] })
		).toBe(false);
	});

	it("expires a suppressor that never sees its echo", async () => {
		const { ws, sub } = await connect({ projects: ["p1"], eventTypes: ["issue.*"] });
		suppressLiveEcho((event) => matchesIssueUpdate(event, "i1", { priority: "high" }), 100);
		vi.advanceTimersByTime(101);
		ws.receive({
			type: "issue.updated",
			projectId: "p1",
			data: { id: "i1", updates: { priority: "high" } },
		});
		expect(sub.onEvent).toHaveBeenCalledTimes(1);
	});
});

describe("live connection — access loss and reconnects", () => {
	it("stops for the page load on an access/credential close and never reconnects", async () => {
		const { ws } = await connect({ projects: ["p1"], eventTypes: ["issue.*"] });
		ws.serverClose(1008, "Access revoked");
		expect(getLiveStatus()).toBe("stopped");
		await vi.advanceTimersByTimeAsync(120_000);
		expect(MockWebSocket.instances).toHaveLength(1);

		// A new subscriber on the same page cannot revive the stopped connection.
		const off = subscribeLive(subscriber(), "ws");
		await vi.advanceTimersByTimeAsync(10_000);
		expect(MockWebSocket.instances).toHaveLength(1);
		off();
	});

	it("reconnects with exponential backoff and jitter", async () => {
		vi.spyOn(Math, "random").mockReturnValue(0.5);
		const { ws } = await connect({ projects: ["p1"], eventTypes: ["issue.*"] });
		// attempt 1: ceiling 1000ms, jitter 0.5–1.0 at random 0.5 => 750ms
		ws.serverClose(1006);
		expect(getLiveStatus()).toBe("reconnecting");
		await vi.advanceTimersByTimeAsync(749);
		expect(MockWebSocket.instances).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(MockWebSocket.instances).toHaveLength(2);

		// No subscribe acknowledgement before the next failure: attempt 2 doubles to 1500ms.
		MockWebSocket.instances[1].open();
		MockWebSocket.instances[1].serverClose(1006);
		await vi.advanceTimersByTimeAsync(1499);
		expect(MockWebSocket.instances).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(MockWebSocket.instances).toHaveLength(3);
	});

	it("resets the attempt counter once the subscribe is acknowledged", async () => {
		vi.spyOn(Math, "random").mockReturnValue(0.5);
		const { ws } = await connect({ projects: ["p1"], eventTypes: ["issue.*"] });
		ws.serverClose(1006);
		await vi.advanceTimersByTimeAsync(750);
		const second = MockWebSocket.instances[1];
		second.open();
		second.receive({ type: "subscribed", filters: {}, timestamp: 1 });
		second.serverClose(1006);
		await vi.advanceTimersByTimeAsync(750);
		expect(MockWebSocket.instances).toHaveLength(3);
	});

	it("survives a 1012 reconnect-required close by resubscribing", async () => {
		const { ws, sub } = await connect({ projects: ["p1"], eventTypes: ["issue.*"] });
		vi.spyOn(Math, "random").mockReturnValue(0.5);
		ws.serverClose(1012, "Reconnect required");
		await vi.advanceTimersByTimeAsync(750);
		expect(MockWebSocket.instances).toHaveLength(2);
		const second = MockWebSocket.instances[1];
		expect(second.sent).toHaveLength(0);
		second.open();
		expect(second.sentJson()[0]).toEqual({
			action: "subscribe",
			projects: ["p1"],
			eventTypes: ["issue.*"],
		});
		second.receive({ type: "subscribed", filters: {}, timestamp: 1 });
		expect(sub.onResync).toHaveBeenCalledTimes(2);
	});

	it("retries a connection that never acknowledges the subscribe", async () => {
		vi.spyOn(Math, "random").mockReturnValue(0.5);
		const sub = subscriber({ projects: ["p1"] });
		subscribeLive(sub, "ws");
		await flush();
		const ws = MockWebSocket.instances[0];
		ws.open();
		expect(ws.sentJson()).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(9_999);
		expect(MockWebSocket.instances).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		// dropped and scheduled for a backoff retry
		expect(ws.readyState).toBe(3);
		await vi.advanceTimersByTimeAsync(750);
		expect(MockWebSocket.instances).toHaveLength(2);
		expect(sub.onResync).not.toHaveBeenCalled();
	});

	it("computes bounded delays with injected randomness", () => {
		expect(reconnectDelayMs(1, 0)).toBe(500);
		expect(reconnectDelayMs(1, 1)).toBe(1000);
		expect(reconnectDelayMs(3, 0)).toBe(2000);
		expect(reconnectDelayMs(10, 1)).toBe(30_000);
		expect(reconnectDelayMs(50, 1)).toBe(30_000);
	});

	it("stops retrying after five consecutive attempts that never reach subscribed", async () => {
		vi.spyOn(Math, "random").mockReturnValue(0.5);
		subscribeLive(subscriber(), "ws");
		await flush();
		expect(MockWebSocket.instances).toHaveLength(1);

		const delays = [750, 1_500, 3_000, 6_000];
		for (let i = 0; i < 5; i++) {
			MockWebSocket.instances[MockWebSocket.instances.length - 1].serverClose(1006);
			if (i < 4) {
				await vi.advanceTimersByTimeAsync(delays[i]);
				expect(MockWebSocket.instances).toHaveLength(i + 2);
			}
		}
		expect(getLiveStatus()).toBe("stopped");
		expect(MockWebSocket.instances).toHaveLength(5);

		// No further retry for this page load, not even from a new view or visibility.
		await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
		expect(MockWebSocket.instances).toHaveLength(5);
		const off = subscribeLive(subscriber(), "ws");
		document.dispatchEvent(new Event("visibilitychange"));
		await vi.advanceTimersByTimeAsync(10_000);
		expect(MockWebSocket.instances).toHaveLength(5);
		off();
	});

	it("resets the failed-attempt counter once subscribe is acknowledged", async () => {
		vi.spyOn(Math, "random").mockReturnValue(0.5);
		subscribeLive(subscriber(), "ws");
		await flush();
		for (let i = 0; i < 3; i++) {
			MockWebSocket.instances[MockWebSocket.instances.length - 1].serverClose(1006);
			await vi.advanceTimersByTimeAsync([750, 1_500, 3_000][i]);
		}
		expect(MockWebSocket.instances).toHaveLength(4);

		const fourth = MockWebSocket.instances[3];
		fourth.open();
		fourth.receive({ type: "subscribed", filters: {}, timestamp: 1 });
		fourth.serverClose(1006);
		const delays = [750, 1_500, 3_000, 6_000];
		for (let i = 0; i < 4; i++) {
			await vi.advanceTimersByTimeAsync(delays[i]);
			expect(MockWebSocket.instances).toHaveLength(5 + i);
			MockWebSocket.instances[MockWebSocket.instances.length - 1].serverClose(1006);
		}
		// Four fresh failures after the reset are not enough to stop the tab.
		expect(getLiveStatus()).toBe("reconnecting");
		expect(MockWebSocket.instances).toHaveLength(8);
		await vi.advanceTimersByTimeAsync(12_000);
		expect(MockWebSocket.instances).toHaveLength(9);
		// The fifth consecutive failure does stop it.
		MockWebSocket.instances[8].serverClose(1006);
		expect(getLiveStatus()).toBe("stopped");
		await vi.advanceTimersByTimeAsync(60_000);
		expect(MockWebSocket.instances).toHaveLength(9);
	});

	it("counts subscribe-ack timeouts toward the failed-attempt cap", async () => {
		vi.spyOn(Math, "random").mockReturnValue(0.5);
		subscribeLive(subscriber(), "ws");
		await flush();
		const delays = [750, 1_500, 3_000, 6_000];
		for (let i = 0; i < 5; i++) {
			MockWebSocket.instances[MockWebSocket.instances.length - 1].open();
			await vi.advanceTimersByTimeAsync(10_000);
			if (i < 4) await vi.advanceTimersByTimeAsync(delays[i]);
		}
		expect(getLiveStatus()).toBe("stopped");
		expect(MockWebSocket.instances).toHaveLength(5);
	});

	it("stops when the socket constructor throws on every attempt", async () => {
		vi.spyOn(Math, "random").mockReturnValue(0);
		let created = 0;
		class ThrowingWebSocket {
			constructor() {
				created += 1;
				throw new Error("blocked by CSP or offline");
			}
		}
		vi.stubGlobal("WebSocket", ThrowingWebSocket);
		subscribeLive(subscriber(), "ws");
		await flush();
		expect(created).toBe(1);
		const delays = [500, 1_000, 2_000, 4_000];
		for (const delay of delays) await vi.advanceTimersByTimeAsync(delay);
		expect(getLiveStatus()).toBe("stopped");
		expect(created).toBe(5);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(created).toBe(5);
	});
});

describe("live connection — visibility handling", () => {
	it("pings a live socket when the tab becomes visible and reconnects if no pong arrives", async () => {
		const { ws } = await connect({ projects: ["p1"], eventTypes: ["issue.*"] });
		vi.spyOn(Math, "random").mockReturnValue(0.5);
		document.dispatchEvent(new Event("visibilitychange"));
		expect(ws.sentJson()[ws.sent.length - 1]).toEqual({ action: "ping" });
		await vi.advanceTimersByTimeAsync(8_000);
		expect(ws.readyState).toBe(3);
		await vi.advanceTimersByTimeAsync(750);
		expect(MockWebSocket.instances).toHaveLength(2);
	});

	it("keeps the socket when the ping gets a pong", async () => {
		const { ws } = await connect({ projects: ["p1"], eventTypes: ["issue.*"] });
		document.dispatchEvent(new Event("visibilitychange"));
		ws.receive({ type: "pong", timestamp: 1 });
		await vi.advanceTimersByTimeAsync(20_000);
		expect(ws.readyState).toBe(1);
		expect(MockWebSocket.instances).toHaveLength(1);
	});

	it("does nothing while the tab is hidden", async () => {
		const { ws } = await connect({ projects: ["p1"], eventTypes: ["issue.*"] });
		const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
		const before = ws.sent.length;
		document.dispatchEvent(new Event("visibilitychange"));
		expect(ws.sent.length).toBe(before);
		hidden.mockRestore();
	});

	it("retries immediately when returning to a tab whose connection is backing off", async () => {
		vi.spyOn(Math, "random").mockReturnValue(1);
		const { ws } = await connect({ projects: ["p1"], eventTypes: ["issue.*"] });
		ws.serverClose(1006);
		// Backoff ceiling is 1000ms; coming back to the tab should not wait for it.
		document.dispatchEvent(new Event("visibilitychange"));
		await flush();
		expect(MockWebSocket.instances).toHaveLength(2);
	});
});
