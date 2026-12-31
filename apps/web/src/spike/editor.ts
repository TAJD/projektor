import { Editor, Extension, type Range } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import { NodeSelection, PluginKey } from "@tiptap/pm/state";
import { Suggestion, type SuggestionProps } from "@tiptap/suggestion";
import { renderMdWithWikilinks, renderMermaidDiagrams } from "../utils/markdown";
import { contentExtensions, makeManager, PageSource, RawBlock } from "./blocks";

export interface PageRef {
	title: string;
	slug: string;
}

interface MenuItem {
	label: string;
	hint?: string;
	run: (editor: Editor, range: Range) => void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = "") => {
	const node = document.createElement(tag);
	node.className = cls;
	node.textContent = text;
	return node;
};

const button = (cls: string, text: string, onClick: () => void) => {
	const b = el("button", cls, text);
	b.type = "button";
	// Keeps the caret, and the phone keyboard, where they are.
	b.addEventListener("mousedown", (e) => e.preventDefault());
	b.addEventListener("click", onClick);
	return b;
};

const rawView = (pages: PageRef[]) =>
	RawBlock.extend({
		addNodeView() {
			return ({ node, getPos, editor }) => {
				const dom = el("div", "spike-raw");
				let current = node;
				const show = () => {
					const body = el("div", "spike-raw-body");
					body.innerHTML = renderMdWithWikilinks(current.attrs.src, pages);
					if (!body.textContent?.trim() && !body.querySelector("img"))
						body.append(el("code", "", current.attrs.src));
					dom.replaceChildren(body, button("spike-raw-edit", "Edit Markdown", edit));
					void renderMermaidDiagrams(body);
				};
				const edit = () => {
					const area = el("textarea", "spike-raw-source");
					area.value = current.attrs.src;
					area.setAttribute("aria-label", "Block Markdown");
					const fit = () => {
						area.style.height = "auto";
						area.style.height = `${area.scrollHeight}px`;
					};
					area.addEventListener("input", fit);
					const done = () => {
						const pos = getPos();
						const src = area.value.replace(/\s+$/, "");
						if (pos === undefined || src === current.attrs.src) return show();
						editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, "src", src));
					};
					dom.replaceChildren(area, button("spike-raw-edit", "Done", done));
					fit();
					area.focus();
				};
				show();
				return {
					dom,
					update: (next) => {
						if (next.type.name !== "rawBlock") return false;
						if (next.attrs.src !== current.attrs.src || dom.querySelector("textarea")) {
							current = next;
							show();
						}
						current = next;
						return true;
					},
					stopEvent: (e) => (e.target as HTMLElement).closest("textarea, button") !== null,
					ignoreMutation: () => true,
				};
			};
		},
	});

/** One popup for the slash menu and the page picker. */
function popup() {
	let box: HTMLElement | null = null;
	let unmount: (() => void) | undefined;
	let props: SuggestionProps<MenuItem>;
	let active = 0;
	const draw = () => {
		if (!box) return;
		box.replaceChildren(
			...props.items.map((item, i) => {
				const b = button("spike-menu-item", item.label, () => props.command(item));
				if (item.hint) b.append(el("span", "spike-menu-hint", item.hint));
				b.setAttribute("role", "option");
				b.setAttribute("aria-selected", String(i === active));
				return b;
			})
		);
		if (!props.items.length) box.append(el("div", "spike-menu-empty", "No matches"));
		box.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
	};
	return {
		onStart: (p: SuggestionProps<MenuItem>) => {
			props = p;
			active = 0;
			box = el("div", "spike-menu");
			box.setAttribute("role", "listbox");
			draw();
			unmount = p.mount(box);
		},
		onUpdate: (p: SuggestionProps<MenuItem>) => {
			props = p;
			active = Math.min(active, Math.max(0, p.items.length - 1));
			draw();
		},
		onKeyDown: ({ event }: { event: KeyboardEvent }) => {
			const n = props.items.length;
			if (!n) return false;
			if (event.key === "ArrowDown") active = (active + 1) % n;
			else if (event.key === "ArrowUp") active = (active + n - 1) % n;
			else if (event.key === "Enter" || event.key === "Tab") {
				props.command(props.items[active]);
				return true;
			} else return false;
			draw();
			return true;
		},
		onExit: () => {
			unmount?.();
			box = null;
		},
	};
}

