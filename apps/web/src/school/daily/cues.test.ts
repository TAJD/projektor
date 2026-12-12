import { describe, expect, it } from "vitest";
import { cueAction, WEAK_COOLDOWN_MS } from "./cues";

// Made-up names.
const members = [
	{ userId: "u1", name: "アオイ", callNames: ["アオイ", "あおい"], avatar: null },
	{ userId: "u2", name: "ハルト", callNames: ["ハルト"], avatar: null },
];

describe("voice cues", () => {
	it("switches on the set phrases", () => {
		expect(
			cueAction("ハルトです。昨日は API を作りました", true, members, "u1", 0, 60_000)
		).toEqual({
			to: "u2",
			before: "",
			rest: "昨日は API を作りました",
		});
		expect(
			cueAction("じゃあ次、あおいさんお願いします", true, members, "general", 0, 60_000)?.to
		).toBe("u1");
		expect(cueAction("アオイが話します", false, members, "general", 0, 60_000)?.to).toBe("u1");
		expect(cueAction("以上です。", true, members, "u1", 0, 60_000)?.to).toBe("next");
		expect(cueAction("次、ハルト。", true, members, "u1", 0, 60_000)?.to).toBe("u2");
	});

	it("does not switch on a name in the middle of a sentence or a question", () => {
		expect(cueAction("担当はハルトです", true, members, "u1", 0, 60_000)).toBeNull();
		expect(cueAction("ハルトですか", true, members, "u1", 0, 60_000)).toBeNull();
	});

	it("holds weak cues until the text is committed, and right after a switch", () => {
		expect(cueAction("以上です", false, members, "u1", 0, 60_000)).toBeNull();
		expect(
			cueAction("以上です。", true, members, "u1", 60_000 - WEAK_COOLDOWN_MS + 1, 60_000)
		).toBeNull();
	});

	it("reports a cue for the current speaker as no move, keeping the words", () => {
		expect(cueAction("ハルトです、今日はテスト", true, members, "u2", 0, 60_000)).toEqual({
			to: null,
			before: "",
			rest: "今日はテスト",
		});
	});
});
