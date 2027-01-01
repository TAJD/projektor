import { describe, expect, test } from "vitest";
import { mergeBlocks } from "../services/wiki-merge";

const BASE = "# Title\n\nFirst part here.\n\nSecond part here.\n\nThird part here.\n";
const edit = (...pairs: [string, string][]) =>
	pairs.reduce((text, [from, to]) => {
		expect(text).toContain(from);
		return text.replace(from, to);
	}, BASE);
const merged = (mine: string, theirs: string, base = BASE) => {
	const result = mergeBlocks(base, mine, theirs);
	return result && "content" in result ? result.content : result;
};

describe("edits to different blocks", () => {
	test("keeps both, including when they are next to each other", () => {
		expect(
			merged(edit(["First part", "My first part"]), edit(["Second part", "Their second"]))
		).toBe(edit(["First part", "My first part"], ["Second part", "Their second"]));
	});

	test("keeps a block rewritten from scratch in its place", () => {
		expect(
			merged(edit(["First part here.", "Nothing alike"]), edit(["Second part here.", "New words"]))
		).toBe(edit(["First part here.", "Nothing alike"], ["Second part here.", "New words"]));
	});

	test("deletes what one deleted and edits what the other edited", () => {
		expect(merged(edit(["First part here.\n\n", ""]), edit(["Third part", "Their third"]))).toBe(
			edit(["First part here.\n\n", ""], ["Third part", "Their third"])
		);
	});

	test("adds at the end of a page with no line ending", () => {
		expect(merged("One.\n\nMine.", "One.\n\nTheirs.", "One.")).toBe("One.\n\nTheirs.\n\nMine.");
	});

	test.each([
		["mine", true],
		["theirs", false],
	])("follows a block that %s moved", (_who, mineMoves) => {
		const moved = "# Title\n\nThird part here.\n\nFirst part here.\n\nSecond part here.\n";
		const other = edit(
			["Third part", "An edited third part"],
			["Second part here.", "Second part here.\n\nAdded."]
		);
		expect(mineMoves ? merged(moved, other) : merged(other, moved)).toBe(
			"# Title\n\nAn edited third part here.\n\nFirst part here.\n\nSecond part here.\n\nAdded.\n"
		);
	});

	test("leaves odd spacing and unusual Markdown alone", () => {
		const base =
			"---\nstatus: draft\n---\n\n\n* a\n* b\n\n\n\nLine  \nbreak\n***\n| a|b |\n|-|-|\n|1|2|\n\nEnd\n\n\n";
		const mine = base.replace("End", "My end");
		const theirs = base.replace("status: draft", "status: current");
		expect(merged(mine, theirs, base)).toBe(mine.replace("status: draft", "status: current"));
	});
});

describe("adding at the same place", () => {
	const addAfterFirst = (text: string) => edit(["First part here.", `First part here.\n\n${text}`]);

	test("keeps both, with what is already published first", () => {
		expect(merged(addAfterFirst("Mine 1\n\nMine 2"), addAfterFirst("Theirs 1\n\nTheirs 2"))).toBe(
			addAfterFirst("Theirs 1\n\nTheirs 2\n\nMine 1\n\nMine 2")
		);
	});

	test("adds the same text once, so a save sent twice changes nothing", () => {
		const sent = addAfterFirst("Mine");
		expect(merged(sent, sent)).toBe(sent);
	});
});