const TABLE = "| Column | Column |\n|---|---|\n|  |  |";
const raw = (src: string) => ({ type: "rawBlock", attrs: { src } });
const SLASH: MenuItem[] = [
	{ label: "Text", run: (e, r) => e.chain().focus().deleteRange(r).setParagraph().run() },
	...([1, 2, 3] as const).map((level) => ({
		label: `Heading ${level}`,
		run: (e: Editor, r: Range) => e.chain().focus().deleteRange(r).setHeading({ level }).run(),
	})),
	{
		label: "Bullet list",
		run: (e, r) => e.chain().focus().deleteRange(r).toggleBulletList().run(),
	},
	{
		label: "Numbered list",
		run: (e, r) => e.chain().focus().deleteRange(r).toggleOrderedList().run(),
	},
	{ label: "Checklist", run: (e, r) => e.chain().focus().deleteRange(r).toggleTaskList().run() },
	{ label: "Quote", run: (e, r) => e.chain().focus().deleteRange(r).toggleBlockquote().run() },
	{ label: "Code", run: (e, r) => e.chain().focus().deleteRange(r).toggleCodeBlock().run() },
	{ label: "Divider", run: (e, r) => e.chain().focus().deleteRange(r).setHorizontalRule().run() },
	{
		label: "Table",
		run: (e, r) => e.chain().focus().deleteRange(r).insertContent(raw(TABLE)).run(),
	},
	{
		label: "Diagram",
		run: (e, r) =>
			e
				.chain()
				.focus()
				.deleteRange(r)
				.insertContent(raw("```mermaid\ngraph LR\n  A --> B\n```"))
				.run(),
	},
];

const menus = (pages: PageRef[]) =>
	Extension.create({
		name: "spikeMenus",
		addProseMirrorPlugins() {
			const base = {
				editor: this.editor,
				render: popup,
				command: ({ editor, range, props }: { editor: Editor; range: Range; props: MenuItem }) =>
					props.run(editor, range),
			};
			return [
				Suggestion<MenuItem>({
					...base,
					pluginKey: new PluginKey("slash"),
					char: "/",
					allow: ({ editor }) => !editor.isActive("codeBlock"),
					items: ({ query }) =>
						SLASH.filter((i) => i.label.toLowerCase().includes(query.toLowerCase())),
				}),
				Suggestion<MenuItem>({
					...base,
					pluginKey: new PluginKey("pages"),
					char: "[[",
					allowSpaces: true,
					allowedPrefixes: null,
					allow: ({ editor }) => !editor.isActive("codeBlock"),
					items: ({ query }) =>
						pages
							.filter((p) => p.title.toLowerCase().includes(query.toLowerCase()))
							.slice(0, 8)
							.map((p) => ({
								label: p.title,
								hint: p.slug,
								run: (e, r) =>
									e
										.chain()
										.focus()
										.insertContentAt(r, { type: "wikilink", attrs: { title: p.title } })
										.run(),
							})),
				}),
			];
		},
	});

