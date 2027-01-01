import type { Editor } from "@tiptap/core";
import { type MenuAction, markTarget, performBlockAction } from "./block-actions-ui";
import { button, type Copy, el } from "./dom";
import { type EditorMessageKey, t } from "./messages";
import { canRunTableAction, runTableAction, type TableAction } from "./table-editing";

const ACTIONS: [MenuAction, EditorMessageKey][] = [
	["up", "editor.moveUp"],
	["down", "editor.moveDown"],
	["duplicate", "editor.duplicate"],
	["addBelow", "editor.addBelow"],
	["delete", "editor.delete"],
];

const TABLE_ACTIONS: TableAction[] = [
	"rowAbove",
	"rowBelow",
	"columnLeft",
	"columnRight",
	"deleteRow",
	"deleteColumn",
	"alignLeft",
	"alignCenter",
	"alignRight",
];

interface MenuSpec {
	face: EditorMessageKey;
	name: EditorMessageKey;
	items: { label: EditorMessageKey; run: () => void; can?: () => boolean }[];
	/** Called as the menu opens and closes. */
	mark?: (open: boolean) => void;
}

/** A toolbar button and its menu. */
function menuButton(copy: Copy, spec: MenuSpec) {
	const trigger = button("be-button", () => (menu.hidden ? open() : close()));
	trigger.setAttribute("aria-haspopup", "menu");
	trigger.setAttribute("aria-expanded", "false");
	const menu = el("div", "be-menu be-block-menu", { role: "menu" });
	menu.hidden = true;

	const items = spec.items.map(({ label, run }) => {
		const item = button("be-menu-item", () => {
			if (item.getAttribute("aria-disabled") === "true") return;
			close();
			run();
		});
		item.setAttribute("role", "menuitem");
		item.tabIndex = -1;
		copy.bind(() => {
			item.textContent = t(label);
		});
		return item;
	});
	menu.append(...items);
	copy.bind(() => {
		trigger.textContent = t(spec.face);
		trigger.setAttribute("aria-label", t(spec.name));
		menu.setAttribute("aria-label", t(spec.name));
	});

	const outside = (event: Event) => {
		const target = event.target as Node;
		if (!menu.contains(target) && target !== trigger) close(false);
	};

	function open() {
		spec.items.forEach(({ can }, i) => {
			if (can) items[i].setAttribute("aria-disabled", String(!can()));
		});
		menu.hidden = false;
		trigger.setAttribute("aria-expanded", "true");
		spec.mark?.(true);
		document.addEventListener("pointerdown", outside, true);
		items.find((item) => item.getAttribute("aria-disabled") !== "true")?.focus();
	}

	function close(refocus = true) {
		if (menu.hidden) return;
		menu.hidden = true;
		trigger.setAttribute("aria-expanded", "false");
		spec.mark?.(false);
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
		close,
		destroy: () => document.removeEventListener("pointerdown", outside, true),
	};
}

export const blockMenu = (editor: Editor, copy: Copy, announce: (message: string) => void) =>
	menuButton(copy, {
		face: "editor.block",
		name: "editor.blockActions",
		items: ACTIONS.map(([action, label]) => ({
			label,
			run: () => performBlockAction(editor, action, announce),
		})),
		mark: (open) => markTarget(editor, open),
	});

/** The menu shown while the caret is in a table. */
export const tableMenu = (editor: Editor, copy: Copy, announce: (message: string) => void) =>
	menuButton(copy, {
		face: "editor.table",
		name: "editor.tableActions",
		items: TABLE_ACTIONS.map((action) => ({
			label: `editor.${action}`,
			run: () => runTableAction(editor, action, announce),
			can: () => canRunTableAction(editor, action),
		})),
	});
