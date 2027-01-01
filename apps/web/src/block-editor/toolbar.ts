import type { Editor } from "@tiptap/core";
import { altForm } from "./alt-form";
import { blockMenu, tableMenu } from "./block-menu";
import { button, type Copy, el, focusText } from "./dom";
import { linkForm } from "./link-form";
import { type EditorMessageKey, t } from "./messages";
import { inCell } from "./table-editing";

const MARKS: [mark: string, face: string, name: EditorMessageKey][] = [
	["bold", "B", "editor.bold"],
	["italic", "I", "editor.italic"],
	["code", "<>", "editor.code"],
];

export function toolbar(editor: Editor, copy: Copy, announce: (message: string) => void) {
	const bar = el("div", "be-toolbar", { role: "toolbar" });
	copy.bind(() => bar.setAttribute("aria-label", t("editor.toolbar")));

	const marks = MARKS.map(([mark, face, name]) => {
		const node = button(`be-button be-${mark}`, () => {
			if (node.getAttribute("aria-disabled") === "true") return;
			focusText(editor);
			editor.commands.toggleMark(mark);
		});
		node.textContent = face;
		copy.bind(() => node.setAttribute("aria-label", t(name)));
		return { mark, node };
	});

	const linkButton = button("be-button", () => {
		if (linkButton.getAttribute("aria-disabled") !== "true") link.toggle();
	});
	linkButton.setAttribute("aria-expanded", "false");
	copy.bind(() => {
		linkButton.textContent = t("editor.link");
	});
	const link = linkForm(editor, copy, linkButton);
	const blocks = blockMenu(editor, copy, announce);

	const table = tableMenu(editor, copy, announce);

	const alt = altForm(editor, copy);

	// The last two come and go, so the others keep their places.
	const buttons = [
		...marks.map((m) => m.node),
		linkButton,
		blocks.trigger,
		table.trigger,
		alt.trigger,
	];
	const shown = () => buttons.filter((node) => !node.hidden);
	// One tab stop; the arrow keys move within it.
	let current = 0;
	const rove = (to: number) => {
		current = (to + shown().length) % shown().length;
		for (const node of buttons) node.tabIndex = node === shown()[current] ? 0 : -1;
	};
	rove(0);
	for (const node of buttons) node.addEventListener("focus", () => rove(shown().indexOf(node)));
	bar.addEventListener("keydown", (event) => {
		if (!buttons.includes(event.target as HTMLButtonElement)) return;
		const to = {
			ArrowRight: current + 1,
			ArrowLeft: current - 1,
			Home: 0,
			End: shown().length - 1,
		}[event.key];
		if (to !== undefined) {
			rove(to);
			shown()[current].focus();
		} else if (event.key === "Escape") focusText(editor);
		else return;
		event.preventDefault();
	});
	bar.append(...buttons, blocks.menu, table.menu);

	const refresh = () => {
		const inText = editor.state.selection.$from.parent.inlineContent;
		const inCode = editor.isActive("codeBlock");
		for (const { mark, node } of marks) {
			node.setAttribute("aria-pressed", String(editor.isActive(mark)));
			node.setAttribute("aria-disabled", String(!inText || inCode));
		}
		linkButton.setAttribute("aria-pressed", String(editor.isActive("link")));
		linkButton.setAttribute("aria-disabled", String(!inText || inCode));
		const stop = shown()[current];
		table.trigger.hidden = !inCell(editor.state.selection.$from);
		if (table.trigger.hidden) table.close(false);
		alt.refresh();
		rove(Math.max(0, shown().indexOf(stop)));
	};
	editor.on("transaction", refresh);
	refresh();

	return {
		bar,
		forms: [link.form, alt.form],
		focus: () => shown()[current].focus(),
		destroy: () => {
			blocks.destroy();
			table.destroy();
		},
	};
}
