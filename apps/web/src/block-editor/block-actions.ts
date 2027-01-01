import type { Editor } from "@tiptap/core";
import { NodeSelection, Selection, type Transaction } from "@tiptap/pm/state";

export type BlockAction = "up" | "down" | "duplicate" | "delete";

/** The top-level block the selection is in. */
export const currentBlock = (editor: Editor) =>
	Math.min(editor.state.selection.$from.index(0), editor.state.doc.childCount - 1);

export function blockStart(editor: Editor, index: number): number {
	let pos = 0;
	for (let i = 0; i < index; i++) pos += editor.state.doc.child(i).nodeSize;
	return pos;
}

function selectAt(tr: Transaction, pos: number) {
	const node = tr.doc.nodeAt(pos);
	tr.setSelection(
		node?.isAtom ? NodeSelection.create(tr.doc, pos) : Selection.near(tr.doc.resolve(pos + 1))
	);
}

/** Moves, duplicates or deletes the current block; returns its new index, or null if it can't. */
export function runBlockAction(editor: Editor, action: BlockAction): number | null {
	const { doc, tr } = editor.state;
	const index = currentBlock(editor);
	const node = doc.child(index);
	const start = blockStart(editor, index);
	const end = start + node.nodeSize;
	let to = index;
	if (action === "delete") {
		if (doc.childCount === 1) {
			tr.replaceWith(start, end, editor.schema.nodes.paragraph.create());
		} else tr.delete(start, end);
		to = Math.min(index, tr.doc.childCount - 1);
		let pos = 0;
		for (let i = 0; i < to; i++) pos += tr.doc.child(i).nodeSize;
		selectAt(tr, pos);
	} else if (action === "duplicate") {
		tr.insert(end, node);
		selectAt(tr, end);
		to = index + 1;
	} else {
		to = index + (action === "up" ? -1 : 1);
		if (to < 0 || to >= doc.childCount) return null;
		const other = doc.child(to).nodeSize;
		const pos = action === "up" ? start - other : start + other;
		// Keeps the caret where it was inside the block.
		const offset = editor.state.selection.from - start;
		const atom = editor.state.selection instanceof NodeSelection;
		tr.delete(start, end).insert(pos, node);
		if (atom || node.isAtom) selectAt(tr, pos);
		else tr.setSelection(Selection.near(tr.doc.resolve(pos + offset)));
	}
	editor.view.dispatch(tr.scrollIntoView());
	return to;
}
