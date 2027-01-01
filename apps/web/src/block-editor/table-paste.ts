import { Fragment, type Node as PMNode, Slice } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import { inCell } from "./table-editing";

const BLOCKS =
	"address,article,blockquote,div,dl,dd,dt,h1,h2,h3,h4,h5,h6,li,ol,p,pre,section,table,tbody,tfoot,thead,tr,ul";

/** Replaces the blocks inside an element with their content, on lines of its own. */
function flatten(element: Element) {
	for (const block of [...element.querySelectorAll(BLOCKS)].reverse()) {
		if (block.previousSibling?.textContent?.trim())
			block.before(element.ownerDocument.createElement("br"));
		if (block.nextSibling?.textContent?.trim())
			block.after(element.ownerDocument.createElement("br"));
		// Neighbouring cells of a table inside the cell stay apart.
		for (const cell of block.querySelectorAll("td, th")) cell.replaceWith(...cell.childNodes, " ");
		block.replaceWith(...block.childNodes);
	}
}

/** Gives every merged cell's place a cell of its own. The content stays in the first. */
function splitMerged(table: HTMLTableElement) {
	const doc = table.ownerDocument;
	const grid: HTMLTableCellElement[][] = [...table.rows].map(() => []);
	[...table.rows].forEach((row, r) => {
		let c = 0;
		for (const cell of [...row.cells]) {
			while (grid[r][c]) c++;
			for (let down = 0; down < cell.rowSpan && r + down < grid.length; down++) {
				for (let across = 0; across < cell.colSpan; across++) {
					grid[r + down][c + across] = down || across ? doc.createElement("td") : cell;
				}
			}
			cell.removeAttribute("colspan");
			cell.removeAttribute("rowspan");
		}
	});
	const width = Math.max(0, ...grid.map((cells) => cells.length));
	[...table.rows].forEach((row, r) => {
		row.replaceChildren(
			...Array.from({ length: width }, (_, c) => grid[r][c] ?? doc.createElement("td"))
		);
	});
}

/** Reshapes pasted HTML tables into what a Markdown table can hold, losing no text. */
export function fitTables(html: string): string {
	const { body } = new DOMParser().parseFromString(html, "text/html");
	const tables = [...body.querySelectorAll("table")].filter(
		(t) => !t.parentElement?.closest("table")
	);
	for (const table of tables) {
		if (table.caption) {
			const title = body.ownerDocument.createElement("p");
			title.append(...table.caption.childNodes);
			table.caption.remove();
			table.before(title);
		}
		for (const cell of table.querySelectorAll("td, th")) {
			if (cell.closest("table") === table) flatten(cell);
		}
		splitMerged(table);
	}
	return body.innerHTML;
}

/** A block's text as the inline content of one cell. */
function cellLines(node: PMNode): PMNode[][] {
	const { schema } = node.type;
	if (node.type.name === "rawBlock")
		return (node.attrs.src as string).split("\n").map((line) => (line ? [schema.text(line)] : []));
	if (node.type.name === "codeBlock")
		return node.textContent.split("\n").map((line) => (line ? [schema.text(line)] : []));
	if (node.isTextblock) {
		const inline = node.content.content.map((child) =>
			child.type.name === "softBreak" ? schema.text(" ") : child
		);
		return [inline];
	}
	return node.content.content.flatMap(cellLines);
}

/** Text with several lines pasted into a cell stays in that cell. */
export function fitCell(slice: Slice, view: EditorView): Slice {
	const first = slice.content.firstChild;
	const cells =
		slice.content.childCount === 1 && /table|row/.test(first?.type.spec.tableRole ?? "");
	// Inline content and copied cells are already the right shape.
	if (!first || first.isInline || cells || !inCell(view.state.selection.$from)) return slice;
	const { schema } = view.state;
	const inline = slice.content.content
		.flatMap(cellLines)
		.flatMap((line, i) => (i ? [schema.nodes.hardBreak.create(), ...line] : line));
	return new Slice(Fragment.from(schema.nodes.paragraph.create(null, inline)), 1, 1);
}
