import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, keymap, type ViewUpdate } from "@codemirror/view";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { t } from "../i18n";
import { fetchLinkPreview, hydrateLinkCards } from "../utils/link-cards";
import {
	type CardInsert,
	isLiteralContext,
	linkReplacement,
	markdownLink,
	pastedUrl,
	planCardInsert,
} from "../utils/link-paste";
import { renderMarkdown, renderMermaidDiagrams } from "../utils/markdown";
import { ListBulletIcon } from "./ui/icons";

export interface Props {
	value: string;
	onChange: (value: string) => void;
	minHeight?: string;
	// PROJ-494: paste/drag-drop an image into the editor. Returning the URL to embed
	// inserts `![filename](url)` at the cursor/drop position; returning null (upload
	// failed, or the caller has no entity to attach to yet, e.g. the create-page form)
	// leaves the editor untouched. Undefined disables image interception entirely —
	// paste/drop of non-image content is never affected either way.
	onImageFile?: (file: File) => Promise<string | null>;
	// Accessible name for the editing surface. CodeMirror's `.cm-content` is a bare
	// contenteditable div, so it has no name of its own — call sites that render a
	// caption next to the editor (rather than a wrapping <label>, see PROJ-566) pass
	// that caption's text here.
	ariaLabel?: string;
	// Sent with link preview lookups (pasted links, preview-pane cards). Optional: without
	// it the API resolves the workspace from the Host header, as for every other call.
	workspaceSlug?: string;
	// Focus the editing surface on mount — for editors revealed by an explicit click
	// (e.g. the collapsed comment composer), so the click lands you ready to type.
	autoFocus?: boolean;
}

// Mirrors services/files.ts's INLINE_TYPES on the API side — the set of image types the
// API will actually serve inline (SVG is excluded there for script-execution risk, so
// pasting one falls through to a manual "Attach file" upload instead of auto-embedding).
export const PASTE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

// The editing surface's accessible name can change while the editor stays mounted (a
// language switch, or a caller changing its caption). CodeMirror extensions are fixed at
// construction, so route the content attributes through a compartment and reconfigure
// it in place; replacing the view would discard the draft, selection and undo history.
const contentAttributesCompartment = new Compartment();

function contentAttributesFor(ariaLabel: string) {
	return EditorView.contentAttributes.of({
		"aria-label": ariaLabel,
		role: "textbox",
		"aria-multiline": "true",
	});
}

const MAX_UNECHOED = 32;

function imageFilesFromClipboard(data: DataTransfer | null): File[] {
	if (!data) return [];
	const files: File[] = [];
	for (const item of Array.from(data.items)) {
		if (item.kind === "file" && PASTE_IMAGE_TYPES.has(item.type)) {
			const file = item.getAsFile();
			if (file) files.push(file);
		}
	}
	return files;
}

function imageFilesFromDrop(data: DataTransfer | null): File[] {
	if (!data) return [];
	return Array.from(data.files).filter((f) => PASTE_IMAGE_TYPES.has(f.type));
}

// Uploads sequentially and inserts each `![name](url)` right after the previous one, so a
// multi-file paste/drop lands as consecutive image refs instead of racing to overlapping
// positions. A file whose upload fails (onImageFile resolves null) is silently skipped.
async function insertUploadedImages(
	view: EditorView,
	files: readonly File[],
	pos: number,
	onImageFile: (file: File) => Promise<string | null>
): Promise<void> {
	let insertAt = pos;
	for (const file of files) {
		const url = await onImageFile(file);
		if (!url) continue;
		const insert = `![${file.name}](${url})\n`;
		view.dispatch({
			changes: { from: insertAt, insert },
			selection: EditorSelection.cursor(insertAt + insert.length),
		});
		insertAt += insert.length;
	}
	view.focus();
}

// Sub-640px gets a 44px-square touch target (the toolbar was ~24px tall, well under
// the accessible minimum on a phone). Desktop keeps the original compact sizing.
const TOOLBAR_BUTTON_CLASS =
	"min-w-[44px] min-h-[44px] sm:min-w-6 sm:min-h-6 inline-flex items-center justify-center " +
	"px-[7px] py-[2px] border border-transparent rounded-sm bg-transparent text-text-base " +
	"cursor-pointer text-ui font-[inherit] leading-[1.5] hover:bg-border";

