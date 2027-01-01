import { Extension } from "@tiptap/core";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import { type EditorState, Plugin, type Transaction } from "@tiptap/pm/state";

/** One header row, and one alignment per column: all a Markdown table can hold. */
function normalize(state: EditorState): Transaction | null {
	const { tableCell, tableHeader } = state.schema.nodes;
	const tr = state.tr;
	state.doc.forEach((table, start) => {
		if (table.type.name !== "table") return;
		const header = table.child(0);
		table.forEach((row, rowAt, r) => {
			row.forEach((cell, cellAt, c) => {
				const type = r === 0 ? tableHeader : tableCell;
				const align = c < header.childCount ? header.child(c).attrs.align : null;
				const { colspan, rowspan } = cell.attrs;
				if (cell.type === type && cell.attrs.align === align && colspan === 1 && rowspan === 1)
					return;
				tr.setNodeMarkup(start + rowAt + cellAt + 2, type, { align });
			});
		});
	});
	return tr.docChanged ? tr : null;
}

/** The source line a row was opened from: see tableMarkdown. */
const Row = TableRow.extend({
	addAttributes: () => ({ line: { default: null, rendered: false } }),
});

const cell = { content: "paragraph" };

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"' };

/** `<code>` in a cell, read with Markdown's escapes, as the reader's renderer does. */
const HtmlCode = Extension.create({
	name: "htmlCode",
	markdownTokenName: "htmlCode",
	markdownTokenizer: {
		name: "htmlCode",
		level: "inline",
		start: (src: string) => src.indexOf("<code>"),
		tokenize: (src: string) => {
			const m = /^<code>([^<]*)<\/code>/.exec(src);
			if (!m) return undefined;
			const text = m[1].replace(
				/\\([!-/:-@[-`{-~])|&(lt|gt|amp|quot);/g,
				(_all, char, entity) => char ?? ENTITIES[entity]
			);
			return { type: "htmlCode", raw: m[0], text };
		},
	},
	parseMarkdown: (token, helpers) =>
		helpers.applyMark("code", [{ type: "text", text: token.text }]),
});

export const tableExtensions = () => [
	HtmlCode,
	// Its own group: Markdown has no tables inside a quote or list that we can keep row by row.
	Table.extend({
		group: "table",
		// Reading is Marked's own, so that it matches what readers see.
		markdownTokenizer: null as never,
		addProseMirrorPlugins() {
			return [
				...(this.parent?.() ?? []),
				new Plugin({
					appendTransaction: (transactions, _before, state) =>
						transactions.some((tr) => tr.docChanged) ? normalize(state) : null,
				}),
			];
		},
	}),
	Row,
	TableHeader.extend(cell),
	TableCell.extend(cell),
];
