import { compareRanks, parseRank, rankBetween, ranksBetween } from "@projektor/types";
import { describe, expect, it } from "vitest";

// PROJ-1188: jittered keys (a retried write's) must stay strictly inside their gap and be
// valid fractional-indexing keys, including where the plain midpoint is a prefix of the
// upper bound, so appending digits to it could overshoot.

const GAPS: Array<[string | null, string | null]> = [
	[null, null],
	[null, "0|a0"],
	["0|a0", null],
	["0|a0", "0|a1"],
	["0|a0z", "0|a1V"],
	["0|a1", "0|a10V"],
	["0|a5", "1|a0"],
	["0|a0", "2|a0"],
];

function expectInside(lo: string | null, key: string, hi: string | null) {
	if (lo !== null) expect(compareRanks(lo, key), `${lo} < ${key}`).toBe(-1);
	if (hi !== null) expect(compareRanks(key, hi), `${key} < ${hi}`).toBe(-1);
	// The library rejects an invalid key, so placing keys either side of it proves it valid.
	expect(() => rankBetween(lo, key)).not.toThrow();
	expect(() => rankBetween(key, hi)).not.toThrow();
}

describe("jittered rank keys", () => {
	it("includes a gap whose plain midpoint is a prefix of its upper bound", () => {
		expect(rankBetween("0|a0z", "0|a1V")).toBe("0|a1");
	});

	for (const [lo, hi] of GAPS) {
		it(`draws distinct valid keys strictly inside (${lo}, ${hi})`, () => {
			const keys = Array.from({ length: 200 }, () => rankBetween(lo, hi, true));
			for (const key of keys) expectInside(lo, key, hi);
			expect(new Set(keys).size).toBeGreaterThan(190);
		});
	}

	it("keeps n jittered keys ascending, in one bucket, inside the gap", () => {
		for (const [lo, hi] of GAPS) {
			const keys = ranksBetween(lo, hi, 5, true);
			expect([...keys].sort(compareRanks)).toEqual(keys);
			expect(new Set(keys.map((k) => parseRank(k).bucket)).size).toBe(1);
			expectInside(lo, keys[0], keys[1]);
			expectInside(keys[3], keys[4], hi);
		}
	});

	it("leaves unjittered keys as the library's plain midpoints", () => {
		expect(rankBetween(null, null)).toBe("0|a0");
		expect(rankBetween("0|a0", "0|a2")).toBe("0|a1");
	});
});
