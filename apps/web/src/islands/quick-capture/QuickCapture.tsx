import type { ComponentType } from "preact";
import { useEffect, useLayoutEffect, useState } from "preact/hooks";
import { t } from "../../i18n";
import { apiFetch } from "../../utils/api-client";
import { isApple } from "../../utils/platform";
import { resolveWorkspaceSlug } from "../../utils/workspace";
import type { LayerProps, WritableProject } from "./QuickCaptureLayer";

// Alt+Shift rather than a bare letter: WCAG 2.1.4 only covers character-key shortcuts, so
// this needs no off switch, and screen reader quick-nav and editor bindings don't use it.
const SHORTCUT_LETTER = "n";

const TYPING_SELECTOR =
	'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';

// Kept across client-side navigations so the button doesn't blink out on each page.
let lastProjects: WritableProject[] = [];

export function __resetQuickCaptureButtonForTests(): void {
	lastProjects = [];
}

function isShortcut(e: KeyboardEvent): boolean {
	if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.repeat) return false;
	// Option on a Mac turns the key into a symbol, so fall back to the physical key.
	return /^[a-z]$/i.test(e.key)
		? e.key.toLowerCase() === SHORTCUT_LETTER
		: e.code === `Key${SHORTCUT_LETTER.toUpperCase()}`;
}

function shortcutLabel(): string {
	return isApple() ? "⌥⇧N" : "Alt+Shift+N";
}

export function QuickCapture({ workspaceSlug }: { workspaceSlug?: string }) {
	const [projects, setProjects] = useState(lastProjects);
	const [Layer, setLayer] = useState<ComponentType<LayerProps> | null>(null);
	const [open, setOpen] = useState(false);
	const [loadFailed, setLoadFailed] = useState(false);
	const slug = resolveWorkspaceSlug(workspaceSlug);
	const available = projects.length > 0;

	useEffect(() => {
		if (!slug) return;
		let cancelled = false;
		// The server returns nothing here for the public viewer and for read-only members.
		apiFetch<WritableProject[]>(`/api/workspaces/${slug}/projects?writable=true&orderBy=recent`, {
			workspaceSlug: slug,
			on401: "throw",
		})
			.then((list) => {
				if (cancelled || !Array.isArray(list)) return;
				lastProjects = list;
				setProjects(list);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [slug]);

	async function loadLayer() {
		const m = await import("./QuickCaptureLayer");
		setLayer(() => m.QuickCaptureLayer);
	}

	function openCapture() {
		setOpen(true);
		setLoadFailed(false);
		if (Layer) return;
		loadLayer().catch(() => {
			setOpen(false);
			setLoadFailed(true);
		});
	}

	// Loaded ahead of use: letters typed while the box is still loading would be lost.
	useEffect(() => {
		if (available) loadLayer().catch(() => {});
	}, [available]);

	// Layout effect: the shortcut must work from the moment the button is on screen.
	useLayoutEffect(() => {
		if (!available) return;
		function onKeyDown(e: KeyboardEvent) {
			if (e.defaultPrevented || !isShortcut(e)) return;
			if (e.target instanceof Element && e.target.closest(TYPING_SELECTOR)) return;
			if (document.querySelector('[aria-modal="true"]')) return;
			e.preventDefault();
			openCapture();
		}
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [available, Layer]);

	if (!available) return null;

	return (
		<>
			<button
				type="button"
				class="btn btn-outline quick-capture-trigger"
				aria-label={t("quickCapture.label")}
				aria-haspopup="dialog"
				aria-keyshortcuts="Alt+Shift+N"
				title={t("quickCapture.shortcutTitle", { shortcut: shortcutLabel() })}
				onClick={openCapture}
			>
				<span aria-hidden="true">+</span>
				<span class="quick-capture-label">{t("quickCapture.label")}</span>
			</button>
			{loadFailed && (
				<span role="alert" class="text-xs">
					{t("quickCapture.loadFailed")}
				</span>
			)}
			{Layer && (
				<Layer
					open={open}
					onClose={() => setOpen(false)}
					projects={projects}
					workspaceSlug={slug}
				/>
			)}
		</>
	);
}