function mobileToggleClass(active: boolean): string {
	const base =
		"min-h-[44px] px-[14px] py-[2px] border rounded-sm text-ui font-[inherit] cursor-pointer";
	const state = active
		? " bg-accent text-on-accent border-accent"
		: " border-border bg-transparent text-text-base";
	return base + state;
}

function wrapSelection(view: EditorView, before: string, after: string): boolean {
	const tr = view.state.changeByRange((range) => {
		const selected = view.state.sliceDoc(range.from, range.to);
		return {
			changes: { from: range.from, to: range.to, insert: before + selected + after },
			range: EditorSelection.range(
				range.from + before.length,
				range.from + before.length + selected.length
			),
		};
	});
	view.dispatch(tr);
	view.focus();
	return true;
}

function prefixLines(view: EditorView, prefix: string): boolean {
	const { state } = view;
	const tr = state.changeByRange((range) => {
		const fromLine = state.doc.lineAt(range.from);
		const toLine = state.doc.lineAt(range.to);
		const lineCount = toLine.number - fromLine.number + 1;
		const changes = Array.from({ length: lineCount }, (_, i) => ({
			from: state.doc.line(fromLine.number + i).from,
			insert: prefix,
		}));
		return {
			changes,
			range: EditorSelection.range(
				range.from + prefix.length,
				range.to + lineCount * prefix.length
			),
		};
	});
	view.dispatch(tr);
	view.focus();
	return true;
}

// PROJ-566: a <label> with no `for` forwards clicks on its non-interactive descendants
// to its first labelable control. When the editor is mounted inside such a label, that
// control is this toolbar's first button — so every tap in the editor body (a plain
// contenteditable div, not interactive content) silently ran Bold, wrapping whatever was
// typed next in `**`. The forwarded event carries the pointer coordinates of the original
// click, which land outside the button's own box; a genuine click on the button never
// does. Keyboard activation reports detail 0 (and 0,0 coords) and must still pass.
function isDirectPointerActivation(e: MouseEvent): boolean {
	if (e.detail === 0) return true;
	const target = e.currentTarget as HTMLElement | null;
	if (!target) return false;
	const r = target.getBoundingClientRect();
	return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
}

function direct(run: () => void): (e: MouseEvent) => void {
	return (e) => {
		if (isDirectPointerActivation(e)) run();
	};
}

interface EditorToolbarProps {
	onBold: () => void;
	onItalic: () => void;
	onHeading: (n: 1 | 2 | 3) => void;
	onLink: () => void;
	onCodeBlock: () => void;
	onBulletList: () => void;
	onNumberedList: () => void;
}

function EditorToolbar({
	onBold,
	onItalic,
	onHeading,
	onLink,
	onCodeBlock,
	onBulletList,
	onNumberedList,
}: EditorToolbarProps) {
	return (
		<div class="flex gap-[2px] px-[6px] py-1 bg-surface border-b border-border flex-wrap items-center">
			<button
				type="button"
				class={TOOLBAR_BUTTON_CLASS}
				onClick={direct(onBold)}
				title={t("ui.boldTitle")}
			>
				<strong>{t("ui.boldShort")}</strong>
			</button>
			<button
				type="button"
				class={`${TOOLBAR_BUTTON_CLASS} italic`}
				onClick={direct(onItalic)}
				title={t("ui.italicTitle")}
			>
				{t("ui.italicShort")}
			</button>
			<div class="w-px bg-border mx-[3px] my-[2px] self-stretch min-h-[16px]" />
			<button
				type="button"
				class={TOOLBAR_BUTTON_CLASS}
				onClick={direct(() => onHeading(1))}
				title={t("ui.heading1")}
			>
				{t("ui.h1")}
			</button>
			<button
				type="button"
				class={TOOLBAR_BUTTON_CLASS}
				onClick={direct(() => onHeading(2))}
				title={t("ui.heading2")}
			>
				{t("ui.h2")}
			</button>
			<button
				type="button"
				class={TOOLBAR_BUTTON_CLASS}
				onClick={direct(() => onHeading(3))}
				title={t("ui.heading3")}
			>
				{t("ui.h3")}
			</button>
			<div class="w-px bg-border mx-[3px] my-[2px] self-stretch min-h-[16px]" />
			<button
				type="button"
				class={TOOLBAR_BUTTON_CLASS}
				onClick={direct(onLink)}
				title={t("ui.link")}
			>
				{t("ui.link")}
			</button>
			<button
				type="button"
				class={TOOLBAR_BUTTON_CLASS}
				onClick={direct(onCodeBlock)}
				title={t("ui.codeBlock")}
			>
				{t("ui.code")}
			</button>
			<button
				type="button"
				class={TOOLBAR_BUTTON_CLASS}
				onClick={direct(onBulletList)}
				title={t("ui.bulletList")}
			>
				<ListBulletIcon className="h-4 w-4" aria-hidden="true" /> {t("ui.bulletListLabel")}
			</button>
			<button
				type="button"
				class={TOOLBAR_BUTTON_CLASS}
				onClick={direct(onNumberedList)}
				title={t("ui.numberedList")}
			>
				{t("ui.numberedListLabel")}
			</button>
		</div>
	);
}

