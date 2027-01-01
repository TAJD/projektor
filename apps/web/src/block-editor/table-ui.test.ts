import type { Editor } from "@tiptap/core";
import { afterEach, describe, expect, test } from "vitest";
import { type BlockEditor, createBlockEditor } from "./index";

let mounted: BlockEditor | undefined;

afterEach(() => {
	mounted?.destroy();
	mounted = undefined;
	document.body.replaceChildren();
});

function open(markdown: string) {
	const host = document.body.appendChild(document.createElement("div"));
	mounted = createBlockEditor(host, { markdown, pages: [] });
	const content = host.querySelector(".ProseMirror") as HTMLElement & { editor: Editor };
	const { editor } = content;
	const button = (name: string) =>
		[...host.querySelectorAll<HTMLButtonElement>("button")].find(
			(node) => (node.getAttribute("aria-label") ?? node.textContent) === name
		) as HTMLButtonElement;
	/** Puts the caret at the end of the text. */
	const caretAfter = (text: string) => {
		let at = 0;
		editor.state.doc.descendants((node, pos) => {
			if (!at && node.isText && node.text?.includes(text))
				at = pos + node.text.indexOf(text) + text.length;
		});
		editor.commands.setTextSelection(at);
	};
	const press = (key: string, init: KeyboardEventInit = {}) =>
		content.dispatchEvent(
			new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })
		);
	const status = () => host.querySelector('[role="status"]')?.textContent;
	return { host, content, editor, button, caretAfter, press, status, markdown: mounted.markdown };
}

const TABLE = "| a | b |\n|---|---|\n| c | d |\n| e | f |";
const PAGE = `Above.\n\n${TABLE}\n\nAfter.`;

describe("keys in a table", () => {
	test("Tab and Shift+Tab move between cells, and Tab in the last adds a row", async () => {
		const t = open(PAGE);
		t.caretAfter("c");
		t.press("Tab");
		t.editor.commands.insertContent("1");
		t.press("Tab", { shiftKey: true });
		t.editor.commands.insertContent("2");
		expect(t.markdown()).toContain("| 2 | 1 |");
		t.caretAfter("f");
		t.press("Tab");
		t.editor.commands.insertContent("g");
		expect(t.markdown()).toContain("| e | f |\n| g |  |");
		await Promise.resolve();
		expect(t.status()).toBe("Row added.");
	});

	test("Enter moves down a column, then out of the table", () => {
		const t = open(PAGE);
		t.caretAfter("d");
		t.press("Enter");
		t.editor.commands.insertContent("1");
		expect(t.markdown()).toContain("| e | f1 |");
		t.press("Enter");
		t.editor.commands.insertContent("In ");
		expect(t.markdown()).toMatch(/\| f1 \|\n\nIn After\.$/);
	});

	test("Enter from the last row of a final table starts a paragraph", () => {
		const t = open(TABLE);
		t.caretAfter("e");
		t.press("Enter");
		expect(t.markdown()).toBe(TABLE);
		t.editor.commands.insertContent("next");
		expect(t.markdown()).toBe(`${TABLE}\n\nnext`);
	});

	test("Shift+Enter breaks the line inside the cell", () => {
		const t = open(TABLE);
		t.caretAfter("c");
		t.press("Enter", { shiftKey: true });
		t.editor.commands.insertContent("g");
		expect(t.markdown()).toContain("| c<br>g | d |");
	});

	test("Escape then Tab leaves the table alone", () => {
		const t = open(TABLE);
		t.caretAfter("f");
		t.press("Escape");
		t.press("Tab");
		expect(t.markdown()).toBe(TABLE);
	});

	test("[[ suggests pages in a cell, and / offers no blocks there", async () => {
		const t = open(TABLE);
		t.caretAfter("c");
		t.editor.commands.insertContent(" /");
		await new Promise((resolve) => setTimeout(resolve));
		expect(document.querySelector('[role="listbox"]')).toBeNull();
		t.editor.commands.insertContent(" [[");
		await new Promise((resolve) => setTimeout(resolve));
		expect(document.querySelector('[aria-label="Link to a page"]')).not.toBeNull();
	});
});