/** The handle beside a block: drag it with a mouse, or tap it for the move menu. */
function blockHandle(editor: Editor, host: HTMLElement) {
	const handle = el("button", "spike-handle", "⋮⋮");
	handle.type = "button";
	handle.addEventListener("click", () => toggle());
	handle.setAttribute("aria-label", "Move or delete block");
	handle.setAttribute("aria-haspopup", "menu");
	handle.draggable = true;
	const menu = el("div", "spike-menu spike-block-menu");
	menu.setAttribute("role", "menu");
	menu.hidden = true;
	host.append(handle, menu);
	let index = 0;

	const posOf = (i: number) => {
		let pos = 0;
		for (let n = 0; n < i; n++) pos += editor.state.doc.child(n).nodeSize;
		return pos;
	};
	const place = (i: number) => {
		if (i >= editor.state.doc.childCount) return;
		index = i;
		const dom = editor.view.nodeDOM(posOf(i)) as HTMLElement | null;
		if (!dom?.getBoundingClientRect) return;
		const top = dom.getBoundingClientRect().top - host.getBoundingClientRect().top;
		handle.style.top = `${top}px`;
		menu.style.top = `${top + handle.offsetHeight}px`;
	};
	const move = (by: number) => {
		const { doc, tr } = editor.state;
		const to = index + by;
		if (to < 0 || to >= doc.childCount) return;
		const node = doc.child(index);
		tr.delete(posOf(index), posOf(index) + node.nodeSize);
		let at = 0;
		for (let n = 0; n < to; n++) at += tr.doc.child(n).nodeSize;
		editor.view.dispatch(tr.insert(at, node).scrollIntoView());
		place(to);
	};
	const remove = () => {
		const start = posOf(index);
		const node = editor.state.doc.child(index);
		editor.view.dispatch(editor.state.tr.delete(start, start + node.nodeSize));
		menu.hidden = true;
	};
	const toggle = () => {
		menu.hidden = !menu.hidden;
	};
	for (const [label, run] of [
		["Move up", () => move(-1)],
		["Move down", () => move(1)],
		["Delete", remove],
	] as const) {
		const b = button("spike-menu-item", label, run);
		b.setAttribute("role", "menuitem");
		menu.append(b);
	}

	handle.addEventListener("dragstart", (e) => {
		const { view } = editor;
		const selection = NodeSelection.create(view.state.doc, posOf(index));
		view.dispatch(view.state.tr.setSelection(selection));
		const slice = selection.content();
		e.dataTransfer?.setData("text/plain", selection.node.textContent);
		if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
		view.dragging = { slice, move: true };
	});
	host.addEventListener("pointermove", (e) => {
		if (e.pointerType !== "mouse" || !menu.hidden || e.target === handle) return;
		for (let i = 0; i < editor.state.doc.childCount; i++) {
			const dom = editor.view.nodeDOM(posOf(i)) as HTMLElement | null;
			const box = dom?.getBoundingClientRect?.();
			if (box && e.clientY <= box.bottom) return place(i);
		}
	});
	const close = (e: Event) => {
		if (!menu.contains(e.target as globalThis.Node) && e.target !== handle) menu.hidden = true;
	};
	document.addEventListener("pointerdown", close);
	editor.on("selectionUpdate", () => {
		if (menu.hidden) place(editor.state.selection.$from.index(0));
	});
	editor.on("destroy", () => document.removeEventListener("pointerdown", close));
	place(0);
}

export interface MountedEditor {
	editor: Editor;
	page: PageSource;
	markdown: () => string;
}

export function mountEditor(host: HTMLElement, markdown: string, pages: PageRef[]): MountedEditor {
	const manager = makeManager();
	const surface = el("div", "spike-surface");
	host.replaceChildren(surface);
	const editor = new Editor({
		element: surface,
		extensions: [
			...contentExtensions.filter((e) => e.name !== "rawBlock"),
			rawView(pages),
			menus(pages),
			Placeholder.configure({ placeholder: "Type / for blocks, [[ to link a page" }),
		],
		editorProps: { attributes: { class: "prose spike-prose", "aria-label": "Page content" } },
	});
	const page = new PageSource(manager, editor.schema, markdown);
	editor
		.chain()
		.setMeta("addToHistory", false)
		// Otherwise the link plugin turns bare domains into links just by opening the page.
		.setMeta("preventAutolink", true)
		.setContent(page.json, { emitUpdate: false })
		.run();
	blockHandle(editor, host);
	return { editor, page, markdown: () => page.toMarkdown(editor.state.doc) };
}
