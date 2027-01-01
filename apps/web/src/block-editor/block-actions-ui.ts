import { type Editor, Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { type BlockAction, blockStart, currentBlock, runBlockAction } from "./block-actions";
import { t } from "./messages";

export type MenuAction = BlockAction | "addBelow";

/** Runs a block action and says what happened. */
export function performBlockAction(
	editor: Editor,
	action: MenuAction,
	announce: (message: string) => void
) {
	if (action === "addBelow") {
		const index = currentBlock(editor);
		const end = blockStart(editor, index) + editor.state.doc.child(index).nodeSize;
		editor
			.chain()
			.insertContentAt(end, { type: "paragraph" })
			.setTextSelection(end + 1)
			.scrollIntoView()
			.run();
		editor.view.focus();
		return;
	}
	const index = runBlockAction(editor, action);
	if (action === "delete") announce(t("editor.deleted"));
	else if (action === "duplicate") announce(t("editor.duplicated"));
	else if (index === null) announce(t(action === "up" ? "editor.atTop" : "editor.atBottom"));
	else {
		const position = index + 1;
		announce(t("editor.moved", { position, count: editor.state.doc.childCount }));
	}
}

const targetKey = new PluginKey<boolean>("blockTarget");

/** Outlines the block the menu will act on. */
export const markTarget = (editor: Editor, on: boolean) =>
	editor.view.dispatch(editor.state.tr.setMeta(targetKey, on));

export const blockKeys = (options: {
	announce: (message: string) => void;
	focusToolbar: () => void;
}) =>
	Extension.create({
		name: "blockKeys",
		// Ahead of the list keymaps, which also use Alt+Shift+arrows.
		priority: 200,
		addKeyboardShortcuts() {
			const move = (action: BlockAction) => () => {
				performBlockAction(this.editor, action, options.announce);
				return true;
			};
			return {
				"Alt-Shift-ArrowUp": move("up"),
				"Alt-Shift-ArrowDown": move("down"),
				"Alt-F10": () => {
					options.focusToolbar();
					return true;
				},
			};
		},
		addProseMirrorPlugins() {
			const { editor } = this;
			return [
				new Plugin<boolean>({
					key: targetKey,
					state: {
						init: () => false,
						apply: (tr, on) => tr.getMeta(targetKey) ?? on,
					},
					props: {
						decorations(state) {
							if (!targetKey.getState(state)) return null;
							const index = currentBlock(editor);
							const from = blockStart(editor, index);
							const to = from + state.doc.child(index).nodeSize;
							return DecorationSet.create(state.doc, [
								Decoration.node(from, to, { class: "be-target" }),
							]);
						},
					},
				}),
			];
		},
	});
