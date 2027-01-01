import { describe, expect, test } from "vitest";
import { blockStart } from "./block-actions";
import { openDocument } from "./document";

const CALLOUTS = [
	"> [!NOTE]\n> Water the plants.",
	"> [!TIP]\n>\n> - one\n> - two",
	"> [!IMPORTANT]\n> - `code` and [a link](/x)",
	"> [!WARNING]\n> first\n>\n> ```js\n> water();\n> ```",
	"> [!caution]\n> **bold** and [[Home]]",
];

describe.each(CALLOUTS)("%j", (md) => {
	const page = `Before.\n\n${md}\n\nAfter.\n`;

	test("opens and saves unchanged", () => {
		const doc = openDocument(page);
		expect(doc.markdown()).toBe(page);
		doc.editor.destroy();
	});

	test("keeps its marker when another block changes and it moves", () => {
		const doc = openDocument(page);
		doc.editor.commands.insertContentAt(1, "EDITED ");
		expect(doc.markdown()).toContain(md);
		doc.editor.destroy();
	});
});

/** Types at the end of the first paragraph inside the quote. */
function typeInQuote(markdown: string, typed: string) {
	const doc = openDocument(markdown);
	const { editor } = doc;
	expect(editor.state.doc.child(0).type.name).toBe("blockquote");
	const first = editor.state.doc.child(0).child(0);
	editor.commands.insertContentAt(blockStart(editor, 0) + first.nodeSize, typed);
	const result = doc.markdown();
	editor.destroy();
	return result;
}

describe("rewriting a quote", () => {
	test("keeps the marker of an edited callout", () => {
		expect(typeInQuote("> [!NOTE]\n> Water the plants.", " Daily.")).toBe(
			"> [!NOTE]\n> Water the plants. Daily."
		);
	});

	test("a marker typed into a quote makes a callout", () => {
		const doc = openDocument("");
		doc.editor.commands.setContent({
			type: "doc",
			content: [
				{
					type: "blockquote",
					content: [
						{
							type: "paragraph",
							content: [
								{ type: "text", text: "[!NOTE]" },
								{ type: "softBreak" },
								{ type: "text", text: "Water the plants." },
							],
						},
					],
				},
			],
		});
		expect(doc.markdown()).toBe("> [!NOTE]\n> Water the plants.");
		doc.editor.destroy();
	});

	test("an escaped marker stays escaped", () => {
		const md = "Before.\n\n> \\[!NOTE]\n> text";
		const doc = openDocument(md);
		doc.editor.commands.insertContentAt(1, "EDITED ");
		expect(doc.markdown()).toContain("> \\[!NOTE]\n> text");
		doc.editor.destroy();
	});
});
