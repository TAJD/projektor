import { describe, expect, test } from "vitest";
import { matchBlocks } from "./match";

const a = "The parser reads each block and keeps its exact text for later.";
const b = "Deploys run from a tagged release through the config repository.";
const c = "Agents claim a ticket before they edit any file in the project.";

describe("matchBlocks", () => {
	test("keeps ids when a block moves", () => {
		expect(matchBlocks([a, b, c], [c, a, b])).toEqual([2, 0, 1]);
	});

	test("gives a copy a new id and leaves the original alone", () => {
		expect(matchBlocks([a, b], [a, b, a])).toEqual([0, 1, null]);
	});

	test("pairs repeated blocks in order", () => {
		expect(matchBlocks(["---", a, "---", b], ["---", a, "---", c])).toEqual([0, 1, 2, null]);
	});

	test("gives one part of a split block the old id", () => {
		const left = "The parser reads each block and keeps its exact";
		expect(matchBlocks([a, b], [left, "text for later.", b])).toEqual([0, null, 1]);
	});

	test("gives a merged block one of its two ids", () => {
		expect(matchBlocks([a, b, c], [`${a}\n${b}`, c])).toEqual([0, 2]);
	});

	test("keeps the id of a reworded block between its neighbours", () => {
		expect(matchBlocks([a, b, c], [a, b.replace("tagged", "signed"), c])).toEqual([0, 1, 2]);
	});

	test("does not give unrelated text an old id", () => {
		expect(matchBlocks([a, b, c], [a, "Nothing here was on the page before.", c])).toEqual([
			0,
			null,
			2,
		]);
	});

	test("misses a block that moved and was reworded at once", () => {
		expect(matchBlocks([a, b, c], [b.replace("tagged", "signed"), a, c])).toEqual([null, 0, 2]);
	});
});
