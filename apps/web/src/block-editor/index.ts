import { Extension } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import DOMPurify from "dompurify";
import { blockKeys } from "./block-actions-ui";
import { openDocument } from "./document";
import { createCopy, el } from "./dom";
// Inline, so that it arrives with the editor: Astro would otherwise add it to the host page.
import styles from "./editor.css?inline";
import { t } from "./messages";
import { type PageRef, rawView } from "./raw-view";
import { suggestionMenus } from "./suggest";
import { tableControls } from "./table-editing";
import { fitTables } from "./table-paste";
import { toolbar } from "./toolbar";
import { type Upload, uploads } from "./uploads";

export type { PageRef, Upload };

export interface BlockEditorOptions {
	markdown: string;
	/** Pages offered after "[[" and linked in Markdown blocks. */
	pages: PageRef[];
	/** Stores pasted, dropped and chosen files. Without it, files are turned away. */
	upload?: Upload;
	/** Called with the new Markdown after each change. */
	onChange?: (markdown: string) => void;
}

export interface BlockEditor {
	markdown: () => string;
	destroy: () => void;
}

let instances = 0;

/** Mounts the editor into an empty element. Its only requests are the `upload` it is given. */
export function createBlockEditor(
	host: HTMLElement,
	{ markdown, pages, upload, onChange }: BlockEditorOptions
): BlockEditor {
	const root = el("div", "be");
	const surface = el("div", "be-surface");
	const hint = el("p", "be-keys", { id: `be-keys-${++instances}` });
	// The toolbar, its forms and any notices stay in view together.
	const head = el("div", "be-head");
	const live = el("div", "be-live", { role: "status", "aria-live": "polite" });
	const copy = createCopy();
	// Emptied first, so that saying the same thing twice is heard twice.
	const announce = (message: string) => {
		live.textContent = "";
		queueMicrotask(() => {
			live.textContent = message;
		});
	};
	let tools: ReturnType<typeof toolbar> | undefined;
	// Room above the caret for the toolbar and the app's top bar, which returns on scrolling up.
	const clearance = {
		get top() {
			const topbar = document.getElementById("app-topbar");
			return (topbar?.offsetHeight ?? 0) + head.offsetHeight + 8;
		},
		// The host page's status line sticks to the bottom of the view.
		get bottom() {
			return (document.getElementById("wiki-save-status")?.offsetHeight ?? 0) + 8;
		},
		left: 0,
		right: 0,
	};
	let tabLeaves = false;
	const files = uploads(upload, copy, announce);

	const doc = openDocument(markdown, {
		element: surface,
		schema: {
			rawBlock: rawView(pages, copy),
			checkboxLabel: (task) => t("editor.task", { task: task.textContent }),
		},
		extra: [
			files.extension,
			suggestionMenus(pages, copy, root, () => head.getBoundingClientRect().bottom, files.pick),
			blockKeys({ announce, focusToolbar: () => tools?.focus() }),
			tableControls(announce),
			// Last in line, so that it only sees an Escape that no menu took.
			Extension.create({
				name: "leaveByKeyboard",
				priority: 10,
				addKeyboardShortcuts: () => ({
					Escape: () => {
						tabLeaves = true;
						announce(t("editor.leaveHint"));
						return true;
					},
				}),
			}),
			Placeholder.configure({ placeholder: () => t("editor.placeholder") }),
		],
		editorProps: {
			attributes: {
				class: "prose be-content",
				role: "textbox",
				"aria-multiline": "true",
				"aria-describedby": hint.id,
			},
			scrollMargin: clearance,
			scrollThreshold: clearance,
			transformPastedHTML: (html) =>
				fitTables(DOMPurify.sanitize(html, { USE_PROFILES: { html: true } })),
			// For 200 ms after focus, ProseMirror takes a caret at the start of the page for a browser
			// reset and undoes it, Home included. It has looked for one by the time this runs.
			handleKeyDown: (view) => {
				(view as unknown as { input: { lastFocus: number } }).input.lastFocus = 0;
				return false;
			},
			// True here stops the list keymaps without cancelling the browser's own Tab.
			handleDOMEvents: {
				keydown: (_view, event) => {
					const leaving = tabLeaves && event.key === "Tab";
					if (event.key !== "Escape" && event.key !== "Shift") tabLeaves = false;
					return leaving;
				},
			},
		},
	});
	const { editor } = doc;
	copy.bind(() => {
		editor.view.dom.setAttribute("aria-label", t("editor.content"));
		hint.textContent = t("editor.keys");
		// Redraws the placeholder.
		editor.view.dispatch(editor.state.tr);
	});
	tools = toolbar(editor, copy, announce);
	const style = el("style");
	style.textContent = styles;
	head.append(tools.bar, ...tools.forms, files.notices);
	root.append(style, head, surface, hint, live, files.input);
	host.replaceChildren(root);

	let last = doc.markdown();
	editor.on("update", () => {
		const next = doc.markdown();
		if (next === last) return;
		last = next;
		onChange?.(next);
	});

	return {
		markdown: doc.markdown,
		destroy() {
			tools?.destroy();
			copy.destroy();
			editor.destroy();
			root.remove();
		},
	};
}
