import type { Editor } from "@tiptap/core";
import { blockMenu } from "./block-menu";
import { button, type Copy, el } from "./dom";
import { linkForm } from "./link-form";
import { type EditorMessageKey, t } from "./messages";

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
			if (node.getAttribute("aria-disabled") !== "true")
				editor.chain().focus().toggleMark(mark).run();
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

	const buttons = [...marks.map((m) => m.node), linkButton, blocks.trigger];
	// One tab stop; the arrow keys move within it.
	let current = 0;
	const rove = (to: number) => {
		current = (to + buttons.length) % buttons.length;
		buttons.forEach((node, i) => {
			node.tabIndex = i === current ? 0 : -1;
		});
	};
	rove(0);
	buttons.forEach((node, i) => {
		node.addEventListener("focus", () => rove(i));
	});
	bar.addEventListener("keydown", (event) => {
		if (!buttons.includes(event.target as HTMLButtonElement)) return;
		const to = {
			ArrowRight: current + 1,
			ArrowLeft: current - 1,
			Home: 0,
			End: buttons.length - 1,
		}[event.key];
		if (to !== undefined) {
			rove(to);
			buttons[current].focus();
		} else if (event.key === "Escape") editor.commands.focus();
		else return;
		event.preventDefault();
	});
	bar.append(...buttons, blocks.menu);

	const refresh = () => {
		const inText = editor.state.selection.$from.parent.inlineContent;
		const inCode = editor.isActive("codeBlock");
		for (const { mark, node } of marks) {
			node.setAttribute("aria-pressed", String(editor.isActive(mark)));
			node.setAttribute("aria-disabled", String(!inText || inCode));
		}
		linkButton.setAttribute("aria-pressed", String(editor.isActive("link")));
		linkButton.setAttribute("aria-disabled", String(!inText || inCode));
	};
	editor.on("transaction", refresh);
	refresh();

	return {
		bar,
		linkForm: link.form,
		focus: () => buttons[current].focus(),
		destroy: blocks.destroy,
	};
}
