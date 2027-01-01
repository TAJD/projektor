import type { Editor } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { renderMd } from "../utils/markdown";
import { openDocument } from "./document";

/** Deliberately uneven, so that a rewritten row shows. */
const TABLE = [
	"| Crop  |   Row | Note |",
	"|:------|------:|:----:|",
	"|  leek |     1 | [map](/x) |",
	"| `a\\|b` | 2   |   x \\| y |",
	"| [[Home\\|home]] | 3 | one<br>two |",
].join("\n");
const LINES = TABLE.split("\n");
const PAGE = `Before.\n\n${TABLE}\n\nAfter.`;

function open(markdown: string) {
	const doc = openDocument(markdown);
	const { editor } = doc;
	const kinds = () => editor.state.doc.content.content.map((n) => n.type.name);
	return { ...doc, kinds };
}

/** Puts the caret at the end of a cell of the first table. */
function caret(editor: Editor, row: number, column: number) {
	let table = 0;
	let at = 0;
	editor.state.doc.forEach((node, offset) => {
		if (!at && node.type.name === "table") {
			table = offset;
			let pos = table + 1;
			for (let r = 0; r < row; r++) pos += node.child(r).nodeSize;
			pos += 1;
			for (let c = 0; c < column; c++) pos += node.child(row).child(c).nodeSize;
			at = pos + node.child(row).child(column).nodeSize - 2;
		}
	});
	editor.commands.setTextSelection(at);
}

const lines = (markdown: string) => markdown.split("\n\n")[1].split("\n");

describe("a table", () => {
	test.each([
		["uneven spacing, links, code, pipes and <br>", PAGE],
		["no outer pipes", "a | b\n--|--\n1 | 2"],
		["short rows and a header alone", "| a | b |\n|---|---|\n| 1 |\n\n| only |\n|---|"],
		["Windows line endings", `${TABLE}\n`.replace(/\n/g, "\r\n")],
	])("opens visually and unchanged: %s", (_name, markdown) => {
		const { editor, kinds, markdown: out } = open(markdown);
		expect(kinds()).toContain("table");
		expect(kinds()).not.toContain("rawBlock");
		expect(out()).toBe(markdown);
		editor.destroy();
	});

	test.each([
		["HTML other than <br>", "| a |\n|---|\n| <kbd>K</kbd> |"],
		["a hidden comment", "| a |\n|---|\n| x <!-- note --> |"],
		["more cells than the header", "| a |\n|---|\n| 1 | kept from readers |"],
		["a quote around it", "> | a |\n> |---|\n> | 1 |"],
		["a list around it", "- item\n\n  | a |\n  |---|\n  | 1 |"],
	])("stays Markdown with %s", (_name, markdown) => {
		const { editor, kinds, markdown: out } = open(markdown);
		expect(kinds()).toEqual(["rawBlock"]);
		expect(out()).toBe(markdown);
		editor.destroy();
	});

	test.each([0, 2, 3, 4])("editing a cell in row %i leaves the other rows' text", (row) => {
		const { editor, markdown } = open(PAGE);
		caret(editor, row && row - 1, 1);
		editor.commands.insertContent("9");
		const changed = row && row - 1;
		const at = changed ? changed + 1 : 0;
		const out = lines(markdown());
		expect(out).toHaveLength(LINES.length);
		out.forEach((line, i) => {
			if (i === at) expect(line).toContain("9");
			else expect(line).toBe(LINES[i]);
		});
		expect(markdown().startsWith("Before.\n\n")).toBe(true);
		editor.commands.undo();
		expect(markdown()).toBe(PAGE);
		editor.destroy();
	});

	test("an edited row keeps its links, code, page link, pipes and line break", () => {
		const { editor, markdown } = open(PAGE);
		for (const row of [1, 2, 3]) {
			caret(editor, row, 1);
			editor.commands.insertContent("0");
		}
		expect(lines(markdown()).slice(2)).toEqual([
			"| leek | 10 | [map](/x) |",
			"| `a\\|b` | 20 | x \\| y |",
			"| [[Home\\|home]] | 30 | one<br>two |",
		]);
		editor.destroy();
	});

	test("typed pipes, line starts and line breaks read back as typed", () => {
		const { editor, markdown } = open("| a |\n|---|\n|  |");
		caret(editor, 1, 0);
		editor.commands.insertContent({ type: "text", text: "- a|b \\| # c" });
		editor.commands.setHardBreak();
		editor.commands.insertContent({ type: "text", text: "> d" });
		const again = open(markdown());
		expect(again.kinds()).toEqual(["table"]);
		const cell = again.editor.state.doc.child(0).child(1).child(0);
		expect(cell.textBetween(0, cell.content.size, undefined, "\n")).toBe("- a|b \\| # c\n> d");
		expect(markdown().split("\n")[2]).toBe("| - a\\|b \\\\\\| # c<br>> d |");
		again.editor.destroy();
		editor.destroy();
	});

	test("rows can be added and deleted without rewriting the rest", () => {
		const { editor, markdown } = open(PAGE);
		caret(editor, 1, 0);
		editor.commands.addRowAfter();
		expect(lines(markdown())).toEqual([...LINES.slice(0, 3), "|  |  |  |", ...LINES.slice(3)]);
		caret(editor, 2, 0);
		editor.commands.deleteRow();
		caret(editor, 2, 0);
		editor.commands.deleteRow();
		expect(lines(markdown())).toEqual([...LINES.slice(0, 3), LINES[4]]);
		editor.destroy();
	});

	test("a new column takes the shape of the others, and undo restores every row", () => {
		const { editor, markdown } = open(PAGE);
		caret(editor, 1, 1);
		editor.commands.addColumnAfter();
		expect(lines(markdown()).slice(0, 3)).toEqual([
			"| Crop | Row |  | Note |",
			"| :--- | ---: | --- | :---: |",
			"| leek | 1 |  | [map](/x) |",
		]);
		editor.commands.undo();
		expect(markdown()).toBe(PAGE);
		editor.destroy();
	});

	test("the first row stays the only header, and columns keep one alignment", () => {
		const { editor, markdown } = open("| a |\n|--:|");
		caret(editor, 0, 0);
		editor.commands.addColumnBefore();
		editor.commands.addRowAfter();
		const table = editor.state.doc.child(0);
		expect(table.child(0).content.content.map((c) => c.type.name)).toEqual([
			"tableHeader",
			"tableHeader",
		]);
		expect(table.child(1).content.content.map((c) => c.type.name)).toEqual([
			"tableCell",
			"tableCell",
		]);
		expect(table.child(1).child(1).attrs.align).toBe("right");
		expect(markdown().split("\n")[1]).toBe("| --- | ---: |");
		editor.destroy();
	});
});

