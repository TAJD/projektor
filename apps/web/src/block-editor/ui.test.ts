import type { Editor } from "@tiptap/core";
import { afterEach, describe, expect, test, vi } from "vitest";
import { activateLocale, resetI18nForTests } from "../i18n/runtime";
import { renderMermaidDiagrams } from "../utils/markdown";
import { blockStart } from "./block-actions";
import { type BlockEditor, createBlockEditor } from "./index";
import { safeHref } from "./link-form";
import { translations } from "./messages";

// Drawing is Mermaid's job, and in jsdom it runs on into whichever test comes next.
vi.mock("../utils/markdown", async (load) => ({
	...(await load<typeof import("../utils/markdown")>()),
	renderMermaidDiagrams: vi.fn(async () => {}),
}));

/** Switches language, with made-up catalog entries for the test alone. */
function translate(language: string, messages: (typeof translations)[string]) {
	translations[language] = messages;
	activateLocale(language, {});
}

const PAGES = [
	{ title: "Home", slug: "home" },
	{ title: "Release notes", slug: "release-notes" },
];

let mounted: BlockEditor | undefined;

afterEach(() => {
	mounted?.destroy();
	mounted = undefined;
	document.body.replaceChildren();
	resetI18nForTests();
	translations.tr = {};
});

function open(markdown: string) {
	const host = document.body.appendChild(document.createElement("div"));
	const onChange = vi.fn();
	mounted = createBlockEditor(host, { markdown, pages: PAGES, onChange });
	const content = host.querySelector(".ProseMirror") as HTMLElement & { editor: Editor };
	const find = <T extends Element = HTMLElement>(selector: string) =>
		document.querySelector(selector) as T;
	const byName = (name: string) =>
		[...document.querySelectorAll<HTMLElement>("button, input, textarea")].find(
			(node) => (node.getAttribute("aria-label") ?? node.textContent) === name
		) as HTMLElement;
	return {
		host,
		content,
		editor: content.editor,
		markdown: mounted.markdown,
		onChange,
		find,
		byName,
	};
}

const key = (target: Element, name: string, init: KeyboardEventInit = {}) => {
	const event = new KeyboardEvent("keydown", {
		key: name,
		bubbles: true,
		cancelable: true,
		...init,
	});
	target.dispatchEvent(event);
	return event;
};

/** Types at the end of the document and waits for the menu it opens. */
async function type(editor: Editor, text: string) {
	editor.commands.focus("end");
	editor.commands.insertContent(text);
	await vi.waitFor(() => expect(document.querySelector('[role="option"]')).not.toBeNull());
	return [...document.querySelectorAll<HTMLElement>('[role="option"]')];
}

const names = (options: HTMLElement[]) => options.map((o) => o.textContent);

describe("the / menu", () => {
	test("offers blocks, filters them and inserts the chosen one by keyboard", async () => {
		const { editor, content, markdown } = open("Intro\n");
		editor.commands.insertContentAt(editor.state.doc.content.size, { type: "paragraph" });
		const options = await type(editor, "/head");
		expect(names(options)).toEqual(["Heading 1", "Heading 2", "Heading 3"]);
		expect(document.querySelector('[role="listbox"]')?.getAttribute("aria-label")).toBe(
			"Insert a block"
		);
		expect(content.getAttribute("aria-activedescendant")).toBe(options[0].id);
		key(content, "ArrowDown");
		key(content, "ArrowUp");
		key(content, "ArrowDown");
		key(content, "Enter");
		editor.commands.insertContent("Title");
		expect(markdown()).toBe("Intro\n\n## Title\n");
		await vi.waitFor(() => expect(document.querySelector('[role="listbox"]')).toBeNull());
		expect(content.hasAttribute("aria-activedescendant")).toBe(false);
	});

	test.each([
		["Text", "x"],
		["Bullet list", "- x"],
		["Numbered list", "1. x"],
		["Checklist", "- [ ] x"],
		["Quote", "> x"],
		["Code block", "```\nx\n```"],
	])("%s", async (name, expected) => {
		const { editor, markdown, byName } = open("");
		await type(editor, "/");
		byName(name).click();
		editor.commands.insertContent("x");
		expect(markdown()).toBe(expected);
	});

	test.each([
		["Divider", "---"],
		["Table", "|  |  |\n| --- | --- |\n|  |  |"],
		["Diagram", "```mermaid\ngraph LR\n  A --> B\n```"],
	])("%s", async (name, expected) => {
		const { editor, markdown, byName } = open("");
		await type(editor, "/");
		byName(name).click();
		expect(markdown()).toContain(expected);
		if (name === "Diagram") expect(renderMermaidDiagrams).toHaveBeenCalled();
	});

	test("says when nothing matches, and Escape closes it without leaving", async () => {
		const { editor, content } = open("");
		const options = await type(editor, "/zzz");
		expect(names(options)).toEqual(["No matches"]);
		key(content, "Escape");
		await vi.waitFor(() => expect(document.querySelector('[role="listbox"]')).toBeNull());
		expect(key(content, "Tab").defaultPrevented).toBe(false);
	});

	test("finds a block by its English name in another language", async () => {
		translate("tr", { "editor.quote": "Alıntı" });
		const { editor } = open("");
		expect(names(await type(editor, "/quote"))).toEqual(["Alıntı"]);
	});
});

