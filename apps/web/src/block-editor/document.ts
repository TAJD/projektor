import { Editor, type EditorOptions, type Extensions } from "@tiptap/core";
import { Selection } from "@tiptap/pm/state";
import { contentExtensions } from "./schema";
import { PageSource } from "./source";

interface Options extends Partial<EditorOptions> {
	schema?: Parameters<typeof contentExtensions>[0];
	extra?: Extensions;
}

export function openDocument(markdown: string, { schema, extra = [], ...options }: Options = {}) {
	const editor = new Editor({
		...options,
		extensions: [...contentExtensions(schema), ...extra],
	});
	const source = new PageSource(editor.schema, markdown);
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
