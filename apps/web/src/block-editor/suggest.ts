import { shift, size } from "@floating-ui/dom";
import { type Editor, Extension, type Range } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import { Suggestion, type SuggestionProps } from "@tiptap/suggestion";
import { localeLower } from "../utils/locale-text";
import { BLOCK_MENU } from "../utils/markdown";
import { button, type Copy, el } from "./dom";
import { type EditorMessageKey, en, t } from "./messages";
import type { PageRef } from "./raw-view";
import { inCell } from "./table-editing";

interface MenuItem {
	label: string;
	hint?: string;
	run: (editor: Editor, range: Range) => void;
}

type Chain = ReturnType<Editor["chain"]>;

const raw = (src: string) => ({ type: "rawBlock", attrs: { src } });

const BLOCKS: [EditorMessageKey, (chain: Chain) => Chain, number?][] = [
	["editor.text", (c) => c.setParagraph()],
	["editor.heading", (c) => c.setHeading({ level: 1 }), 1],
	["editor.heading", (c) => c.setHeading({ level: 2 }), 2],
	["editor.heading", (c) => c.setHeading({ level: 3 }), 3],
	["editor.bulletList", (c) => c.toggleBulletList()],
	["editor.numberedList", (c) => c.toggleOrderedList()],
	["editor.checklist", (c) => c.toggleTaskList()],
	["editor.quote", (c) => c.toggleBlockquote()],
	["editor.codeBlock", (c) => c.toggleCodeBlock()],
	["editor.divider", (c) => c.setHorizontalRule()],
	["editor.table", (c) => c.insertTable({ rows: 2, cols: 2, withHeaderRow: true })],
	...Object.values(BLOCK_MENU).map(
		({ label, markdown }): [EditorMessageKey, (chain: Chain) => Chain] => [
			label,
			(c) => c.insertContent(raw(markdown)),
		]
	),
];

function blockItems(query: string, pickFile?: () => void): MenuItem[] {
	const wanted = localeLower(query);
	const blocks: typeof BLOCKS = pickFile ? [...BLOCKS, ["editor.file", (c) => c]] : BLOCKS;
	return blocks.flatMap(([key, apply, level]) => {
		const label = t(key, { level: level ?? 0 });
		// The English name finds the block in any language.
		const english = en[key].toLowerCase();
		if (!localeLower(label).includes(wanted) && !english.includes(query.toLowerCase())) return [];
		return [
			{
				label,
				run: (editor: Editor, range: Range) => {
					apply(editor.chain().focus().deleteRange(range)).run();
					if (key === "editor.file") pickFile?.();
				},
			},
		];
	});
}

function pageItems(pages: PageRef[], query: string): MenuItem[] {
	const wanted = localeLower(query);
	return pages
		.filter((page) => localeLower(page.title).includes(wanted))
		.slice(0, 8)
		.map((page) => ({
			label: page.title,
			hint: page.slug,
			run: (editor, range) =>
				editor
					.chain()
					.focus()
					.insertContentAt(range, { type: "wikilink", attrs: { title: page.title } })
					.run(),
		}));
}

/** Scrolls the menu alone: scrollIntoView would also move the page, even before it is placed. */
function scrollWithin(menu: HTMLElement, item: Element | undefined) {
	// Nothing to show while the list is still loading.
	if (!(item instanceof HTMLElement)) return;
	const below = item.offsetTop + item.offsetHeight - menu.clientHeight;
	if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop;
	else if (below > menu.scrollTop) menu.scrollTop = below;
}

let menus = 0;