describe("the table menu", () => {
	test("is shown only in a table", () => {
		const t = open(PAGE);
		expect(t.button("Table actions").hidden).toBe(true);
		t.caretAfter("c");
		expect(t.button("Table actions").hidden).toBe(false);
		t.caretAfter("After");
		expect(t.button("Table actions").hidden).toBe(true);
	});

	test.each([
		["Add row above", "| a | b |\n|---|---|\n|  |  |\n| c | d |", "Row added."],
		["Add row below", "| c | d |\n|  |  |\n| e | f |", "Row added."],
		["Delete row", "| a | b |\n|---|---|\n| e | f |", "Row deleted."],
		["Add column left", "|  | a | b |", "Column added."],
		["Add column right", "| a |  | b |", "Column added."],
		["Delete column", "| b |\n| --- |\n| d |\n| f |", "Column deleted."],
		["Align column left", "| :--- | --- |", "Column aligned left."],
		["Align column centre", "| :---: | --- |", "Column aligned centre."],
		["Align column right", "| ---: | --- |", "Column aligned right."],
	])("%s", async (name, expected, said) => {
		const t = open(TABLE);
		t.caretAfter("c");
		t.button("Table actions").click();
		t.button(name).click();
		expect(t.markdown()).toContain(expected);
		await Promise.resolve();
		expect(t.status()).toBe(said);
	});

	test("keeps the header row: it can't be deleted or have a row above", () => {
		const t = open(TABLE);
		t.caretAfter("a");
		t.button("Table actions").click();
		for (const name of ["Add row above", "Delete row"]) {
			expect(t.button(name).getAttribute("aria-disabled")).toBe("true");
			t.button(name).click();
		}
		expect(t.markdown()).toBe(TABLE);
	});

	test("won't delete the only column", () => {
		const t = open("| a |\n|---|");
		t.caretAfter("a");
		t.button("Table actions").click();
		expect(t.button("Delete column").getAttribute("aria-disabled")).toBe("true");
	});

	test("gives the text its focus back at once, so the next key isn't lost", () => {
		const t = open("| a |\n|---|\n| b |");
		t.caretAfter("b");
		t.button("Table actions").click();
		t.button("Add row below").click();
		expect(document.activeElement).toBe(t.content);
	});
});

describe("pasting", () => {
	const paste = (content: HTMLElement, data: Record<string, string>) => {
		const event = new Event("paste", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "clipboardData", {
			value: { getData: (type: string) => data[type] ?? "" },
		});
		content.dispatchEvent(event);
	};

	test("cells from a spreadsheet or web page become a table", () => {
		const t = open("");
		paste(t.content, {
			"text/html":
				"<table><tr><td>Crop</td><td>Row</td></tr><tr><td>leek</td><td>1</td></tr></table>",
			"text/plain": "Crop\tRow\nleek\t1",
		});
		expect(t.markdown()).toBe("| Crop | Row |\n| --- | --- |\n| leek | 1 |");
	});

	test("merged cells are split and nothing is lost", () => {
		const t = open("");
		paste(t.content, {
			"text/html":
				'<table><caption>Beds</caption><tr><th colspan="2">wide</th><th>c</th></tr>' +
				'<tr><td rowspan="2">tall</td><td><p>one</p><ul><li>two</li><li>three</li></ul></td><td>x</td></tr>' +
				"<tr><td><table><tr><td>in</td><td>ner</td></tr></table></td><td>y</td></tr></table>",
		});
		expect(t.markdown()).toBe(
			"Beds\n\n| wide |  | c |\n| --- | --- | --- |\n| tall | one<br>two<br>three | x |\n|  | in ner | y |"
		);
	});

	test.each([
		["plain text", { "text/plain": "- one\n- two" }, "c- one<br>\\- two"],
		["rich text", { "text/html": "<p><b>one</b></p><p>two</p>" }, "c**one**<br>two"],
	])("several lines of %s stay in their cell", (_name, data, expected) => {
		const t = open(TABLE);
		t.caretAfter("c");
		paste(t.content, data as unknown as Record<string, string>);
		expect(t.editor.state.doc.childCount).toBe(1);
		expect(t.markdown()).toContain(expected.replace("\\- ", "- "));
	});

	const CELLS =
		"<table><tr><td>one</td><td>two</td></tr><tr><td>three</td><td>four</td></tr></table>";

	test.each([
		["a list item", "- alpha beta", "alpha"],
		["the middle of a list", "- alpha\n- beta\n- gamma", "beta"],
		["a quote", "> alpha beta", "alpha"],
		["a task", "- [ ] alpha beta", "alpha"],
		["a heading", "# alpha beta", "alpha"],
		["a code block", "```\nalpha beta\n```", "alpha"],
	])("loses nothing when a table is pasted into %s", (_name, page, after) => {
		for (const data of [
			{ "text/html": CELLS },
			{ "text/plain": "| one | two |\n|---|---|\n| three | four |" },
		]) {
			const t = open(page);
			t.caretAfter(after);
			paste(t.content, data as unknown as Record<string, string>);
			const out = t.markdown();
			for (const word of ["alpha", "one", "two", "three", "four"]) expect(out).toContain(word);
			mounted?.destroy();
		}
	});

	test("one line of Markdown stays inline, even in an empty cell", () => {
		const t = open("| a |\n|---|\n|  |");
		t.editor.commands.focus("end");
		paste(t.content, { "text/plain": "**x**" });
		expect(t.editor.state.doc.childCount).toBe(1);
		expect(t.markdown()).toContain("| **x** |");
	});
});
