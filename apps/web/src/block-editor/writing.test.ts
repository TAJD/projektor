import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { openDocument } from "./document";

/** Writes the content into an empty page, then opens the result again. */
function writeAndReopen(content: JSONContent[]) {
	const doc = openDocument("");
	doc.editor.commands.setContent({ type: "doc", content });
	const markdown = doc.markdown();
	const again = openDocument(markdown);
	const result = { markdown, doc: again.editor.state.doc };
	doc.editor.destroy();
	again.editor.destroy();
	return result;
}

const text = (value: string) => ({ type: "text", text: value });
const paragraph = (...content: JSONContent[]) => ({ type: "paragraph", content });

const TYPED = [
	"# not a heading",
	"- not a list",
	"+ not a list",
	"* not a list",
	"1. not a list",
	"1) not a list",
	"> not a quote",
	"| not | a table |",
	"---",
	"***",
	"===",
	"<div>not HTML</div>",
	"<!-- not a comment -->",
	"&copy; as typed",
	"*not italic* and **not bold**",
	"[not](a-link)",
	"back\\slash",
	"    not code",
];

describe("typed text reads back as typed", () => {
	test.each(TYPED)("%j on the first line", (typed) => {
		const { doc } = writeAndReopen([paragraph(text(typed))]);
		expect(doc.childCount).toBe(1);
		expect(doc.child(0).type.name).toBe("paragraph");
		expect(doc.textContent).toBe(typed.trimStart());
	});

	test.each(TYPED)("%j on a later line", (typed) => {
		const { doc } = writeAndReopen([paragraph(text("first"), { type: "softBreak" }, text(typed))]);
		expect(doc.childCount).toBe(1);
		expect(doc.child(0).type.name).toBe("paragraph");
		expect(doc.textBetween(0, doc.content.size, undefined, " ")).toBe(`first ${typed.trimStart()}`);
	});

	test("a heading ending in #", () => {
		const { doc } = writeAndReopen([
			{ type: "heading", attrs: { level: 2 }, content: [text("Issue #")] },
		]);
		expect(doc.textContent).toBe("Issue #");
	});

	test("a lone web address stays an address", () => {
		const { markdown, doc } = writeAndReopen([paragraph(text("https://example.com/a"))]);
		expect(markdown).toBe("https://example.com/a");
		expect(doc.child(0).type.name).toBe("paragraph");
	});

	test("a typed page link becomes a page link", () => {
		const { markdown, doc } = writeAndReopen([paragraph(text("See [[Home]]."))]);
		expect(markdown).toBe("See [[Home]].");
		expect(doc.child(0).child(1).type.name).toBe("wikilink");
	});
});

describe("new content next to kept blocks", () => {
	const after = (markdown: string) => {
		const doc = openDocument(markdown);
		doc.editor.commands.insertContentAt(doc.editor.state.doc.content.size, paragraph(text("new")));
		const out = doc.markdown();
		doc.editor.destroy();
		const again = openDocument(out);
		const count = again.editor.state.doc.childCount;
		again.editor.destroy();
		return { out, count };
	};

	test.each([
		["before\n\n```js\ncode\n", "```js\ncode\n```\n\nnew"],
		["before\n\n<!-- open\n", "<!-- open\n-->\n\nnew"],
		["before\n\n<pre>\nopen\n", "<pre>\nopen\n</pre>\n\nnew"],
		["---\na: 1\n---", "---\na: 1\n---\nnew"],
	])("%j is not swallowed", (markdown, expected) => {
		expect(after(markdown).out).toContain(expected);
	});

	test("an edited heading keeps its single newline before the text", () => {
		const doc = openDocument("# Title\nText\n");
		doc.editor.commands.insertContentAt(1, "New ");
		expect(doc.markdown()).toBe("# New Title\nText\n");
		doc.editor.destroy();
	});

	test("an edited paragraph gets a blank line where it would otherwise join the next block", () => {
		const doc = openDocument("# Title\nText\n");
		doc.editor.chain().setTextSelection(1).setParagraph().run();
		expect(doc.markdown()).toBe("Title\n\nText\n");
		doc.editor.destroy();
	});

	test("an edit turns Windows line endings into LF", () => {
		const doc = openDocument("one\r\n\r\ntwo\r\n");
		doc.editor.commands.insertContentAt(1, "x");
		expect(doc.markdown()).toBe("xone\n\ntwo\n");
		doc.editor.destroy();
	});

	test("deleting every block leaves the frontmatter", () => {
		const doc = openDocument("---\na: 1\n---\nbody\n");
		doc.editor.commands.clearContent();
		expect(doc.markdown()).toBe("---\na: 1\n---\n\n");
		doc.editor.destroy();
	});
});