function PreviewPane({
	preview,
	mobilePreview,
	workspaceSlug,
}: {
	preview: string;
	mobilePreview: boolean;
	workspaceSlug: string | undefined;
}) {
	const bodyRef = useRef<HTMLDivElement>(null);
	// PROJ-1037: every keystroke replaces this pane's HTML, which drops hydrated cards.
	// Put the ones already fetched back before paint (no flicker); look up new URLs only
	// once typing pauses, so a half-typed URL is never fetched.
	useLayoutEffect(() => {
		if (bodyRef.current)
			void hydrateLinkCards(bodyRef.current, workspaceSlug, { cachedOnly: true });
	}, [preview, mobilePreview, workspaceSlug]);
	useEffect(() => {
		const timer = setTimeout(() => {
			if (bodyRef.current) void renderMermaidDiagrams(bodyRef.current);
		}, 300);
		const cardTimer = setTimeout(() => {
			if (bodyRef.current) void hydrateLinkCards(bodyRef.current, workspaceSlug);
		}, 800);
		return () => {
			clearTimeout(timer);
			clearTimeout(cardTimer);
		};
	}, [preview, mobilePreview, workspaceSlug]);

	return (
		<div
			class={
				mobilePreview
					? "flex-1 flex flex-col min-w-0"
					: "flex-1 flex flex-col border-l border-border min-w-0 max-sm:hidden"
			}
		>
			<div
				class={
					"px-2 py-[2px] text-xs text-text-muted bg-surface border-b border-border " +
					"shrink-0 uppercase tracking-[0.06em]"
				}
			>
				{t("ui.preview")}
			</div>
			{preview ? (
				<div
					ref={bodyRef}
					class="flex-1 overflow-auto px-4 py-3 text-sm leading-[1.7] text-text-base prose prose-sm max-w-none"
					dangerouslySetInnerHTML={{ __html: preview }}
				/>
			) : (
				<div class="flex-1 overflow-auto px-4 py-3 text-sm leading-[1.7] text-text-muted italic">
					{t("ui.nothingToPreview")}
				</div>
			)}
		</div>
	);
}

// PROJ-1036: a pasted URL becomes a link card (its own paragraph) with a small popover
// offering to turn it into an inline `[title](url)` link instead. The popover never takes
// focus: typing, Esc or leaving the editor dismisses it and the card stays.
interface PendingCard {
	view: EditorView;
	url: string;
	plan: CardInsert;
	/** Range of plan.insert in the doc, mapped through edits while a conversion is in flight. */
	from: number;
	to: number;
	converting: boolean;
}

export interface LinkPasteHandlers {
	onPaste: (event: ClipboardEvent, view: EditorView) => boolean;
	onUpdate: (update: ViewUpdate) => void;
	onEscape: () => boolean;
}