describe("page links", () => {
	test("[[ suggests pages by title and inserts the link", async () => {
		const { editor, content, markdown } = open("See ");
		const options = await type(editor, "[[rel");
		expect(names(options)).toEqual(["Release notes release-notes"]);
		key(content, "Enter");
		expect(markdown()).toBe("See [[Release notes]]");
	});

	test("a link typed out in full is left as typed", async () => {
		const { editor, markdown } = open("");
		await type(editor, "[[Ho");
		editor.commands.insertContent("me]]");
		await vi.waitFor(() => expect(document.querySelector('[role="listbox"]')).toBeNull());
		expect(markdown()).toBe("[[Home]]");
	});
});

describe("the toolbar", () => {
	test.each([
		["Bold", "**word**"],
		["Italic", "*word*"],
		["Code", "`word`"],
	])("%s marks the selection", (name, expected) => {
		const { editor, markdown, byName, onChange } = open("word");
		editor.commands.setTextSelection({ from: 1, to: 5 });
		byName(name).click();
		expect(markdown()).toBe(expected);
		expect(byName(name).getAttribute("aria-pressed")).toBe("true");
		expect(onChange).toHaveBeenLastCalledWith(expected);
	});

	test("is one tab stop, moved through with the arrow keys", () => {
		const { find, byName } = open("word");
		const stops = () => [
			...find('[role="toolbar"]').querySelectorAll(":scope > button:not([hidden])"),
		];
		expect(stops().map((b) => b.getAttribute("tabindex"))).toEqual(["0", "-1", "-1", "-1", "-1"]);
		byName("Bold").focus();
		key(document.activeElement as Element, "ArrowLeft");
		expect(document.activeElement).toBe(byName("Block actions"));
		key(document.activeElement as Element, "Home");
		expect(document.activeElement).toBe(byName("Bold"));
		key(document.activeElement as Element, "End");
		key(document.activeElement as Element, "ArrowRight");
		expect(document.activeElement).toBe(byName("Bold"));
	});

	test("marks are unavailable on a Markdown block and in code", () => {
		const { editor, byName, markdown } = open("| a |\n|---|\n| 1 |\n");
		editor.commands.setNodeSelection(0);
		expect(byName("Bold").getAttribute("aria-disabled")).toBe("true");
		byName("Bold").click();
		byName("Link").click();
		expect(markdown()).toBe("| a |\n|---|\n| 1 |\n");
	});

	test("adds, changes and removes a link", () => {
		const { editor, markdown, byName, find } = open("word");
		editor.commands.setTextSelection({ from: 1, to: 5 });
		byName("Link").click();
		const address = find<HTMLInputElement>(".be-link-input");
		address.value = "javascript:alert(1)";
		find<HTMLFormElement>("form").requestSubmit();
		expect(find('[role="alert"]').textContent).toContain("web or email address");
		expect(markdown()).toBe("word");

		address.value = "/wiki/home";
		find<HTMLFormElement>("form").requestSubmit();
		expect(markdown()).toBe("[word](/wiki/home)");
		expect(find<HTMLFormElement>("form").hidden).toBe(true);

		editor.commands.setTextSelection(2);
		byName("Link").click();
		expect(address.value).toBe("/wiki/home");
		byName("Remove link").click();
		expect(markdown()).toBe("word");
	});

	test("with nothing selected, a link is inserted as its address", () => {
		const { editor, markdown, byName, find } = open("go ");
		editor.commands.focus("end");
		byName("Link").click();
		find<HTMLInputElement>(".be-link-input").value = "https://example.com";
		find<HTMLFormElement>("form").requestSubmit();
		expect(markdown()).toContain("https://example.com");
		byName("Link").click();
		key(find(".be-link-input"), "Escape");
		expect(find<HTMLFormElement>("form").hidden).toBe(true);
		byName("Link").click();
		byName("Cancel").click();
		expect(find<HTMLFormElement>("form").hidden).toBe(true);
	});

	test.each([
		"javascript:alert(1)",
		"JaVaScRiPt:alert(1)",
		"java\tscript:alert(1)",
		"data:text/html,x",
		"vbscript:x",
		"",
	])("refuses the address %j", (href) => {
		expect(safeHref(href)).toBeNull();
	});
});

