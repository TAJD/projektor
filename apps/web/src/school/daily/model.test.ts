import { describe, expect, it } from "vitest";
import { clock, dayLabel, keyStep, phaseKeys, stepPhase, suggestion } from "./model";

const members = ["a", "b", "c"].map((userId) => ({
	userId,
	name: userId,
	callNames: [],
	avatar: null,
}));

describe("daily turns", () => {
	it("goes general → members → teacher and skips absent members both ways", () => {
		const keys = phaseKeys(members);
		expect(keys).toEqual(["general", "a", "b", "c", "teacher"]);
		const absent = new Set(["b"]);
		expect(stepPhase(keys, "a", 1, absent)).toBe("c");
		expect(stepPhase(keys, "c", -1, absent)).toBe("a");
		expect(stepPhase(keys, "teacher", 1, absent)).toBe("teacher");
		expect(stepPhase(keys, "general", -1, absent)).toBe("general");
	});

	it("maps the keys: ↑←K PageUp back, ↓→J PageDown on; only paging keys inside a text field", () => {
		for (const k of ["ArrowUp", "ArrowLeft", "k", "K", "PageUp"])
			expect(keyStep(k, false)).toBe(-1);
		for (const k of ["ArrowDown", "ArrowRight", "j", "J", "PageDown"])
			expect(keyStep(k, false)).toBe(1);
		expect(keyStep("ArrowDown", true)).toBeNull();
		expect(keyStep("j", true)).toBeNull();
		expect(keyStep("PageDown", true)).toBe(1);
		expect(keyStep("Enter", false)).toBeNull();
	});
});

describe("suggestion", () => {
	it("fills yesterday from the work trace and today from tasks in progress", () => {
		const s = suggestion(
			[{ issueId: "1", ref: "X-1", title: "一覧", change: "status:done", at: 0 }],
			[
				{
					id: "2",
					ref: "X-2",
					title: "詳細",
					status: "in_progress",
					statusCategory: "",
					parentTitle: null,
				},
				{
					id: "3",
					ref: "X-3",
					title: "並び替え",
					status: "todo",
					statusCategory: "",
					parentTitle: null,
				},
			],
			{ today: "前の予定" }
		);
		expect(s).toEqual({ yesterday: "X-1 一覧（完了）", today: "X-2 詳細", blockers: "" });
	});

	it("falls back to what was planned last time, and to tasks not started", () => {
		const s = suggestion(
			[],
			[
				{
					id: "3",
					ref: "X-3",
					title: "並び替え",
					status: "todo",
					statusCategory: "",
					parentTitle: null,
				},
			],
			{
				today: "一覧を作る\nテストを書く",
			}
		);
		expect(s.yesterday).toBe("一覧を作る\nテストを書く");
		expect(s.today).toBe("X-3 並び替え");
	});
});

describe("formatting", () => {
	it("formats the clock and the date", () => {
		expect(clock(125_000)).toBe("2:05");
		expect(clock(-5)).toBe("0:00");
		expect(dayLabel("2026-12-11")).toBe("12/11（金）");
	});
});
