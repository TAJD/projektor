import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { Fragment, type Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { cleanAlt } from "./alt-form";
import { button, type Copy, el } from "./dom";
import { t } from "./messages";

/** Stores a file and returns its address. Rejects with a reason people can read. */
export type Upload = (file: File) => Promise<string>;

// What the API serves for display; it sends anything else, SVG included, as a download.
const IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** A place in the text that a file will go to. Never part of the document, so never saved. */
interface Place {
	id: number;
	pos: number;
	/** The file being uploaded there; null while it waits for a retry. */
	name: string | null;
}

const key = new PluginKey<Place[]>("uploads");
let ids = 0;

function filesIn(data: DataTransfer | null): File[] {
	const files = [...(data?.files ?? [])];
	if (!files.length) return files;
	// Word processors and spreadsheets add a picture of the text that was copied.
	const html = data?.getData("text/html") ?? "";
	const text = new DOMParser().parseFromString(html, "text/html").body.textContent;
	return text?.trim() ? [] : files;
}

/** Adds the file at `pos`, or below that block where it can't hold one. Returns where it ends. */
function insertion(state: EditorState, pos: number, file: File, src: string, follows: boolean) {
	const { schema } = state;
	const node: PMNode = IMAGES.has(file.type)
		? schema.nodes.image.create({ src, alt: cleanAlt(file.name) })
		: schema.text(file.name, [schema.marks.link.create({ href: src })]);
	// Its own undo step, apart from whatever was typed during the upload.
	const tr = closeHistory(state.tr);
	const $pos = tr.doc.resolve(pos);
	const index = $pos.index();
	if (
		$pos.parent.inlineContent &&
		$pos.parent.canReplaceWith(index, index, node.type, node.marks)
	) {
		const content = Fragment.from(follows ? [schema.text(" "), node] : node);
		return { tr: tr.insert(pos, content), end: pos + content.size };
	}
	const below = $pos.depth ? $pos.after(1) : pos;
	tr.insert(below, schema.nodes.paragraph.create(null, node));
	return { tr, end: below + 1 + node.nodeSize };
}

export function uploads(
	upload: Upload | undefined,
	copy: Copy,
	announce: (message: string) => void
) {
	const notices = el("div", "be-notices");
	const input = el("input", "", { type: "file", multiple: "" });
	input.hidden = true;
	let view: EditorView;

	const placeOf = (id: number) => key.getState(view.state)?.find((place) => place.id === id);
	const put = (place: Place, tr = view.state.tr) =>
		view.dispatch(
			tr.setMeta(key, (places: Place[]) => [...places.filter((p) => p.id !== place.id), place])
		);
	const drop = (id: number) =>
		view.dispatch(
			view.state.tr.setMeta(key, (places: Place[]) => places.filter((p) => p.id !== id))
		);

	function notice(message: () => string, retry?: () => void, dismissed?: () => void) {
		const box = el("div", "be-notice", { role: "alert" });
		const text = el("p");
		const unbind: (() => void)[] = [];
		const close = () => {
			for (const stop of unbind) stop();
			box.remove();
			view.focus();
		};
		const again = button("be-button", () => {
			close();
			retry?.();
		});
		again.hidden = !retry;
		const dismiss = button("be-button", () => {
			close();
			dismissed?.();
		});
		unbind.push(
			copy.bind(() => {
				text.textContent = message();
				again.textContent = t("editor.retry");
				dismiss.textContent = t("editor.dismiss");
			})
		);
		box.append(text, again, dismiss);
		notices.append(box);
	}

	async function send(files: File[], start: number) {
		if (!upload) return notice(() => t("editor.filesLater"));
		const id = ++ids;
		let pos = start;
		let follows = false;
		// One after another, so that they land in order.
		for (const file of files) {
			const { name } = file;
			put({ id, pos, name });
			announce(t("editor.uploading", { name }));
			try {
				const src = await upload(file);
				if (view.isDestroyed) return;
				const { tr, end } = insertion(view.state, placeOf(id)?.pos ?? pos, file, src, follows);
				put({ id, pos: end, name: null }, tr);
				view.dispatch(closeHistory(view.state.tr));
				pos = end;
				follows = true;
				announce(t("editor.uploaded", { name }));
			} catch (error) {
				if (view.isDestroyed) return;
				pos = placeOf(id)?.pos ?? pos;
				const waiting = ++ids;
				put({ id: waiting, pos, name: null });
				const reason = error instanceof Error ? error.message : String(error);
				notice(
					() => t("editor.uploadFailed", { name, reason }),
					() => {
						const at = placeOf(waiting)?.pos ?? 0;
						drop(waiting);
						void send([file], at);
					},
					() => drop(waiting)
				);
			}
		}
		drop(id);
	}

	input.addEventListener("change", () => {
		const files = [...(input.files ?? [])];
		// So that choosing the same file again is a change too.
		input.value = "";
		view.focus();
		if (files.length) void send(files, view.state.selection.to);
	});

	const plugin = new Plugin<Place[]>({
		key,
		state: {
			init: () => [],
			apply(tr, places) {
				// What is typed at the place goes after the file.
				const moved = places.map((p) => ({ ...p, pos: tr.mapping.map(p.pos, -1) }));
				const change = tr.getMeta(key) as ((places: Place[]) => Place[]) | undefined;
				return change ? change(moved) : moved;
			},
		},
		view(mounted) {
			view = mounted;
			return {};
		},
		props: {
			decorations: (state) =>
				DecorationSet.create(
					state.doc,
					(key.getState(state) ?? []).flatMap(({ id, pos, name }) =>
						name === null
							? []
							: Decoration.widget(
									pos,
									() => {
										const progress = el("span", "be-uploading");
										progress.textContent = t("editor.uploading", { name });
										return progress;
									},
									{ key: `${id}-${name}`, side: -1, ignoreSelection: true }
								)
					)
				),
			handlePaste(_view, event) {
				const files = filesIn(event.clipboardData);
				if (!files.length) return false;
				void send(files, view.state.selection.to);
				return true;
			},
			handleDOMEvents: {
				// Not handleDrop, which is skipped when the drop is over no text.
				drop(_view, event) {
					// An image dragged within the page comes with a file too.
					const files = view.dragging ? [] : filesIn(event.dataTransfer);
					if (!files.length) return false;
					// Otherwise the browser leaves the page to show the file.
					event.preventDefault();
					const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
					void send(files, at ?? view.state.selection.to);
					return true;
				},
			},
		},
	});

	return {
		extension: Extension.create({ name: "uploads", addProseMirrorPlugins: () => [plugin] }),
		notices,
		input,
		pick: upload && (() => input.click()),
	};
}
