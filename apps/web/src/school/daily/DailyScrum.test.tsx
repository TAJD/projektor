// The daily screen with a stubbed /api/school/daily (made-up people only).
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DailyScrum, { CAPTION_EVENT } from "./DailyScrum";
import type { DailyView } from "./model";

const member = (userId: string, name: string) => ({
	userId,
	name,
	callNames: [name],
	avatar: null,
});
const VIEW: DailyView = {
	date: "2026-12-11",
	today: "2026-12-11",
	schoolDay: true,
	event: null,
	previousDate: "2026-12-10",
	project: { id: "p", key: "X", name: "演習" },
	sprint: { id: "s", name: "Sprint 3", goal: null, day: 4, total: 9 },
	members: [member("a", "アオイ"), member("b", "ハルト"), member("c", "ミナ")],
	entries: {
		a: {
			yesterday: "一覧を作った",
			today: "並び替え",
			blockers: "",
			absent: false,
			rev: 1,
			updatedAt: 0,
		},
		b: { yesterday: "", today: "", blockers: "", absent: true, rev: 1, updatedAt: 0 },
	},
	previous: {},
	notes: { general: { body: "", rev: 0 }, teacher: { body: "", rev: 0 } },
	tasks: {},
	trace: {},
	canWrite: true,
};

beforeEach(() => {
	vi.stubGlobal(
		"fetch",
		vi.fn(
			async () =>
				new Response(JSON.stringify(VIEW), { headers: { "Content-Type": "application/json" } })
		)
	);
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

const speaker = () => document.querySelector(".sd-speaker h2, .sd-phase-note h2")?.textContent;

describe("DailyScrum", () => {
	it("shows the sprint and its school day, then starts on one button", async () => {
		render(<DailyScrum workspaceSlug="ws" />);
		await screen.findByText("Sprint 3");
		expect(document.querySelector(".sd-sprint-day")?.textContent).toContain("4日目");
		fireEvent.click(screen.getByRole("button", { name: /始める/ }));
		expect(speaker()).toBe("全体の連絡");
		expect(screen.getByRole("timer")).toBeTruthy();
	});

	it("moves with the keys, skips the absent member, and shows all three fields", async () => {
		render(<DailyScrum workspaceSlug="ws" />);
		fireEvent.click(await screen.findByRole("button", { name: /始める/ }));
		fireEvent.keyDown(window, { key: "ArrowDown" });
		expect(speaker()).toBe("アオイ");
		expect(screen.getByDisplayValue("一覧を作った")).toBeTruthy();
		expect(screen.getAllByRole("textbox")).toHaveLength(3);
		fireEvent.keyDown(window, { key: "j" });
		expect(speaker()).toBe("ミナ");
		fireEvent.keyDown(window, { key: "PageUp" });
		expect(speaker()).toBe("アオイ");
		fireEvent.keyDown(window, { key: "K" });
		expect(speaker()).toBe("全体の連絡");
	});

	it("shows captions sent by the voice module and the summary at the end", async () => {
		render(<DailyScrum workspaceSlug="ws" />);
		fireEvent.click(await screen.findByRole("button", { name: /始める/ }));
		window.dispatchEvent(new CustomEvent(CAPTION_EVENT, { detail: "作り物の字幕" }));
		await waitFor(() => expect(screen.getByText("作り物の字幕")).toBeTruthy());
		for (let i = 0; i < 4; i++) fireEvent.keyDown(window, { key: "PageDown" });
		expect(screen.getByRole("table")).toBeTruthy();
		expect(screen.getByText("欠席")).toBeTruthy();
	});
});

describe("DailyScrum with voice", () => {
	it("routes what is heard into the speaker's fields", async () => {
		const handlers: { onCommitted?: (t: string) => void } = {};
		vi.doMock("./voice", () => ({
			startVoice: (o: { onCommitted: (t: string) => void; onState: (s: string) => void }) => {
				handlers.onCommitted = o.onCommitted;
				o.onState("listening");
				return { stop: () => {} };
			},
		}));
		vi.resetModules();
		const { default: Screen } = await import("./DailyScrum");
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({ ...VIEW, entries: {}, features: { voice: true, ai: false } }),
						{
							headers: { "Content-Type": "application/json" },
						}
					)
			)
		);
		render(<Screen workspaceSlug="ws" />);
		fireEvent.click(await screen.findByRole("button", { name: /始める/ }));
		expect(screen.getByRole("status", { name: "聞き取り中" })).toBeTruthy();
		fireEvent.keyDown(window, { key: "ArrowDown" });
		handlers.onCommitted?.("昨日やったことは一覧を作りました。今日やることは並び替えです");
		await waitFor(() => expect(screen.getByDisplayValue("一覧を作りました。")).toBeTruthy());
		expect(screen.getByDisplayValue("並び替えです")).toBeTruthy();
		vi.doUnmock("./voice");
	});
});

