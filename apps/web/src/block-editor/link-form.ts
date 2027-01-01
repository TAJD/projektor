import type { Editor } from "@tiptap/core";
import { button, type Copy, el } from "./dom";
import { t } from "./messages";

/** Web and email addresses, and addresses without a scheme (paths and anchors). */
export function safeHref(value: string): string | null {
	const href = value.trim();
	if (!href) return null;
	// Browsers ignore control characters and spaces inside a scheme.
	// biome-ignore lint/suspicious/noControlCharactersInRegex: that is what is being removed.
	const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href.replace(/[\u0000- ]/g, ""))?.[1];
	return !scheme || /^(https?|mailto)$/i.test(scheme) ? href : null;
}

export function linkForm(editor: Editor, copy: Copy, trigger: HTMLButtonElement) {
	const form = el("form", "be-link-form", { novalidate: "" });
	form.hidden = true;
	const label = el("label", "be-link-label");
	const name = el("span");
	const input = el("input", "be-link-input", {
		type: "text",
		inputmode: "url",
		autocomplete: "off",
	});
	label.append(name, input);
	const apply = el("button", "be-button", { type: "submit" });
	const remove = button("be-button", () => {
		editor.chain().focus().extendMarkRange("link").unsetLink().run();
		close(false);
	});
	const cancel = button("be-button", () => close());
	const error = el("p", "be-link-error", { role: "alert" });
	form.append(label, apply, remove, cancel, error);
	let refused = false;
	copy.bind(() => {
		name.textContent = t("editor.linkAddress");
		apply.textContent = t("editor.linkApply");
		remove.textContent = t("editor.linkRemove");
		cancel.textContent = t("editor.cancel");
		error.textContent = refused ? t("editor.linkRefused") : "";
	});

	function open() {
		refused = false;
		error.textContent = "";
		input.value = editor.getAttributes("link").href ?? "";
		remove.hidden = !editor.isActive("link");
		form.hidden = false;
		trigger.setAttribute("aria-expanded", "true");
		input.focus();
	}

	function close(refocus = true) {
		form.hidden = true;
		trigger.setAttribute("aria-expanded", "false");
		if (refocus) editor.commands.focus();
	}

	form.addEventListener("submit", (event) => {
		event.preventDefault();
		const href = safeHref(input.value);
		refused = href === null;
		if (href === null) {
			error.textContent = t("editor.linkRefused");
			return;
		}
		const chain = editor.chain().focus();
		if (editor.state.selection.empty && !editor.isActive("link"))
			chain.insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] });
		else chain.extendMarkRange("link").setLink({ href });
		chain.run();
		close(false);
	});
	form.addEventListener("keydown", (event) => {
		if (event.key !== "Escape") return;
		event.preventDefault();
		close();
	});

	return { form, toggle: () => (form.hidden ? open() : close()) };
}
