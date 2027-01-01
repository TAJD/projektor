import { NodeSelection } from "@tiptap/pm/state";
import { renderMdWithWikilinks, renderMermaidDiagrams } from "../utils/markdown";
import { button, type Copy, el } from "./dom";
import { t } from "./messages";
import { RawBlock } from "./schema";

export interface PageRef {
	title: string;
	slug: string;
}

/** Shows a Markdown block as readers see it, with a button to edit its source. */
export const rawView = (pages: PageRef[], copy: Copy) =>
	RawBlock.extend({
		addKeyboardShortcuts() {
			return {
				Enter: () => {
					const { selection } = this.editor.state;
					if (!(selection instanceof NodeSelection) || selection.node.type.name !== this.name)
						return false;
					const dom = this.editor.view.nodeDOM(selection.from) as HTMLElement;
					dom.querySelector("button")?.click();
					return true;
				},
			};
		},
		addNodeView() {
			return ({ node, getPos, editor }) => {
				const dom = el("div", "be-raw", { role: "group" });
				let src: string = node.attrs.src;
				let area: HTMLTextAreaElement | null = null;
				let unbind: (() => void)[] = [];

				const label = (write: () => void) => unbind.push(copy.bind(write));
				const reset = () => {
					for (const stop of unbind) stop();
					unbind = [];
					label(() => dom.setAttribute("aria-label", t("editor.markdownBlock")));
				};

				const show = () => {
					reset();
					area = null;
					const body = el("div", "be-raw-body");
					body.innerHTML = renderMdWithWikilinks(src, pages);
					// Definitions and comments render as nothing.
					if (!body.textContent?.trim() && !body.querySelector("img, hr")) {
						const code = el("code");
						code.textContent = src;
						body.append(code);
					}
					// Following a link would leave the page being edited.
					body.addEventListener("click", (event) => {
						if ((event.target as HTMLElement).closest("a")) event.preventDefault();
					});
					const edit = button("be-button", open);
					label(() => {
						edit.textContent = t("editor.editMarkdown");
					});
					dom.replaceChildren(body, edit);
					void renderMermaidDiagrams(body);
				};

				// Every keystroke is written to the document, so nothing waits for "Done".
				const write = () => {
					const pos = getPos();
					if (pos === undefined || !area) return;
					autoGrow();
					const next = area.value.replace(/\s+$/, "");
					if (next !== src)
						editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, "src", next));
				};

				const autoGrow = () => {
					if (!area) return;
					area.style.height = "auto";
					const borders = area.offsetHeight - area.clientHeight;
					area.style.height = `${area.scrollHeight + borders}px`;
				};

				const close = () => {
					const pos = getPos();
					show();
					if (pos === undefined) return;
					editor.view.focus();
					if (src) editor.commands.setNodeSelection(pos);
					else editor.commands.deleteRange({ from: pos, to: pos + 1 });
				};

				function open() {
					reset();
					const field = el("textarea", "be-source", { spellcheck: "false" });
					area = field;
					field.value = src;
					field.addEventListener("input", write);
					field.addEventListener("keydown", (event) => {
						if (event.key !== "Escape") return;
						event.preventDefault();
						close();
					});
					const done = button("be-button", close);
					label(() => {
						field.setAttribute("aria-label", t("editor.source"));
						done.textContent = t("editor.done");
					});
					dom.replaceChildren(field, done);
					autoGrow();
					field.focus();
				}

				show();
				return {
					dom,
					update: (next) => {
						if (next.type.name !== "rawBlock") return false;
						if (next.attrs.src === src) return true;
						src = next.attrs.src;
						if (!area) show();
						// Undo changed the source under the open field.
						else if (area.value.replace(/\s+$/, "") !== src) area.value = src;
						return true;
					},
					stopEvent: (event) => (event.target as HTMLElement).closest("textarea, button") !== null,
					ignoreMutation: () => true,
					destroy: () => {
						for (const stop of unbind) stop();
					},
				};
			};
		},
	});
