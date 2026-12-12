// The school project's 今・予定・ひと: the board's rules for the sprint's state (順調・注意・遅れ
// and the one sentence), the schedule up to the presentation day, and each person's share.
// Fictional people and work only.
import { cleanup, fireEvent, render } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { elapsed, health, outlook, type Snapshot } from "./model";
import { people } from "./PeopleView";
import { SchoolOverviewView } from "./SchoolOverview";
import type { SchoolFlow } from "./SchoolSprintPanel";

const item = (o: Partial<Snapshot["pbis"][number]> & { id: number }) => ({
	ref: null,
	kind: "pbi" as const,
	sprint: 7,
	title: `架空 ${o.id}`,
	status: "着手可能",
	state: "open" as const,
	reason: null,
	assignees: [],
	...o,
});
const task = (
	id: number,
	pbi: number,
	estimate: number,
	assignees: string[],
	status = "作業中"
) => ({
	...item({ id, kind: "task", status, assignees }),
	kind: "task" as const,
	pbi,
	estimate,
	state: status === "完了" ? ("closed" as const) : ("open" as const),
	reason: status === "完了" ? ("completed" as const) : null,
});

const SNAP: Snapshot = {
	sprints: [
		{ number: 6, title: "Sprint 6", start: "2026-12-07", review: "2026-12-14" },
		{ number: 7, title: "Sprint 7", start: "2026-12-14", review: "2026-12-21" },
	],
	pbis: [
		item({ id: 1, title: "架空の主題：長い説明", genre: "アプリ", assignees: ["Alpha"] }),
		item({ id: 2, title: "発信の主題", genre: "発信", assignees: ["beta"] }),
		item({ id: 3, title: "見送った物", genre: "アプリ", status: "見送り" }),
	],
	tasks: [
		task(11, 1, 4, ["alpha", "beta"], "完了"),
		task(12, 1, 6, ["alpha"], "レビュー中"),
		task(13, 2, 2, []),
	],
	plan: [
		{
			ref: "p1",
			kind: "band",
			lane: "ハッカソン",
			title: "架空の期間",
			start: "2027-01-16",
			end: "2027-01-22",
		},
		{
			ref: "p2",
			kind: "milestone",
			lane: "スプリント",
			title: "架空の発表",
			start: "2027-02-08",
			end: null,
		},
	],
};
const day = (date: string, n: number) => ({
	date,
	day: n,
	total: null,
	done: null,
	remaining: null,
	deferred: null,
	openUnestimated: null,
});
const FLOW: SchoolFlow = {
	sprint: { number: 7, title: "Sprint 7", start: "2026-12-14", review: "2026-12-21" },
	days: ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21"].map(
		day
	),
	now: { remaining: 8, deferred: 0, openUnestimated: 0 },
	velocity: { sprints: [], average: null },
	pbis: [
		{
			id: 1,
			ref: null,
			title: "x",
			points: 1,
			weights: [],
			start: null,
			genre: "アプリ",
			people: ["alpha", "beta"],
		},
		{
			id: 2,
			ref: null,
			title: "y",
			points: 1,
			weights: [],
			start: null,
			genre: "発信",
			people: ["beta"],
		},
	],
	names: { alpha: "あるふぁ" },
};

afterEach(() => {
	cleanup();
	history.replaceState(null, "", "/");
});

describe("今 (the board's rule)", () => {
	it("calls the sprint on track, needing care or behind by how far the rest is above the ideal", () => {
		const half = { done: 3, total: 6 };
		expect(health(10, 6, half)).toBe("ok");
		expect(health(10, 7, half)).toBe("risk");
		expect(health(10, 8, half)).toBe("off");
		expect(health(0, 0, half)).toBeNull();
	});
	it("says whether the pace so far finishes the rest", () => {
		expect(outlook(12, 6, { done: 3, total: 6 })).toBe(
			"このままなら終わります。残り 6h、あと 3 日。"
		);
		expect(outlook(12, 9, { done: 3, total: 6 })).toBe("このままだと 6h 分が残ります。あと 3 日。");
	});
	it("counts the sprint's own school days (after day 0) that are over", () => {
		expect(elapsed(FLOW.days, "2026-12-17")).toEqual({ done: 2, total: 5 });
	});
	it("shows the state in a colour and one sentence, and what is waiting for an answer", () => {
		const { container } = render(
			<SchoolOverviewView data={{ snap: SNAP, flow: FLOW }} today="2026-12-17" />
		);
		expect(container.querySelector("[data-health]")).not.toBeNull();
		expect(container.querySelector("[data-say]")?.textContent).toMatch(/あと 3 日。$/);
		expect(container.querySelector("[data-attention]")?.textContent).toContain(
			"架空の主題：返事待ち"
		);
		expect(container.querySelector("[data-attention]")?.textContent).toContain("あるふぁ");
		expect(container.querySelector("input, textarea, select")).toBeNull();
	});
});

describe("予定", () => {
	it("puts the sprints, the plan and the presentation day on one axis", () => {
		history.replaceState(null, "", "/?school=plan");
		const { container } = render(
			<SchoolOverviewView data={{ snap: SNAP, flow: FLOW }} today="2026-12-17" />
		);
		const sprint = container.querySelector('[data-lane="スプリント"]');
		expect(sprint?.textContent).toContain("S7");
		expect(sprint?.textContent).not.toContain("S6");
		expect(sprint?.textContent).toContain("架空の発表 2/8");
		expect(container.querySelector('[data-lane="ハッカソン"]')?.textContent).toContain(
			"架空の期間"
		);
		expect(container.querySelector('[data-lane="アプリ"]')?.textContent).toContain("1 件");
	});
	it("keeps only the chosen genre's lane besides the sprints", () => {
		history.replaceState(null, "", "/?school=plan&genre=発信");
		const { container } = render(
			<SchoolOverviewView data={{ snap: SNAP, flow: FLOW }} today="2026-12-17" />
		);
		expect(
			[...container.querySelectorAll("[data-lane]")].map((e) => e.getAttribute("data-lane"))
		).toEqual(["スプリント", "発信"]);
	});
});

describe("ひと", () => {
	it("splits a Task's hours among its people, falling back to the PBI's", () => {
		const list = people(SNAP, 7, { genre: null, who: null });
		const by = Object.fromEntries(list.map((r) => [r.login, r]));
		expect(by.alpha.total).toBe(8);
		expect(by.alpha.left).toBe(6);
		expect(by.beta.total).toBe(4);
		expect(by.beta.left).toBe(2);
	});
	it("shows the daily's call name, the PBI subject and its Tasks, and filters to one person", () => {
		const { container, getByRole } = render(
			<SchoolOverviewView data={{ snap: SNAP, flow: FLOW }} today="2026-12-17" />
		);
		fireEvent.click(getByRole("tab", { name: "ひと" }));
		const alpha = container.querySelector('[data-person="alpha"]');
		expect(alpha?.textContent).toContain("あるふぁ");
		expect(alpha?.textContent).toContain("架空の主題");
		expect(alpha?.textContent).not.toContain("長い説明");
		expect(alpha?.textContent).toContain("Task 1/2");
		expect(people(SNAP, 7, { genre: null, who: "beta" }).map((r) => r.login)).toEqual(["beta"]);
	});
});
