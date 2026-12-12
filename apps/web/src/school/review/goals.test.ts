import { describe, expect, it } from "vitest";
import { SNAP } from "./fixture";
import { demoGoals, markdownChecks, plainChecks } from "./goals";

describe("demo goals from a PBI's body", () => {
	it("shows both the experience and the acceptance criteria, and skips code fences", () => {
		expect(demoGoals(SNAP.pbis[0].body)).toEqual([
			{ heading: "ユーザーに提供する体験", text: "条件で一覧を絞れる" },
			{ heading: "受け入れ条件", text: "- [x] ジャンルで絞れる\n- [ ] 日付で絞れる" },
		]);
	});
	it("takes one section without a heading, skips comments, and is empty without a goal", () => {
		expect(demoGoals(SNAP.pbis[2].body)).toEqual([
			{ heading: "", text: "予約の前の日に通知が届く" },
		]);
		expect(demoGoals("ただの本文")).toEqual([]);
		expect(demoGoals(undefined)).toEqual([]);
	});
	it("marks checks the same way on the screen and in Markdown", () => {
		expect(plainChecks("- [x] a\n- [ ] b")).toBe("✓ a\n□ b");
		expect(markdownChecks("- [x] a\n- [ ] b")).toBe("- ✓ a\n- □ b");
	});
});
