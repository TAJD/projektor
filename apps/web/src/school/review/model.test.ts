import { describe, expect, it } from "vitest";
import { FLOW, SNAP } from "./fixture";
import { applyFilter, filterChoices, groupOf, reviewRows, reviewTotals } from "./model";

describe("the sprint review's numbers", () => {
	it("calls a PBI done only when it says so, never from its Tasks", () => {
		expect(groupOf({ status: "レビュー中", reason: null })).toBe("doing");
		expect(groupOf({ status: "作業中", reason: "completed" })).toBe("done");
		expect(groupOf({ status: "完了", reason: null })).toBe("done");
		expect(groupOf({ status: "作業中", reason: "not_planned" })).toBe("dropped");
		expect(groupOf({ status: "見送り", reason: "completed" })).toBe("dropped");
	});

	it("sums SP for the sprint only, leaves dropped PBIs out of the plan, and counts PBIs without SP", () => {
		const rows = reviewRows(SNAP, FLOW.sprint.number);
		expect(rows.map((r) => r.item.ref)).not.toContain("P-17");
		expect(reviewTotals(rows)).toEqual({
			planned: 15,
			done: 8,
			unpointed: 1,
			count: { done: 2, doing: 3, dropped: 1 },
		});
		// Dropped Tasks are not work: 1 of 2.
		expect(rows.find((r) => r.item.ref === "P-13")).toMatchObject({ tasks: 2, tasksDone: 1 });
	});

	it("filters by genre and by the PBI's own people", () => {
		const rows = reviewRows(SNAP, 5);
		expect(filterChoices(rows).genres).toEqual(["アプリ", "発信", "ハッカソン"]);
		expect(
			applyFilter(rows, { genre: "アプリ", person: "test-haru" }).map((r) => r.item.ref)
		).toEqual(["P-11", "P-15"]);
		expect(reviewTotals(applyFilter(rows, { genre: null, person: "test-haru" })).done).toBe(5);
	});
});
