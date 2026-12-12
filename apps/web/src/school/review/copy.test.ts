import { describe, expect, it, vi } from "vitest";
import { copyReview, type ReviewCopy, reviewHtml, reviewMarkdown } from "./copy";
import { FLOW, SNAP } from "./fixture";
import { demoGoals } from "./goals";
import { pbiKey, remainingTasks, reviewRows } from "./model";

const rows = reviewRows(SNAP, 5);
const input: ReviewCopy = {
	title: "Sprint 5",
	period: "12/1〜12/12",
	goal: "架空の目標",
	done: 8,
	planned: 15,
	average: FLOW.velocity.average,
	rows,
	nameOf: (l) => (l === "test-haru" ? "ハルト" : l),
	goals: new Map(rows.map((r) => [pbiKey(r.item), demoGoals(r.item.body)])),
	left: remainingTasks(SNAP, rows),
	notes: { good: "作り物の良かったこと", "reason:T-22": "作り物の理由" },
};

describe("the copy for the slides", () => {
	it("has the numbers, the PBIs by state, the demo goals, the Tasks left with reasons and the reflection", () => {
		const md = reviewMarkdown(input);
		expect(md).toContain("- 完了 SP: 8 / 計画 15");
		expect(md).toContain("| P-11 | 一覧で絞り込める | test-aoi、ハルト | 5 SP | 完了 |");
		expect(md).toContain("| P-13 | 通知を受け取れる | test-sora | 5 SP | レビュー中 |");
		expect(md).toContain("##### 受け入れ条件\n\n- ✓ ジャンルで絞れる\n- □ 日付で絞れる");
		expect(md).toContain("- 通知の文を決める — 作り物の理由");
		expect(md).toContain("#### 良かったこと\n\n作り物の良かったこと");
		expect(md).toContain("#### 次に変えること\n\n（なし）");
		expect(md).not.toContain("地図を出す</");
	});
	it("escapes the HTML", () => {
		const html = reviewHtml({ ...input, goal: "<b>x</b>" });
		expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
		expect(html).toContain("<td>一覧で絞り込める</td>");
	});
	it("falls back to plain text when the browser has no rich clipboard", async () => {
		const writeText = vi.fn(async (_text: string) => {});
		vi.stubGlobal("ClipboardItem", undefined);
		expect(await copyReview(input, { clipboard: { writeText } } as unknown as Navigator)).toBe(
			true
		);
		expect(writeText.mock.calls[0][0]).toContain("## Sprint 5 レビュー（12/1〜12/12）");
		vi.unstubAllGlobals();
	});
});
