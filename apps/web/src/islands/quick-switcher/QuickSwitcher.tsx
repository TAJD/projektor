import type { ComponentType } from "preact";
import { useEffect, useLayoutEffect, useState } from "preact/hooks";
import { t } from "../../i18n";
import { ApiOfflineError, apiFetch, PROJECTS_PATH } from "../../utils/api-client";
import { isApple } from "../../utils/platform";
import { resolveWorkspaceSlug } from "../../utils/workspace";
import { SearchIcon } from "../ui/icons";
import type { LayerProps, Project } from "./QuickSwitcherLayer";

// Kept across client-side navigations so the button doesn't blink out on each page.
let lastProjects: Project[] | null = null;

export function __resetQuickSwitcherForTests(): void {
	lastProjects = null;
}

function isShortcut(e: KeyboardEvent): boolean {
	const mod = isApple() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
	if (!mod || e.altKey || e.shiftKey || e.repeat) return false;
	// A non-Latin layout types another letter, so fall back to the physical key.
	return /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() === "k" : e.code === "KeyK";
}

export function QuickSwitcher({ workspaceSlug }: { workspaceSlug?: string }) {
	const [projects, setProjects] = useState(lastProjects);
	const [Layer, setLayer] = useState<ComponentType<LayerProps> | null>(null);
	const [open, setOpen] = useState(false);
	const [loadFailed, setLoadFailed] = useState(false);
	const slug = resolveWorkspaceSlug(workspaceSlug);
	const available = projects !== null;

	useEffect(() => {
		let cancelled = false;
		const show = (list: Project[]) => {
			if (cancelled) return;
			lastProjects = list;
			setProjects(list);
		};
		// Answered for members and the public viewer, refused where there is no workspace to search.
		apiFetch<Project[]>(PROJECTS_PATH, { workspaceSlug: slug, on401: "throw" })
			.then((list) => {
				if (Array.isArray(list)) show(list);
			})
			.catch((e) => {
				if (e instanceof ApiOfflineError) show(lastProjects ?? []);
			});
		return () => {
			cancelled = true;
		};
	}, [slug]);

	async function loadLayer() {
		const m = await import("./QuickSwitcherLayer");
		setLayer(() => m.QuickSwitcherLayer);
	}

	function openSwitcher() {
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

	useLayoutEffect(() => {
		if (!available) return;
		function onKeyDown(e: KeyboardEvent) {
			if (e.defaultPrevented || !isShortcut(e)) return;
			if (!open && document.querySelector('[aria-modal="true"]')) return;
			e.preventDefault();
			openSwitcher();
		}
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [available, Layer, open]);

	if (!available) return null;

	const apple = isApple();
	return (
		<>
			<button
				type="button"
				class="btn btn-outline quick-switcher-trigger"
				aria-label={t("quickSwitcher.label")}
				aria-haspopup="dialog"
				aria-keyshortcuts={apple ? "Meta+K" : "Control+K"}
				title={t("quickSwitcher.shortcutTitle", { shortcut: apple ? "⌘K" : "Ctrl+K" })}
				onClick={openSwitcher}
			>
				<SearchIcon className="h-4 w-4" />
				<span class="quick-switcher-label">{t("quickSwitcher.label")}</span>
			</button>
			{loadFailed && (
				<span role="alert" class="text-xs">
					{t("quickSwitcher.loadFailed")}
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