function useLinkPaste(workspaceSlug: string | undefined) {
	const pendingRef = useRef<PendingCard | null>(null);
	const anchorRef = useRef<HTMLDivElement>(null);
	const [popover, setPopover] = useState<{ top: number; left: number } | null>(null);
	const slugRef = useRef(workspaceSlug);
	slugRef.current = workspaceSlug;

	function dismiss() {
		pendingRef.current = null;
		setPopover(null);
	}

	function place(view: EditorView, pos: number) {
		let top = 0;
		let left = 0;
		try {
			const coords = view.coordsAtPos(pos);
			const anchor = anchorRef.current?.getBoundingClientRect();
			if (coords && anchor) {
				top = coords.bottom - anchor.top + 4;
				left = Math.max(0, coords.left - anchor.left - 40);
			}
		} catch {
			// No layout (e.g. jsdom): the popover still shows, at the editor's corner.
		}
		setPopover({ top, left });
	}

	function onPaste(event: ClipboardEvent, view: EditorView): boolean {
		const url = pastedUrl(event.clipboardData?.getData?.("text/plain") ?? "");
		if (!url) return false;
		const { state } = view;
		const sel = state.selection.main;
		if (!sel.empty) {
			const insert = markdownLink(state.sliceDoc(sel.from, sel.to), url);
			event.preventDefault();
			view.dispatch({
				changes: { from: sel.from, to: sel.to, insert },
				selection: EditorSelection.cursor(sel.from + insert.length),
				userEvent: "input.paste",
			});
			return true;
		}
		const doc = state.doc.toString();
		if (isLiteralContext(doc, sel.from)) return false;
		const plan = planCardInsert(doc, sel.from, url);
		event.preventDefault();
		// Warm the preview cache: the card in the preview pane and a later "Link" both need it.
		void fetchLinkPreview(url, slugRef.current);
		view.dispatch({
			changes: { from: sel.from, insert: plan.insert },
			selection: EditorSelection.cursor(sel.from + plan.insert.length),
			userEvent: "input.paste",
			scrollIntoView: true,
		});
		pendingRef.current = {
			view,
			url,
			plan,
			from: sel.from,
			to: sel.from + plan.insert.length,
			converting: false,
		};
		place(view, sel.from + plan.prefix.length + url.length);
		return true;
	}

	function onUpdate(update: ViewUpdate) {
		const pending = pendingRef.current;
		if (!pending) return;
		if (pending.converting) {
			if (update.docChanged) {
				pending.from = update.changes.mapPos(pending.from, 1);
				pending.to = update.changes.mapPos(pending.to, -1);
			}
			return;
		}
		if (update.docChanged || (update.focusChanged && !update.view.hasFocus)) dismiss();
	}

	function onEscape(): boolean {
		if (!pendingRef.current || pendingRef.current.converting) return false;
		dismiss();
		return true;
	}

	async function convertToLink() {
		const pending = pendingRef.current;
		if (!pending) return;
		pending.converting = true;
		setPopover(null);
		const preview = await fetchLinkPreview(pending.url, slugRef.current);
		if (pendingRef.current !== pending) return;
		pendingRef.current = null;
		const { view, from, to, plan, url } = pending;
		// Edited away in the meantime: leave the author's text alone.
		if (view.state.sliceDoc(from, to) !== plan.insert) return;
		view.dispatch({
			changes: { from, to, insert: linkReplacement(plan, url, preview?.title ?? null) },
			userEvent: "input",
		});
		view.focus();
	}

	const handlers: LinkPasteHandlers = { onPaste, onUpdate, onEscape };
	return { handlers, anchorRef, popover, dismiss, convertToLink };
}

function LinkPastePopover({
	position,
	onKeepCard,
	onConvert,
}: {
	position: { top: number; left: number };
	onKeepCard: () => void;
	onConvert: () => void;
}) {
	// mousedown is cancelled so clicking a choice doesn't blur the editor first.
	const keepFocus = (e: MouseEvent) => e.preventDefault();
	return (
		<div
			class="link-paste-popover"
			role="toolbar"
			aria-label={t("ui.pastedLink")}
			style={{ top: `${position.top}px`, left: `${position.left}px` }}
		>
			<button type="button" aria-pressed="true" onMouseDown={keepFocus} onClick={onKeepCard}>
				{t("ui.card")}
			</button>
			<button type="button" aria-pressed="false" onMouseDown={keepFocus} onClick={onConvert}>
				{t("ui.link")}
			</button>
		</div>
	);
}

