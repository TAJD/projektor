import type { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { button, type Copy, el, focusText } from "./dom";
import { t } from "./messages";

/** One line, and nothing that would escape the bracket that closes it in Markdown. */
export const cleanAlt = (text: string) => text.replace(/\s+/g, " ").trim().replace(/\\+$/, "");

/** The button and form for a selected image's description. */
export function altForm(editor: Editor, copy: Copy) {
	const form = el("form", "be-link-form");
	form.hidden = true;
	const label = el("label", "be-link-label");
	const name = el("span");
	const input = el("input", "be-link-input", { type: "text", autocomplete: "off" });
	label.append(name, input);
	const apply = el("button", "be-button", { type: "submit" });
	const cancel = button("be-button", () => close());
	form.append(label, apply, cancel);

	const image = () => {
		const { selection } = editor.state;
		return selection instanceof NodeSelection && selection.node.type.name === "image"
			? selection.node
			: null;
	};
	const trigger = button("be-button", () => (form.hidden ? open() : close()));
	trigger.setAttribute("aria-expanded", "false");
	copy.bind(() => {
		name.textContent = t("editor.imageDescription");
		trigger.textContent = t("editor.imageDescription");
		apply.textContent = t("editor.linkApply");
		cancel.textContent = t("editor.cancel");
	});

	function open() {
		input.value = image()?.attrs.alt ?? "";
		show(true);
		input.focus();
	}
	function show(shown: boolean) {
		form.hidden = !shown;
		trigger.setAttribute("aria-expanded", String(shown));
	}
	function close() {
		show(false);
		focusText(editor);
	}

	form.addEventListener("submit", (event) => {
		event.preventDefault();
		const pos = editor.state.selection.from;
		editor
			.chain()
			.updateAttributes("image", { alt: cleanAlt(input.value) })
			.setNodeSelection(pos)
			.run();
		close();
	});
	form.addEventListener("keydown", (event) => {
		if (event.key !== "Escape") return;
		event.preventDefault();
		close();
	});

	return {
		form,
		trigger,
		refresh: () => {
			trigger.hidden = !image();
			if (trigger.hidden) show(false);
		},
	};
}
