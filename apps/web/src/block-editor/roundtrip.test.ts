import type { Editor } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { type BlockAction, blockStart, runBlockAction } from "./block-actions";
import { joinBlocks, splitBlocks } from "./blocks";
import { documents, editable } from "./corpus.fixtures";
import { openDocument } from "./document";

const lf = (md: string) => md.replace(/\r\n?/g, "\n");
const blocksOf = (md: string) => splitBlocks(lf(md)).blocks.map((b) => b.src);

/** Each expected block appears in the output, whole and in this order. */
function expectInOrder(markdown: string, expected: string[]) {
	const out = lf(markdown);
	let from = 0;
	for (const src of expected) {
		const at = out.indexOf(src, from);
		expect(at, `missing or out of order:\n${src}`).toBeGreaterThanOrEqual(0);
		from = at + src.length;
	}
}

/** Selects a block the way a click would: rules and Markdown blocks as a whole. */
const select = (editor: Editor, index: number) =>
	editor.state.doc.child(index).isAtom
		? editor.commands.setNodeSelection(blockStart(editor, index))
		: editor.commands.setTextSelection(blockStart(editor, index) + 1);

/** The first position inside the block where text can be split or typed, or null. */
function textStart(editor: Editor, index: number): number | null {
	const start = blockStart(editor, index);
	const node = editor.state.doc.child(index);
	if (node.type.name === "codeBlock" || node.isAtom) return null;
	let found: number | null = null;
	node.descendants((child, pos) => {
		if (found === null && child.isText) found = start + 1 + pos;
		return found === null;
	});
	return found;
}

const PIECE = 8_000;

/** Opening a long page is too much work for one test, so it is cut between blocks. */
function pieces(md: string): string[] {
	if (md.length <= PIECE) return [md];
	const text = lf(md);
	const out = [""];
	let from = 0;
	for (const src of blocksOf(text)) {
		const end = text.indexOf(src, from) + src.length;
		if (out[out.length - 1].length + end - from > PIECE) out.push("");
		out[out.length - 1] += text.slice(from, end);
		from = end;
	}
	out[out.length - 1] += text.slice(from);
	return out.filter(Boolean);
}

describe.each(documents)("%s", (_, md) => {
	test("splits into blocks that join back to the same text", () => {
		expect(joinBlocks(splitBlocks(lf(md)))).toBe(lf(md));
	});

	test.each(pieces(md).map((piece, i) => [i + 1, piece] as const))(
		"opens and closes part %i unchanged",
		(_part, piece) => {
			const doc = openDocument(piece);
			expect(doc.markdown()).toBe(piece);
			doc.editor.destroy();
		}
	);
});

/** Runs one change on each block in turn, checking the others and then the undo. */
function forEachBlock(
	md: string,
	change: (editor: Editor, index: number, markdown: () => string) => string[] | null
) {
	const doc = openDocument(md);
	for (let i = 0; i < blocksOf(md).length; i++) {
		const expected = change(doc.editor, i, doc.markdown);
		if (!expected) continue;
		expectInOrder(doc.markdown(), expected);
		while (doc.editor.can().undo()) doc.editor.commands.undo();
		expect(doc.markdown()).toBe(md);
	}
	doc.editor.destroy();
}

const action = (md: string, kind: BlockAction) => (editor: Editor, i: number) => {
	const expected = blocksOf(md);
	select(editor, i);
	if (runBlockAction(editor, kind) === null) return null;
	const [block] = expected.slice(i, i + 1);
	if (kind === "delete") expected.splice(i, 1);
	else if (kind === "duplicate") expected.splice(i, 0, block);
	else {
		expected.splice(i, 1);
		expected.splice(kind === "up" ? i - 1 : i + 1, 0, block);
	}
	return expected;
};

describe.each(editable)("changing one block: %s", (_, md) => {
	test.each(["up", "down", "duplicate", "delete"] as const)("%s leaves the text alone", (kind) => {
		forEachBlock(md, action(md, kind));
	});

	test("editing leaves the other blocks alone", () => {
		forEachBlock(md, (editor, i) => {
			const at = textStart(editor, i);
			const node = editor.state.doc.child(i);
			if (node.type.name === "rawBlock") {
				const src = `${node.attrs.src}\n<!-- EDITED -->`;
				editor.view.dispatch(editor.state.tr.setNodeAttribute(blockStart(editor, i), "src", src));
			} else if (at !== null) editor.commands.insertContentAt(at, "EDITED ");
			else return null;
			expect(editor.state.doc.childCount).toBe(blocksOf(md).length);
			const others = blocksOf(md).filter((_, k) => k !== i);
			return others;
		});
	});

	test("splitting a block, then joining it again, leaves the others alone", () => {
		forEachBlock(md, (editor, i, markdown) => {
			const at = textStart(editor, i);
			if (
				at === null ||
				!editor
					.chain()
					.setTextSelection(at + 1)
					.splitBlock()
					.run()
			)
				return null;
			const others = blocksOf(md).filter((_, k) => k !== i);
			expectInOrder(markdown(), others);
			if (editor.state.doc.childCount > blocksOf(md).length) editor.commands.joinBackward();
			return others;
		});
	});

	test("merging two blocks leaves the others alone", () => {
		forEachBlock(md, (editor, i) => {
			const { doc } = editor.state;
			if (i === 0 || !doc.child(i).isTextblock || !doc.child(i - 1).isTextblock) return null;
			editor.commands.setTextSelection(blockStart(editor, i) + 1);
			if (!editor.commands.joinBackward()) return null;
			return blocksOf(md).filter((_, k) => k !== i && k !== i - 1);
		});
	});
});