function useMarkdownEditorView(
	value: string,
	onChange: (value: string) => void,
	minHeight: string,
	onImageFile: ((file: File) => Promise<string | null>) | undefined,
	ariaLabel: string,
	linkPaste: LinkPasteHandlers
) {
	const containerRef = useRef<HTMLDivElement>(null);
	const viewRef = useRef<EditorView | null>(null);
	// The domEventHandlers extension below is installed once, in the mount effect — read
	// through a ref (updated every render, not just on mount) so it always calls whichever
	// onImageFile the latest render passed, rather than closing over the first one forever.
	const onImageFileRef = useRef(onImageFile);
	onImageFileRef.current = onImageFile;
	const linkPasteRef = useRef(linkPaste);
	linkPasteRef.current = linkPaste;
	// Doc contents we emitted via onChange whose echo hasn't come back through `value` yet.
	// An echo can lag several keystrokes behind (PROJ-305, PROJ-1136), so any of these is ours.
	const unechoed = useRef<string[]>([]);
	// True while the sync effect below is applying an external `value` change via
	// view.dispatch(). CM's own dispatch->updateListener call is synchronous, so
	// without this flag that dispatch re-enters onChange, which re-renders, whose
	// effect dispatches again — a synchronous ping-pong that locks the tab (PROJ-312).
	const applyingExternal = useRef(false);

	useEffect(() => {
		// PROJ-506: this effect is scheduled via Preact's rAF-batched effect flush, so it
		// can still run after the environment it was scheduled in has gone away — e.g. a
		// test's jsdom `document` torn down between when this mount effect was queued and
		// when it fires. `new EditorView` internally touches `document`, so guard both
		// halves of that race rather than just the DOM node.
		if (!containerRef.current || typeof document === "undefined") return;

		const customKeymap = [
			{ key: "Mod-b", run: (v: EditorView) => wrapSelection(v, "**", "**") },
			{ key: "Mod-i", run: (v: EditorView) => wrapSelection(v, "_", "_") },
			{ key: "Escape", run: () => linkPasteRef.current.onEscape() },
		];

		const state = EditorState.create({
			doc: value,
			extensions: [
				history(),
				markdown(),
				keymap.of([...customKeymap, ...historyKeymap, ...defaultKeymap]),
				EditorView.updateListener.of((update) => {
					linkPasteRef.current.onUpdate(update);
					if (update.docChanged && !applyingExternal.current) {
						const next = update.state.doc.toString();
						unechoed.current.push(next);
						if (unechoed.current.length > MAX_UNECHOED) unechoed.current.shift();
						onChange(next);
					}
				}),
				EditorView.theme({
					"&": { background: "var(--bg)", color: "var(--text)" },
					".cm-content": {
						fontFamily: "ui-monospace, 'Cascadia Code', Menlo, Monaco, 'Courier New', monospace",
						// 16px on phones. Below 16px, iOS Safari zooms the viewport when a
						// field takes focus, and the viewport meta sets no maximum-scale —
						// so tapping into the editor used to jump the whole page.
						fontSize: "1rem",
						padding: "0.5rem 0.75rem",
						minHeight,
						caretColor: "var(--text)",
					},
					"@media (min-width: 640px)": {
						".cm-content": { fontSize: "0.875rem" },
					},
					".cm-line": { lineHeight: "1.6" },
					".cm-focused": { outline: "none" },
					".cm-cursor": { borderLeftColor: "var(--text)" },
				}),
				EditorView.lineWrapping,
				contentAttributesCompartment.of(contentAttributesFor(ariaLabel)),
				EditorView.domEventHandlers({
					paste(event, view) {
						const handler = onImageFileRef.current;
						const files = imageFilesFromClipboard(event.clipboardData);
						if (!handler || files.length === 0) return linkPasteRef.current.onPaste(event, view);
						event.preventDefault();
						insertUploadedImages(view, files, view.state.selection.main.from, handler);
						return true;
					},
					drop(event, view) {
						const handler = onImageFileRef.current;
						const files = imageFilesFromDrop(event.dataTransfer);
						if (!handler || files.length === 0) return false;
						event.preventDefault();
						const pos =
							view.posAtCoords({ x: event.clientX, y: event.clientY }) ??
							view.state.selection.main.from;
						insertUploadedImages(view, files, pos, handler);
						return true;
					},
				}),
			],
		});

		const view = new EditorView({ state, parent: containerRef.current });
		viewRef.current = view;

		return () => {
			view.destroy();
			viewRef.current = null;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// Update the accessible name without touching the document, selection or history.
	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		view.dispatch({
			effects: contentAttributesCompartment.reconfigure(contentAttributesFor(ariaLabel)),
		});
	}, [ariaLabel]);

	// Sync externally-driven value changes (e.g. switching issues); skip echoes of our own.
	useEffect(() => {
		const echoed = unechoed.current.indexOf(value);
		if (echoed !== -1) {
			unechoed.current.splice(0, echoed + 1);
			return;
		}
		const view = viewRef.current;
		if (!view) return;
		const current = view.state.doc.toString();
		if (current === value) return;
		unechoed.current = [];
		applyingExternal.current = true;
		try {
			view.dispatch({
				changes: { from: 0, to: current.length, insert: value },
			});
		} finally {
			applyingExternal.current = false;
		}
	}, [value]);

	return { containerRef, viewRef };
}

function useMarkdownCommands(viewRef: Readonly<{ current: EditorView | null }>) {
	function bold() {
		if (viewRef.current) wrapSelection(viewRef.current, "**", "**");
	}
	function italic() {
		if (viewRef.current) wrapSelection(viewRef.current, "_", "_");
	}
	function heading(n: 1 | 2 | 3) {
		if (viewRef.current) prefixLines(viewRef.current, `${"#".repeat(n)} `);
	}
	function link() {
		const view = viewRef.current;
		if (!view) return;
		const sel = view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
		if (sel) {
			wrapSelection(view, "[", "](url)");
		} else {
			// No selection — insert template and select the placeholder so user can type immediately
			const pos = view.state.selection.main.from;
			const insert = "[link text](url)";
			view.dispatch({
				changes: { from: pos, insert },
				selection: EditorSelection.range(pos + 1, pos + 10),
			});
			view.focus();
		}
	}
	function codeBlock() {
		if (viewRef.current) wrapSelection(viewRef.current, "```\n", "\n```");
	}
	function bulletList() {
		if (viewRef.current) prefixLines(viewRef.current, "- ");
	}
	function numberedList() {
		if (viewRef.current) prefixLines(viewRef.current, "1. ");
	}

	return { bold, italic, heading, link, codeBlock, bulletList, numberedList };
}

export default function MarkdownEditor({
	value,
	onChange,
	minHeight = "240px",
	onImageFile,
	ariaLabel = t("ui.markdownEditor"),
	workspaceSlug,
	autoFocus = false,
}: Props) {
	const [mobilePreview, setMobilePreview] = useState(false);
	const [preview, setPreview] = useState("");

	useEffect(() => {
		const timer = setTimeout(() => {
			setPreview(renderMarkdown(value));
		}, 200);
		return () => clearTimeout(timer);
	}, [value]);

	const linkPaste = useLinkPaste(workspaceSlug);
	const { containerRef, viewRef } = useMarkdownEditorView(
		value,
		onChange,
		minHeight,
		onImageFile,
		ariaLabel,
		linkPaste.handlers
	);
	const { bold, italic, heading, link, codeBlock, bulletList, numberedList } =
		useMarkdownCommands(viewRef);

	// Runs after useMarkdownEditorView's mount effect (declared first), so the view exists.
	useEffect(() => {
		if (autoFocus) viewRef.current?.focus();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	return (
		<div class="flex flex-col border border-border rounded-sm overflow-hidden bg-bg normal-case font-normal">
			<EditorToolbar
				onBold={bold}
				onItalic={italic}
				onHeading={heading}
				onLink={link}
				onCodeBlock={codeBlock}
				onBulletList={bulletList}
				onNumberedList={numberedList}
			/>

			{/* Mobile pane toggle — hidden on ≥640px */}
			<div class="hidden max-sm:flex gap-1 px-[6px] py-1 border-b border-border bg-surface">
				<button
					type="button"
					class={mobileToggleClass(!mobilePreview)}
					onClick={() => setMobilePreview(false)}
				>
					{t("common.edit")}
				</button>
				<button
					type="button"
					class={mobileToggleClass(mobilePreview)}
					onClick={() => setMobilePreview(true)}
				>
					{t("ui.preview")}
				</button>
			</div>

			<div class="flex flex-1 relative" style={{ minHeight }} ref={linkPaste.anchorRef}>
				<div
					class={`flex-1 min-w-0 flex flex-col${mobilePreview ? " max-sm:hidden" : ""}`}
					ref={containerRef}
				/>
				<PreviewPane
					preview={preview}
					mobilePreview={mobilePreview}
					workspaceSlug={workspaceSlug}
				/>
				{linkPaste.popover && (
					<LinkPastePopover
						position={linkPaste.popover}
						onKeepCard={linkPaste.dismiss}
						onConvert={() => void linkPaste.convertToLink()}
					/>
				)}
			</div>
		</div>
	);
}