describe("the text has its focus back at once, so the next key isn't lost", () => {
	test.each(["Bold", "Italic", "Code"])("after %s", (name) => {
		const { editor, content, byName } = open("word");
		editor.commands.setTextSelection({ from: 1, to: 5 });
		byName(name).focus();
		byName(name).click();
		expect(document.activeElement).toBe(content);
	});

	test("after Escape from the toolbar", () => {
		const { content, byName } = open("word");
		byName("Bold").focus();
		key(byName("Bold"), "Escape");
		expect(document.activeElement).toBe(content);
	});

	test("after applying, removing or cancelling a link", () => {
		const { editor, content, markdown, find, byName } = open("word");
		editor.commands.setTextSelection({ from: 1, to: 5 });
		byName("Link").click();
		find<HTMLInputElement>(".be-link-input").value = "/x";
		find(".be-link-form").dispatchEvent(new Event("submit", { cancelable: true }));
		expect(document.activeElement).toBe(content);
		expect(markdown()).toBe("[word](/x)");

		byName("Link").click();
		byName("Cancel").click();
		expect(document.activeElement).toBe(content);

		byName("Link").click();
		byName("Remove link").click();
		expect(document.activeElement).toBe(content);
		expect(markdown()).toBe("word");
	});
});

describe("block actions", () => {
	const PAGE = "one\n\ntwo\n\nthree\n";

	test("the menu moves, duplicates, deletes and adds blocks, and says so", async () => {
		const { editor, markdown, byName, find } = open(PAGE);
		const status = () => find('[role="status"]').textContent;
		const act = (name: string) => {
			byName("Block actions").click();
			byName(name).click();
		};
		editor.commands.setTextSelection(blockStart(editor, 1) + 1);
		act("Move up");
		expect(markdown()).toBe("two\n\none\n\nthree\n");
		await vi.waitFor(() => expect(status()).toBe("Block moved to position 1 of 3."));
		act("Move up");
		await vi.waitFor(() => expect(status()).toBe("The block is already first."));
		act("Move down");
		expect(markdown()).toBe(PAGE);
		act("Duplicate");
		expect(markdown()).toBe("one\n\ntwo\n\ntwo\n\nthree\n");
		await vi.waitFor(() => expect(status()).toBe("Block duplicated."));
		act("Delete");
		await vi.waitFor(() => expect(status()).toBe("Block deleted."));
		act("Add block below");
		editor.commands.insertContent("new");
		expect(markdown()).toContain("new\n");
		editor.commands.focus("end");
		act("Move down");
		await vi.waitFor(() => expect(status()).toBe("The block is already last."));
	});

	test("the menu is worked by keyboard and closes on Escape, Tab or a press outside", () => {
		const { byName, find, content } = open(PAGE);
		const trigger = byName("Block actions");
		const menu = () => find<HTMLElement>('[role="menu"]');
		trigger.click();
		expect(trigger.getAttribute("aria-expanded")).toBe("true");
		expect(content.querySelector(".be-target")?.textContent).toBe("one");
		expect(document.activeElement).toBe(byName("Move up"));
		for (const [name, at] of [
			["ArrowDown", "Move down"],
			["ArrowUp", "Move up"],
			["End", "Delete"],
			["Home", "Move up"],
		]) {
			key(document.activeElement as Element, name);
			expect(document.activeElement).toBe(byName(at));
		}
		key(document.activeElement as Element, "Escape");
		expect(menu().hidden).toBe(true);
		expect(document.activeElement).toBe(trigger);
		expect(content.querySelector(".be-target")).toBeNull();
		trigger.click();
		key(document.activeElement as Element, "Tab");
		expect(menu().hidden).toBe(true);
		trigger.click();
		document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
		expect(menu().hidden).toBe(true);
	});

	test("Alt+Shift+arrows move the block and Alt+F10 reaches the toolbar", () => {
		const { editor, content, markdown, byName } = open("- a\n- b\n\nlast\n");
		editor.commands.setTextSelection(3);
		key(content, "ArrowDown", { altKey: true, shiftKey: true });
		expect(markdown()).toBe("last\n\n- a\n- b\n");
		key(content, "ArrowUp", { altKey: true, shiftKey: true });
		expect(markdown()).toBe("- a\n- b\n\nlast\n");
		key(content, "F10", { altKey: true });
		expect(document.activeElement).toBe(byName("Bold"));
	});

	test("Escape then Tab leaves a list, where Tab alone indents", () => {
		const { editor, content, markdown, find } = open("- a\n- b\n");
		editor.commands.setTextSelection(8);
		key(content, "Escape");
		expect(key(content, "Tab").defaultPrevented).toBe(false);
		expect(markdown()).toBe("- a\n- b\n");
		expect(key(content, "Tab").defaultPrevented).toBe(true);
		expect(markdown()).toBe("- a\n  - b\n");
		expect(find(".be-keys").textContent).toContain("Escape, then Tab");
		expect(content.getAttribute("aria-describedby")).toBe(find(".be-keys").id);
	});
});

