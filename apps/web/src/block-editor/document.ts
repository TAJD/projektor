import { Editor, type EditorOptions, type Extensions } from "@tiptap/core";
import type { Slice } from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";
import { isolatePaste, pastedSlice } from "./paste";
import { contentExtensions } from "./schema";
import { PageSource } from "./source";
import { inCell } from "./table-editing";
import { fitCell } from "./table-paste";

interface Options extends Partial<EditorOptions> {
	schema?: Parameters<typeof contentExtensions>[0];
	extra?: Extensions;
}

export function openDocument(markdown: string, { schema, extra = [], ...options }: Options = {}) {
	let source: PageSource;
	const editor: Editor = new Editor({
		...options,
		extensions: [...contentExtensions(schema), ...extra],
		// Pasted Markdown is read below; these would reformat text pasted as plain.
		enablePasteRules: false,
		editorProps: {
			...options.editorProps,
			handlePaste: isolatePaste,
			transformPasted: (slice, view) => fitCell(slice, view),
			clipboardTextParser: (text, $from, plain) => {
				// Several lines stay in their cell as typed.
				const literal =
					plain ||
					$from.marks().some((mark) => mark.type.name === "code") ||
					(inCell($from) && /\n/.test(text.trim()));
				const blocks = literal ? [] : source.blocksFrom(editor.schema, text);
				// Nothing returned leaves the text to be pasted as it is.
				return (blocks.length ? pastedSlice(blocks, text, $from) : undefined) as Slice;
			},
		},
	});
	source = new PageSource(editor.schema, markdown);
	editor
		.chain()
		.setMeta("addToHistory", false)
		.setContent(source.json, { emitUpdate: false })
		// setContent leaves the caret at the end; a page is read from the top.
		.command(({ tr }) => {
			tr.setSelection(Selection.atStart(tr.doc));
			return true;
		})
		.run();
	return { editor, markdown: () => source.toMarkdown(editor.state.doc) };
}