/** The popup for "/" and "[[". The caret stays in the text; the menu follows it. */
function popup(name: EditorMessageKey, copy: Copy) {
	const id = `be-menu-${++menus}`;
	let box: HTMLElement | null = null;
	let cleanup: (() => void)[] = [];
	let props: SuggestionProps<MenuItem>;
	let active = 0;

	const draw = () => {
		if (!box) return;
		const dom = props.editor.view.dom;
		box.replaceChildren(
			...props.items.map((item, i) => {
				const option = button("be-menu-item", () => props.command(item));
				option.id = `${id}-${i}`;
				option.tabIndex = -1;
				option.setAttribute("role", "option");
				option.setAttribute("aria-selected", String(i === active));
				option.append(item.label);
				if (item.hint) {
					const hint = el("span", "be-menu-hint");
					hint.textContent = item.hint;
					option.append(" ", hint);
				}
				return option;
			})
		);
		if (!props.items.length && !props.loading) {
			const none = el("div", "be-menu-empty", { role: "option", "aria-disabled": "true" });
			none.textContent = t("editor.noMatches");
			box.append(none);
			dom.removeAttribute("aria-activedescendant");
			return;
		}
		dom.setAttribute("aria-activedescendant", `${id}-${active}`);
		scrollWithin(box, box.children[active]);
	};

	return {
		onStart: (next: SuggestionProps<MenuItem>) => {
			props = next;
			active = 0;
			box = el("div", "be-menu", { role: "listbox", id });
			const list = box;
			cleanup = [copy.bind(() => list.setAttribute("aria-label", t(name)))];
			next.editor.view.dom.setAttribute("aria-controls", id);
			draw();
			cleanup.push(next.mount(box));
		},
		onUpdate: (next: SuggestionProps<MenuItem>) => {
			// The plugin sends an empty list while it fetches the next one.
			if (next.loading) return;
			props = next;
			active = Math.min(active, Math.max(0, next.items.length - 1));
			draw();
		},
		onKeyDown: ({ event }: { event: KeyboardEvent }) => {
			const count = props.items.length;
			if (!count || !box) return false;
			if (event.key === "ArrowDown") active = (active + 1) % count;
			else if (event.key === "ArrowUp") active = (active + count - 1) % count;
			else if (event.key === "Enter" || (event.key === "Tab" && !event.shiftKey)) {
				props.command(props.items[active]);
				return true;
			} else return false;
			draw();
			return true;
		},
		onExit: () => {
			for (const stop of cleanup) stop();
			cleanup = [];
			box = null;
			for (const name of ["aria-controls", "aria-activedescendant"])
				props.editor.view.dom.removeAttribute(name);
		},
	};
}

/** Keeps the menu on screen and clear of the toolbar, whose lower edge is `top`. */
const onScreen = (top: () => number) => {
	const padding = () => ({ padding: { top: Math.max(8, top()), right: 8, bottom: 8, left: 8 } });
	return [
		shift(padding),
		size(() => ({
			...padding(),
			apply: ({ availableHeight, elements }) => {
				elements.floating.style.maxHeight = `${Math.max(132, Math.min(320, availableHeight))}px`;
			},
		})),
	];
};

export const suggestionMenus = (
	pages: PageRef[],
	copy: Copy,
	container: HTMLElement,
	headBottom: () => number,
	pickFile?: () => void
) =>
	Extension.create({
		name: "blockEditorMenus",
		// An open menu takes its keys before the table or any other keymap does.
		priority: 200,
		addProseMirrorPlugins() {
			const shared = {
				editor: this.editor,
				container,
				floatingUi: { middleware: onScreen(headBottom) },
				command: ({ editor, range, props }: { editor: Editor; range: Range; props: MenuItem }) =>
					props.run(editor, range),
				allow: ({ editor }: { editor: Editor }) =>
					!editor.isActive("codeBlock") && !editor.isActive("code"),
			};
			return [
				Suggestion<MenuItem>({
					...shared,
					pluginKey: new PluginKey("slash"),
					char: "/",
					items: ({ query }) => blockItems(query, pickFile),
					// A cell holds text only, so there is no block to insert.
					allow: ({ editor }) => shared.allow({ editor }) && !inCell(editor.state.selection.$from),
					render: () => popup("editor.blockMenu", copy),
				}),
				Suggestion<MenuItem>({
					...shared,
					pluginKey: new PluginKey("pages"),
					char: "[[",
					allowSpaces: true,
					allowedPrefixes: null,
					// "]]" typed by hand ends the link; the menu gets out of the way.
					allow: ({ editor, state, range }) =>
						shared.allow({ editor }) && !state.doc.textBetween(range.from, range.to).includes("]"),
					items: ({ query }) => pageItems(pages, query),
					render: () => popup("editor.pageMenu", copy),
				}),
			];
		},
	});
