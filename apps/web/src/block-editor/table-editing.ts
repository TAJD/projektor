import { type Editor, Extension } from "@tiptap/core";
import type { Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import { Plugin, Selection } from "@tiptap/pm/state";
import { selectedRect } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";
import { type EditorMessageKey, t } from "./messages";

type Announce = (message: string) => void;

export const inCell = ($pos: ResolvedPos) =>
	$pos.depth > 1 && /cell/.test($pos.node(-1).type.spec.tableRole ?? "");

export type TableAction =
	| "rowAbove"
	| "rowBelow"
	| "columnLeft"
	| "columnRight"
	| "deleteRow"
	| "deleteColumn"
	| "alignLeft"
	| "alignCenter"
	| "alignRight";

const DONE: Record<TableAction, EditorMessageKey> = {
	rowAbove: "editor.rowAdded",
	rowBelow: "editor.rowAdded",
	columnLeft: "editor.columnAdded",
	columnRight: "editor.columnAdded",
	deleteRow: "editor.rowDeleted",
	deleteColumn: "editor.columnDeleted",
	alignLeft: "editor.alignedLeft",
	alignCenter: "editor.alignedCenter",
	alignRight: "editor.alignedRight",
};

/** Whether the action applies where the caret is. The header row stays. */
export function canRunTableAction(editor: Editor, action: TableAction): boolean {
	const rect = selectedRect(editor.state);
	if (action === "rowAbove" || action === "deleteRow") return rect.top > 0;
	if (action === "deleteColumn") return rect.right - rect.left < rect.map.width;
	return true;
}

function align(editor: Editor, value: string) {
	const { map, table, tableStart, left, right } = selectedRect(editor.state);
	const tr = editor.state.tr;
	for (let r = 0; r < map.height; r++) {
		for (let c = left; c < right; c++) {
			const pos = map.map[r * map.width + c];
			tr.setNodeMarkup(tableStart + pos, undefined, {
				...table.nodeAt(pos)?.attrs,
				align: value,
			});
		}
	}
	editor.view.dispatch(tr);
}

export function runTableAction(editor: Editor, action: TableAction, announce: Announce) {
	if (!canRunTableAction(editor, action)) return;
	const { commands } = editor;
	const run = {
		rowAbove: () => commands.addRowBefore(),
		rowBelow: () => commands.addRowAfter(),
		columnLeft: () => commands.addColumnBefore(),
		columnRight: () => commands.addColumnAfter(),
		deleteRow: () => commands.deleteRow(),
		deleteColumn: () => commands.deleteColumn(),
		alignLeft: () => align(editor, "left"),
		alignCenter: () => align(editor, "center"),
		alignRight: () => align(editor, "right"),
	}[action];
	run();
	// Not commands.focus(): that waits a frame, and a key pressed meanwhile is lost.
	editor.view.focus();
	editor.commands.scrollIntoView();
	announce(t(DONE[action]));
}

/** Puts the caret in the block before or after the table, making one if it can't hold it. */
function leave(editor: Editor, direction: -1 | 1): boolean {
	const { state, view } = editor;
	const { $from } = state.selection;
	const start = $from.before(1);
	const end = $from.after(1);
	const $edge = state.doc.resolve(direction < 0 ? start : end);
	const neighbour: PMNode | null = direction < 0 ? $edge.nodeBefore : $edge.nodeAfter;
	const tr = state.tr;
	if (!neighbour?.isTextblock) tr.insert($edge.pos, state.schema.nodes.paragraph.create());
	// Just inside the neighbour, at the end that faces the table.
	const at = direction < 0 ? $edge.pos + (neighbour?.isTextblock ? -1 : 1) : $edge.pos + 1;
	view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(at))).scrollIntoView());
	return true;
}

/** Enter goes down a column, and out of the table from the last row. */
function enter(editor: Editor): boolean {
	const { map, table, tableStart, left, bottom } = selectedRect(editor.state);
	if (bottom === map.height) return leave(editor, 1);
	const pos = map.map[bottom * map.width + left];
	const cell = table.nodeAt(pos) as PMNode;
	return editor.commands.setTextSelection(tableStart + pos + cell.nodeSize - 2);
}

/** Scrolls a wide table's own box until the whole of the caret's cell shows. */
function showCell(view: EditorView) {
	const { $from } = view.state.selection;
	if (!inCell($from)) return;
	const cell = view.nodeDOM($from.before(-1)) as HTMLElement;
	const box = cell.closest(".tableWrapper");
	if (!box) return;
	const own = cell.getBoundingClientRect();
	const frame = box.getBoundingClientRect();
	// A cell wider than the box is left to the caret.
	if (own.width > frame.width) return;
	box.scrollLeft += Math.max(0, own.right - frame.right) + Math.min(0, own.left - frame.left);
}

export const tableControls = (announce: Announce) =>
	Extension.create({
		name: "tableControls",
		// Ahead of the table's own Tab, which this wraps to say when a row was added.
		priority: 150,
		addKeyboardShortcuts() {
			const { editor } = this;
			const within = (run: () => boolean) => () => inCell(editor.state.selection.$from) && run();
			/** From the first or last row only, and only where the caret has nowhere to go. */
			const arrow = (direction: -1 | 1) =>
				within(() => {
					const { map, top, bottom } = selectedRect(editor.state);
					const edge = direction < 0 ? top === 0 : bottom === map.height;
					if (!edge || !editor.view.endOfTextblock(direction < 0 ? "up" : "down")) return false;
					const { $from } = editor.state.selection;
					const $edge = editor.state.doc.resolve(direction < 0 ? $from.before(1) : $from.after(1));
					const neighbour = direction < 0 ? $edge.nodeBefore : $edge.nodeAfter;
					return !neighbour?.isTextblock && leave(editor, direction);
				});
			return {
				Enter: within(() => enter(editor)),
				Tab: within(() => {
					if (editor.commands.goToNextCell()) return true;
					editor.chain().addRowAfter().goToNextCell().run();
					announce(t("editor.rowAdded"));
					return true;
				}),
				// In the first cell it stays put: leaving the editor is Escape, then Tab.
				"Shift-Tab": within(() => {
					editor.commands.goToPreviousCell();
					return true;
				}),
				ArrowUp: arrow(-1),
				ArrowDown: arrow(1),
			};
		},
		addProseMirrorPlugins: () => [
			new Plugin({
				view: () => ({
					update: (view, before) => {
						if (!view.state.selection.eq(before.selection)) showCell(view);
					},
				}),
			}),
		],
	});
