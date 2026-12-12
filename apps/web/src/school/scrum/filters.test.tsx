// Shared rules of the school screens: the importer's placeholder goal is not shown, a PBI is
// named by its subject, and the genre / person filter lives in the URL.
import { afterEach, describe, expect, it } from "vitest";
import { passes, subject, visibleGoal } from "./filters";

afterEach(() => history.replaceState(null, "", "/"));

describe("visibleGoal", () => {
	it("hides the importer's placeholder and keeps a real goal", () => {
		expect(
			visibleGoal(
				"開始: 2026-12-09（JST）。 レビュー・デモ: 2026-12-17（JST）。 スプリント目標・デモする成果・対象Issueは未確定。"
			)
		).toBeNull();
		expect(visibleGoal("開始: 2026-12-09（JST）。 架空のゴールを見せる。")).toBe(
			"架空のゴールを見せる。"
		);
		expect(visibleGoal(null)).toBeNull();
	});
});

describe("subject and filter", () => {
	it("keeps the part before the first full-width colon", () => {
		expect(subject("架空の主題：長い副題")).toBe("架空の主題");
		expect(subject("副題なし")).toBe("副題なし");
	});
	it("passes by genre and by anyone on the PBI", () => {
		const p = { genre: "アプリ", people: ["alpha"] };
		expect(passes({ genre: null, who: null }, p)).toBe(true);
		expect(passes({ genre: "発信", who: null }, p)).toBe(false);
		expect(passes({ genre: "アプリ", who: "beta" }, p)).toBe(false);
		expect(passes({ genre: "アプリ", who: "alpha" }, p)).toBe(true);
	});
});
