import type { Editor } from "@tiptap/core";
import { type MenuAction, markTarget, performBlockAction } from "./block-actions-ui";
import { button, type Copy, el } from "./dom";
import { type EditorMessageKey, t } from "./messages";

const ACTIONS: [MenuAction, EditorMessageKey][] = [
	["up", "editor.moveUp"],
	["down", "editor.moveDown"],
	["duplicate", "editor.duplicate"],
	["addBelow", "editor.addBelow"],
	["delete", "editor.delete"],
];

/** The toolbar's "Block" button and its menu. */
export function blockMenu(editor: Editor, copy: Copy, announce: (message: string) => void) {
	const trigger = button("be-button", () => (menu.hidden ? open() : close()));
	trigger.setAttribute("aria-haspopup", "menu");
	trigger.setAttribute("aria-expanded", "false");
	const menu = el("div", "be-menu be-block-menu", { role: "menu" });
	menu.hidden = true;

	const items = ACTIONS.map(([action, key]) => {
		const item = button("be-menu-item", () => {
			close();
			performBlockAction(editor, action, announce);
		});
		item.setAttribute("role", "menuitem");
		item.tabIndex = -1;
		copy.bind(() => {
			item.textContent = t(key);
		});
		return item;
	});
	menu.append(...items);
	copy.bind(() => {
		trigger.textContent = t("editor.block");
		trigger.setAttribute("aria-label", t("editor.blockActions"));
		menu.setAttribute("aria-label", t("editor.blockActions"));
	});

	const outside = (event: Event) => {
		const target = event.target as Node;
		if (!menu.contains(target) && target !== trigger) close(false);
	};

	function open() {
		menu.hidden = false;
		trigger.setAttribute("aria-expanded", "true");
		markTarget(editor, true);
		document.addEventListener("pointerdown", outside, true);
		items[0].focus();
	}

	function close(refocus = true) {
		if (menu.hidden) return;
		menu.hidden = true;
		trigger.setAttribute("aria-expanded", "false");
		markTarget(editor, false);
		document.removeEventListener("pointerdown", outside, true);
		if (refocus) trigger.focus();
	}

	menu.addEventListener("keydown", (event) => {
		const at = items.indexOf(event.target as HTMLButtonElement);
		const to = {
			ArrowDown: (at + 1) % items.length,
			ArrowUp: (at + items.length - 1) % items.length,
			Home: 0,
			End: items.length - 1,
		}[event.key];
		if (to !== undefined) items[to].focus();
		else if (event.key === "Escape") close();
		else if (event.key === "Tab") return close();
		else return;
		event.preventDefault();
		event.stopPropagation();
	});

	return {
		trigger,
		menu,
		destroy: () => document.removeEventListener("pointerdown", outside, true),
	};
}
