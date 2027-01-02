import { describe, expect, it } from "vitest";
import { renderMdWithWikilinks } from "./markdown";
import { findTaskLine, setTask } from "./tasks";

const linesOf = (content: string, title?: string) => {
	const boxes = (content.match(/\[[ xX]\]/g) ?? []).length;
	return Array.from({ length: boxes }, (_, i) => findTaskLine(content, title, i)).filter(
		(line) => line !== null
	);
};

describe("findTaskLine", () => {
	it("counts front matter and a leading title", () => {
		const content = "---\ntype: note\n---\n# Doc\n\n- [ ] a\n- [x] a";
		expect(linesOf(content, "Doc")).toEqual([6, 7]);
	});

	it.each([
		["nested", "- [ ] a\n  - [ ] b\n- [ ] c", [1, 2, 3]],
		["numbered", "1. [ ] a\n2) [X] b", [1, 2]],
		["quoted", "> - [ ] a\n> > * [x] b", [1, 2]],
		["CRLF", "- [ ] a\r\n\r\n- [ ] b\r\n", [1, 3]],
		["after code", "```\n- [ ] no\n```\n\n    - [ ] no\n\n- [ ] a", [7]],
		["after an inline mention", "Type `- [ ] x`.\n\n- [ ] [[Page]]", [3]],
	])("finds %s items", (_name, content, lines) => {
		expect(linesOf(content)).toEqual(lines);
	});

	it("is null for a box with no line of its own", () => {
		expect(findTaskLine("text", undefined, 0)).toBeNull();
	});
});

it("setTask changes one line's box only", () => {
	expect(setTask("- [ ] a\r\n- [X] b\r\n", 2, false)).toBe("- [ ] a\r\n- [ ] b\r\n");
	expect(setTask("- [X] a", 1, true)).toBe("- [X] a");
});

it("renders a disabled box the wiki can pick out", () => {
	const holder = document.createElement("div");
	holder.innerHTML = renderMdWithWikilinks("- [x] a\n\n<input type=checkbox>", []);
	const boxes = holder.querySelectorAll<HTMLInputElement>("input.task-box");
	expect(boxes).toHaveLength(1);
	expect(boxes[0].checked).toBe(true);
	expect(boxes[0].disabled).toBe(true);
});