describe("Markdown blocks", () => {
	// The comment keeps it from opening as a visual table.
	const TABLE = "| a |\n|---|\n| [l](/x) <!-- c --> |";

	test("show rendered, and edits are kept as they are typed", () => {
		const { content, markdown, byName, find } = open(`${TABLE}\n\nafter\n`);
		expect(content.querySelector("table")).not.toBeNull();
		byName("Edit Markdown").click();
		const source = find<HTMLTextAreaElement>(".be-source");
		expect(source.value).toBe(TABLE);
		source.value = `${TABLE}\n| 2 |`;
		source.dispatchEvent(new Event("input"));
		expect(markdown()).toBe(`${TABLE}\n| 2 |\n\nafter\n`);
		byName("Done").click();
		expect(content.querySelectorAll("tbody tr")).toHaveLength(2);
	});

	test("open with Enter, close with Escape, and an emptied one goes", () => {
		const { editor, content, markdown, find } = open("<!-- note -->\n\nafter\n");
		expect(find(".be-raw-body").textContent).toBe("<!-- note -->");
		editor.commands.setNodeSelection(0);
		key(content, "Enter");
		const source = find<HTMLTextAreaElement>(".be-source");
		expect(document.activeElement).toBe(source);
		source.value = "";
		source.dispatchEvent(new Event("input"));
		key(source, "Escape");
		expect(content.querySelector(".be-raw")).toBeNull();
		expect(markdown()).toBe("after\n");
	});

	test("an open source field follows undo", () => {
		const { editor, byName, find } = open(TABLE);
		byName("Edit Markdown").click();
		const source = find<HTMLTextAreaElement>(".be-source");
		source.value = "| b |\n|---|";
		source.dispatchEvent(new Event("input"));
		editor.commands.undo();
		expect(source.value).toBe(TABLE);
	});

	test("links in the preview are not followed", () => {
		const { find } = open(TABLE);
		const click = new MouseEvent("click", { bubbles: true, cancelable: true });
		find(".be-raw-body a").dispatchEvent(click);
		expect(click.defaultPrevented).toBe(true);
	});

	test("HTML is rendered through the sanitiser", () => {
		const { content } = open(
			'<div><img src="/a.png" onerror="alert(1)"><script>x()</script></div>'
		);
		expect(content.querySelector("script")).toBeNull();
		expect(content.querySelector("[onerror]")).toBeNull();
	});
});

