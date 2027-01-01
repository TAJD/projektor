import { closeHistory } from "@tiptap/pm/history";
import { Fragment, type Node as PMNode, type ResolvedPos, Slice } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import { inCell } from "./table-editing";

/** Fits pasted Markdown, already read as blocks, around the caret. */
export function pastedSlice(blocks: PMNode[], text: string, $from: ResolvedPos): Slice {
	const { schema } = $from.doc.type;
	// A cell holds text only, even while empty.
	const inText = $from.parent.inlineContent && ($from.parent.content.size > 0 || inCell($from));
	const line = text.replace(/[\r\n]+$/, "");
	if (!/[\r\n]/.test(line)) {
		const only = blocks.length === 1 && blocks[0].type.name === "paragraph" ? blocks[0] : null;
		// A heading or list marker pasted into a sentence stays part of the sentence.
		if (!only && !inText) return new Slice(Fragment.from(blocks), 0, 0);
		const space = (pattern: RegExp) => {
			const found = pattern.exec(line)?.[0];
			return found ? [schema.text(found)] : [];
		};
		const inline = only
			? [...space(/^\s+/), ...only.content.content, ...space(/(?<=\S)\s+$/)]
			: [schema.text(line)];
		return new Slice(Fragment.from(schema.nodes.paragraph.create(null, inline)), 1, 1);
	}
	if (!inText) return new Slice(Fragment.from(blocks), 0, 0);
	// A paragraph at either end joins the text around the caret. Anything else needs an empty
	// one there, or a heading would pour into the sentence and stop being a heading.
	const joint = (block?: PMNode) =>
		block?.type.name === "paragraph" ? [] : [schema.nodes.paragraph.create()];
	const content = [...joint(blocks[0]), ...blocks, ...joint(blocks.at(-1))];
	return new Slice(Fragment.from(content), 1, 1);
}

/** Gives a paste its own undo step, apart from the typing around it. */
export function isolatePaste(view: EditorView): boolean {
	view.dispatch(closeHistory(view.state.tr));
	queueMicrotask(() => {
		if (!view.isDestroyed) view.dispatch(closeHistory(view.state.tr));
	});
	return false;
}