describe("DailyScrum switched by voice", () => {
	it("moves to the named speaker and on after 以上です, without a key press", async () => {
		const h: { onPartial?: (t: string) => void; onCommitted?: (t: string) => void } = {};
		vi.doMock("./voice", () => ({
			startVoice: (o: {
				onPartial: (t: string) => void;
				onCommitted: (t: string) => void;
				onState: (s: string) => void;
			}) => {
				h.onPartial = o.onPartial;
				h.onCommitted = o.onCommitted;
				o.onState("listening");
				return { stop: () => {} };
			},
		}));
		vi.resetModules();
		const { default: Screen } = await import("./DailyScrum");
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({ ...VIEW, entries: {}, features: { voice: true, ai: false } }),
						{
							headers: { "Content-Type": "application/json" },
						}
					)
			)
		);
		render(<Screen workspaceSlug="ws" />);
		fireEvent.click(await screen.findByRole("button", { name: /始める/ }));
		h.onPartial?.("ミナです");
		await waitFor(() => expect(speaker()).toBe("ミナ"));
		h.onCommitted?.("ミナです。今日やることは詳細画面です");
		await waitFor(() => expect(screen.getByDisplayValue("詳細画面です")).toBeTruthy());
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(Date.now() + 10_000);
		h.onCommitted?.("以上です。");
		vi.useRealTimers();
		await waitFor(() => expect(speaker()).toBe("先生の講評"));
		vi.doUnmock("./voice");
	});
});

describe("DailyScrum with the AI", () => {
	it("fills the speaker's fields from the AI's tidy of the turn, not the raw words", async () => {
		const handlers: { onCommitted?: (t: string) => void } = {};
		vi.doMock("./voice", () => ({
			startVoice: (o: { onCommitted: (t: string) => void; onState: (s: string) => void }) => {
				handlers.onCommitted = o.onCommitted;
				o.onState("listening");
				return { stop: () => {} };
			},
		}));
		vi.resetModules();
		const { default: Screen } = await import("./DailyScrum");
		const bodies: Record<string, unknown>[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string, init?: RequestInit) => {
				const json = (v: unknown) =>
					new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json" } });
				if (String(url).endsWith("/ai")) {
					const b = JSON.parse(String(init?.body)) as Record<string, unknown>;
					bodies.push(b);
					if (b.mode === "tidy")
						return json({
							mode: "tidy",
							result: { yesterday: "一覧を作った", today: "並び替えを仕上げる", blockers: "" },
						});
					return json({ mode: b.mode, result: { yesterday: "", today: "", blockers: "" } });
				}
				if (init?.method === "PUT")
					return json({
						yesterday: "",
						today: "",
						blockers: "",
						absent: false,
						rev: 1,
						updatedAt: 0,
					});
				return json({ ...VIEW, entries: {}, features: { voice: true, ai: true } });
			})
		);
		render(<Screen workspaceSlug="ws" />);
		fireEvent.click(await screen.findByRole("button", { name: /始める/ }));
		fireEvent.keyDown(window, { key: "ArrowDown" });
		handlers.onCommitted?.("えーと昨日は一覧を作りました。今日は並び替えを仕上げます");
		await waitFor(() => expect(screen.getByDisplayValue("一覧を作った")).toBeTruthy(), {
			timeout: 5000,
		});
		expect(screen.getByDisplayValue("並び替えを仕上げる")).toBeTruthy();
		expect(screen.queryByDisplayValue(/えーと/)).toBeNull();
		const t = bodies.find((b) => b.mode === "tidy");
		expect(t?.transcript).toBe("えーと昨日は一覧を作りました。今日は並び替えを仕上げます");
		expect(bodies.some((b) => b.mode === "warm")).toBe(true);
		vi.doUnmock("./voice");
	}, 10_000);
});