// jsdom has no ClipboardEvent for ProseMirror to make.
const pasteEvent = () => new Event("paste") as ClipboardEvent;

describe("pasted rich text", () => {
	const paste = (html: string) => {
		const page = open("");
		page.editor.view.pasteHTML(html, pasteEvent());
		return page;
	};

	test("becomes Markdown", () => {
		const { markdown } = paste(
			'<h2>Title</h2><p><b>bold</b> <i>it</i> <a href="https://example.com/x">link</a></p><ul><li><p>item</p></li></ul>'
		);
		expect(markdown()).toBe("## Title\n\n**bold** *it* [link](https://example.com/x)\n\n- item");
	});

	test("cannot bring scripts or event handlers", () => {
		const { markdown, content } = paste(
			'<p onclick="steal()">safe<script>steal()</script></p><img src="x" onerror="steal()"><iframe src="/x"></iframe><style>p{}</style>'
		);
		expect(markdown()).not.toMatch(/steal|script|onerror|onclick|iframe/);
		expect(content.querySelector("script, [onerror], [onclick], iframe")).toBeNull();
	});

	test.each([
		'<a href="javascript:alert(1)">go</a>',
		'<a href="JAVA&#9;SCRIPT:alert(1)">go</a>',
		'<p><img src="javascript:alert(1)">go</p>',
		'<div data-raw-block="<a href=javascript:alert(1)>go</a>"></div>',
	])("cannot bring a javascript: address: %s", (html) => {
		const { content } = paste(html);
		expect(content.innerHTML).not.toMatch(/(href|src)="\s*java/i);
	});

	test("keeps a Markdown block copied from the editor", () => {
		const { editor, markdown } = open("| a |\n|---|\n| 1 |\n\nafter\n");
		editor.commands.setNodeSelection(0);
		const { dom } = editor.view.serializeForClipboard(editor.state.selection.content());
		editor.commands.focus("end");
		editor.view.pasteHTML(dom.innerHTML, pasteEvent());
		expect(markdown().match(/\| 1 \|/g)).toHaveLength(2);
	});
});

describe("closing and language", () => {
	test("destroy removes the editor and its menus", async () => {
		const { editor, host, byName } = open("x");
		byName("Block actions").click();
		await type(editor, " /");
		mounted?.destroy();
		mounted = undefined;
		expect(host.childElementCount).toBe(0);
		expect(editor.isDestroyed).toBe(true);
	});

	test("copy changes in place when the language does, keeping the text", () => {
		const { editor, content, byName, find, markdown } = open("| a <!-- c --> |\n|---|\n");
		editor.commands.setNodeSelection(0);
		translate("tr", {
			"editor.content": "Sayfa içeriği",
			"editor.blockActions": "Blok işlemleri",
			"editor.editMarkdown": "Markdown'ı düzenle",
			"editor.toolbar": "Biçimlendirme",
		});
		expect(content.getAttribute("aria-label")).toBe("Sayfa içeriği");
		expect(byName("Blok işlemleri")).toBeDefined();
		expect(byName("Markdown'ı düzenle")).toBeDefined();
		expect(find('[role="toolbar"]').getAttribute("aria-label")).toBe("Biçimlendirme");
		expect(markdown()).toBe("| a <!-- c --> |\n|---|\n");
	});

	test("opening a page and selecting in it reports no change", () => {
		const { editor, onChange } = open("one\n\ntwo\n");
		editor.commands.focus("end");
		expect(onChange).not.toHaveBeenCalled();
	});
});

describe("checklists", () => {
	test("name each box after its task", () => {
		const { find } = open("- [ ] oil the hinges\n");
		expect(find('input[type="checkbox"]').getAttribute("aria-label")).toBe(
			"Task done: oil the hinges"
		);
	});
});

describe("opening", () => {
	test.each(["See ", "# Title ", "- item "])("%j is shown visually", (markdown) => {
		const { content } = open(markdown);
		expect(content.querySelector(".be-raw")).toBeNull();
	});

	test("the caret starts at the top", () => {
		const { editor } = open("one\n\ntwo\n");
		expect(editor.state.selection.from).toBe(1);
	});
});

test("makes no requests, from opening to closing", async () => {
	const request = vi.spyOn(globalThis, "fetch");
	const { editor, byName } = open("| a <!-- c --> |\n|---|\n\ntext [[Home]]\n");
	byName("Edit Markdown").click();
	await type(editor, " /");
	mounted?.destroy();
	mounted = undefined;
	expect(request).not.toHaveBeenCalled();
	request.mockRestore();
});

describe("pasted plain text", () => {
	/** A real paste event carrying only text/plain; Shift held makes it Ctrl+Shift+V. */
	function paste(content: HTMLElement, text: string, { shift = false } = {}) {
		if (shift) key(content, "V", { ctrlKey: true, shiftKey: true });
		const event = new Event("paste", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "clipboardData", {
			value: { getData: (type: string) => (type === "text/plain" ? text : "") },
		});
		content.dispatchEvent(event);
	}

	const PLAN = "## Plan\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |";

	test("is read as Markdown, with tables drawn", () => {
		const { content, markdown } = open("");
		paste(content, PLAN);
		expect(markdown()).toBe(PLAN.replace("|---|---|", "| --- | --- |"));
		expect(content.querySelector("h2")?.textContent).toBe("Plan");
		expect(content.querySelectorAll("li")).toHaveLength(2);
		expect(content.querySelectorAll("td")).toHaveLength(2);
	});

	test("reads Windows line endings, HTML and frontmatter without losing any", () => {
		const { content, markdown } = open("");
		paste(content, "---\r\nt: 1\r\n---\r\n\r\n<details>x</details>\r\n\r\ntext\r\n");
		expect(markdown()).toBe("---\nt: 1\n---\n\n<details>x</details>\n\ntext");
		expect(content.querySelectorAll(".be-raw")).toHaveLength(2);
	});

	test.each([
		["bold words", "**very** good", "see **very** goodhere"],
		["a word with its spaces", " big ", "see  big here"],
		["a heading marker", "## no", "see ## nohere"],
		["a table row", "| a | b |", "see | a | b |here"],
	])("keeps one line inside a paragraph: %s", (_name, text, expected) => {
		const { editor, content, markdown } = open("see here");
		editor.commands.setTextSelection(5);
		paste(content, text);
		expect(markdown()).toBe(expected);
		expect(editor.state.doc.childCount).toBe(1);
	});

	test("splits the paragraph it lands in only as far as needed", () => {
		const { editor, content, markdown } = open("see here");
		editor.commands.setTextSelection(5);
		paste(content, "this\n\n- one\n\nand");
		expect(markdown()).toBe("see this\n\n- one\n\nandhere");
	});

	test.each([
		["in the middle", 5, "see\n\n## A\n\n- b\n\nhere"],
		["at the start", 1, "## A\n\n- b\n\nsee here"],
		["at the end", 9, "see here\n\n## A\n\n- b"],
	])("keeps headings and lists whole %s of a paragraph", (_where, at, expected) => {
		const { editor, content, markdown } = open("see here");
		editor.commands.setTextSelection(at);
		paste(content, "## A\n\n- b");
		expect(markdown()).toBe(expected);
	});

	test("stays literal in a code block and in inline code", () => {
		const block = open("```\nx\n```");
		block.editor.commands.setTextSelection(2);
		paste(block.content, "## a\n- b");
		expect(block.markdown()).toBe("```\nx## a\n- b\n```");
		mounted?.destroy();

		const inline = open("`ab`");
		inline.editor.commands.setTextSelection(2);
		paste(inline.content, "**");
		expect(inline.markdown()).toBe("`a**b`");
	});

	test("one undo removes the paste and nothing typed before it", async () => {
		const { editor, content, markdown } = open("start");
		editor.commands.focus("end");
		editor.commands.insertContent(" typed");
		paste(content, "\n\n## Plan\n\n- **one**");
		await Promise.resolve();
		editor.commands.insertContent("!");
		editor.commands.undo();
		expect(markdown()).toContain("## Plan");
		editor.commands.undo();
		expect(markdown()).toBe("start typed");
	});

	test("with Ctrl+Shift+V is literal text", () => {
		const { content, markdown } = open("");
		paste(content, "## Plan **x**", { shift: true });
		expect(content.querySelector("h2, strong")).toBeNull();
		expect(content.textContent).toBe("## Plan **x**");
		expect(markdown()).toMatch(/^\\## Plan/);
	});
});