describe("clashes", () => {
	const clashes = (mine: string, theirs: string) => mergeBlocks(BASE, mine, theirs);

	test("names the block both edited, as it is now", () => {
		expect(
			clashes(edit(["First part", "My first part"]), edit(["First part", "Their first part"]))
		).toEqual({ clashes: [{ type: "paragraph", text: "Their first part here." }] });
	});

	test("one splitting a block that the other shortened", () => {
		const base = "- one\n- two\n- three";
		expect(mergeBlocks(base, "- one", "- one\n\nBetween.\n\n- three")).toMatchObject({
			clashes: [{ type: "list" }],
		});
	});

	test("names a block both rewrote from scratch", () => {
		expect(
			clashes(edit(["First part here.", "Apples"]), edit(["First part here.", "Pears"]))
		).toEqual({
			clashes: [{ type: "paragraph", text: "First part here." }],
		});
	});

	test.each([
		["mine", true],
		["theirs", false],
	])("a block that %s deleted and the other edited", (_who, mineDeletes) => {
		const gone = edit(["First part here.\n\n", ""]);
		const edited = edit(["First part", "An edited first part"]);
		expect(mineDeletes ? clashes(gone, edited) : clashes(edited, gone)).toMatchObject({
			clashes: [{ type: "paragraph" }],
		});
	});

	test("two different orders", () => {
		expect(
			clashes(
				"# Title\n\nSecond part here.\n\nFirst part here.\n\nThird part here.\n",
				"# Title\n\nFirst part here.\n\nThird part here.\n\nSecond part here.\n"
			)
		).toMatchObject({ clashes: [{ type: "paragraph" }] });
	});

	test("the same change by both is not one", () => {
		const both = edit(["First part", "The same part"], ["Third part here.\n", ""]);
		expect(merged(both, both)).toBe(both);
	});
});

describe("pages that can't be merged", () => {
	test("Windows line endings, or too many blocks", () => {
		const crlf = BASE.replaceAll("\n", "\r\n");
		expect(mergeBlocks(crlf, `${crlf}mine`, `theirs\r\n\r\n${crlf}`)).toBeNull();
		const huge = "a\n\n".repeat(10_001);
		expect(mergeBlocks(huge, `${huge}mine`, `theirs\n\n${huge}`)).toBeNull();
	});

	test("blocks that would run into each other", () => {
		// The fence I left open would swallow the block they added after it.
		expect(merged("One.\n\n```\nopen", "One.\n\nTheirs.", "One.")).toBe(
			"One.\n\nTheirs.\n\n```\nopen"
		);
		expect(mergeBlocks("One.\n\nTwo.", "```\nopen", "One.\n\nTwo.\n\nTheirs.")).toBeNull();
	});
});

test("random edits never change a block neither side touched, and never lose one", () => {
	let seed = 7;
	const random = (n: number) => {
		seed = (seed * 48271) % 2147483647;
		return seed % n;
	};
	const kinds = [
		(n: string) => `Paragraph ${n} about ${n}.`,
		(n: string) => `## Heading ${n}`,
		(n: string) => `- item ${n}\n- more ${n}`,
		(n: string) => `\`\`\`js\nconst x = "${n}";\n\`\`\``,
		(n: string) => `> Quote ${n}`,
	];
	const make = (n: string) => kinds[random(kinds.length)](n);
	let mergedCount = 0;
	for (let run = 0; run < 400; run++) {
		const base = Array.from({ length: 2 + random(8) }, (_, i) => make(`b${run}x${i}`));
		const change = (who: string) => {
			const touched = new Set<string>();
			const added: string[] = [];
			const blocks = base.flatMap((b, i) => {
				const roll = random(8);
				if (roll > 2) return [b];
				if (roll === 2) {
					added.push(make(`${who}${run}y${i}`));
					return [b, added.at(-1) as string];
				}
				touched.add(b);
				if (roll === 0) return [];
				added.push(make(`${who}${run}z${i}`));
				return [added.at(-1) as string];
			});
			return { text: blocks.join("\n\n"), touched, added };
		};
		const mine = change("m");
		const theirs = change("t");
		const result = mergeBlocks(base.join("\n\n"), mine.text, theirs.text);
		if (!result || "clashes" in result) continue;
		mergedCount++;
		const parts = result.content.split("\n\n");
		const expected = [
			...base.filter((b) => !mine.touched.has(b) && !theirs.touched.has(b)),
			...mine.added,
			...theirs.added,
		];
		expect(parts.filter(Boolean).sort()).toEqual(expected.sort());
	}
	expect(mergedCount).toBeGreaterThan(100);
});