describe("code with a backslash before a pipe", () => {
	test.each([
		'grep "a\\|b"',
		"a\\\\\\|b",
		" \\| *x* _y_ `z` <b> &amp; [[Home]] [l](/x) ",
		"curl http://x.y www.x.y me@x.y \\|",
	])("is read back as typed, in a table that stays visual: %s", (code) => {
		const first = open("| h |\n|---|\n| x |");
		caret(first.editor, 1, 0);
		const { from } = first.editor.state.selection;
		first.editor.commands.insertContentAt(
			{ from: from - 1, to: from },
			{ type: "text", text: code, marks: [{ type: "code" }] }
		);
		const saved = first.markdown();

		const page = document.createElement("div");
		page.innerHTML = renderMd(saved);
		expect(page.querySelector("td code")?.textContent).toBe(code);
		expect(page.querySelector("td a")).toBeNull();

		const again = open(saved);
		expect(again.kinds()).toEqual(["table"]);
		const text = again.editor.state.doc.child(0).child(1).child(0).child(0).child(0);
		expect([text.text, text.marks.map((m) => m.type.name)]).toEqual([code, ["code"]]);
		caret(again.editor, 0, 0);
		again.editor.commands.insertContent("!");
		expect(again.markdown().split("\n")[2]).toBe(saved.split("\n")[2]);
	});

	test("keeps links and bold, and backticks stay where they can hold it", () => {
		const first = open("| h |\n|---|\n| [`ab`](/x) **`cd`** `e\\\\\\|f` |");
		for (const word of ["cd", "ab"]) {
			let at = 0;
			first.editor.state.doc.descendants((node, pos) => {
				if (node.text === word) at = pos + 1;
			});
			first.editor.commands.insertContentAt(at, "\\|");
		}
		const saved = first.markdown().split("\n")[2];
		expect(saved).toBe("| [<code>a\\\\\\|b</code>](/x) **<code>c\\\\\\|d</code>** `e\\\\\\|f` |");
		expect(open(first.markdown()).kinds()).toEqual(["table"]);
	});
});
