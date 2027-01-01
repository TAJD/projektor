import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../i18n";
import { EmptyState } from "../ui/EmptyState";
import { FormError } from "../ui/FormError";
import { Bars3Icon } from "../ui/icons";
import { Loading } from "../ui/Loading";
import { PageHeader } from "../ui/PageHeader";
import { PageArticle, type PageArticleProps } from "./Article";
import { type CreateFormProps, CreatePageForm } from "./CreateForm";
import { WikiSidebar } from "./Sidebar";
import type { SearchResult, TreeNode, WikiPageData } from "./types";
import type { useWikiFilters, useWikiStalePages } from "./useTreeSearchFilters";

/** Matches Base.astro's mobile `@media (max-width: 640px)` breakpoint. */
const WIKI_MOBILE_QUERY = "(max-width: 640px)";

// PROJ-664: reactive (unlike Select.tsx's imperative isMobileMenu() check) since
// the wiki reader switches whole sections of the layout on crossing the
// breakpoint, not just a menu opened on demand.
function useIsMobileViewport(): boolean {
	const [isMobile, setIsMobile] = useState(false);
	useEffect(() => {
		const mq = window.matchMedia(WIKI_MOBILE_QUERY);
		setIsMobile(mq.matches);
		const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
		mq.addEventListener("change", onChange);
		return () => mq.removeEventListener("change", onChange);
	}, []);
	return isMobile;
}

function WikiMainContent(
	props: Readonly<{
		creating: boolean;
		createProps: CreateFormProps;
		slug: string;
		loading: boolean;
		error: string | null;
		page: WikiPageData | null;
		articleProps: Omit<PageArticleProps, "page">;
	}>
) {
	if (props.creating) return <CreatePageForm {...props.createProps} />;
	if (!props.slug) {
		return (
			<>
				<PageHeader title={t("pages.tabs.wiki")} />
				<EmptyState title={t("wiki.noPageOpen")} description={t("wiki.noPageOpenDescription")} />
			</>
		);
	}
	if (props.loading) return <Loading />;
	if (props.error) {
		// PROJ-487: a slug that resolves to nothing (not even via a PROJ-483 redirect)
		// gets a dedicated 404 message rather than the generic failure text.
		if (props.error.includes("404")) {
			return (
				<p role="alert" class="text-sm text-text-muted">
					{t("wiki.pageNotFound", { slug: props.slug })}
				</p>
			);
		}
		return <FormError>{t("wiki.loadFailed", { error: props.error })}</FormError>;
	}
	if (!props.page) return null;
	return <PageArticle {...props.articleProps} page={props.page} />;
}

const WIKI_PAGE_STYLES = `
	.wiki-link-broken {
		color: var(--text-muted);
		text-decoration: underline;
		text-decoration-style: dashed;
		text-underline-offset: 2px;
	}
	.wiki-link-broken a {
		font-size: 0.8em;
		margin-left: 0.2em;
		color: var(--text-muted);
		text-decoration: none;
		border: 1px solid var(--border);
		border-radius: 3px;
		padding: 0 3px;
	}
	.wiki-link-broken a:hover {
		color: var(--accent);
		border-color: var(--accent);
	}
	/* PROJ-612: renderMdWithWikilinks (markdown.ts) wraps every rendered <table> in
	 * a .table-scroll div (PROJ-605), but this page never defined the scroll rule
	 * for it — unlike IssueDetailParts.tsx and share/view.astro, a wide table here
	 * had no horizontal scroll boundary at all. */
	.prose .table-scroll {
		overflow-x: auto;
	}
	@media (max-width: 640px) {
		.wiki-breadcrumb button {
			max-width: 8rem;
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
		}
	}

	/* PROJ-664: the page tree/filters sidebar becomes an off-canvas drawer below
	 * 640px instead of stacking full-width above the article — mirrors the
	 * app-wide sidebar drawer in Base.astro (hamburger + overlay + transform),
	 * scoped here to the wiki page tree only. The trigger button's presence is
	 * gated in JS (useIsMobileViewport), not CSS display:none — matchMedia is
	 * mockable in tests, but jsdom's own @media evaluation isn't. */
	.wiki-drawer-trigger {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		min-height: 44px;
		margin: 0.5rem 0.5rem 0;
		padding: 0.5rem 0.75rem;
		border: 1px solid var(--border);
		border-radius: 6px;
		background: var(--surface);
		color: var(--text-base);
		font-size: 0.875rem;
		cursor: pointer;
	}
	.wiki-drawer-overlay { display: none; }
	@media (max-width: 640px) {
		.wiki-sidebar {
			position: fixed;
			top: var(--topbar-height, 0px);
			left: 0;
			bottom: 0;
			width: min(82vw, 280px);
			max-width: 280px;
			transform: translateX(-100%);
			/* PROJ-806: translateX alone leaves the closed drawer keyboard/screen-reader
			   reachable (it's still in the layout, just off-screen) — visibility:hidden
			   (paired with the inert attribute set in JS below) takes it out of both. */
			visibility: hidden;
			/* Delay the switch to hidden until the slide-out has finished, or the drawer
			   vanishes instantly on close instead of sliding away. */
			transition: transform 0.22s ease, visibility 0s linear 0.22s;
			z-index: 105;
			box-shadow: none;
		}
		.wiki-sidebar.wiki-sidebar-open {
			transform: translateX(0);
			visibility: visible;
			/* …but become visible immediately on open, so the slide-in is seen. */
			transition: transform 0.22s ease, visibility 0s linear 0s;
			box-shadow: var(--elevation-lg);
		}
		.wiki-drawer-overlay {
			display: block;
			position: fixed;
			inset: 0;
			background: rgba(0, 0, 0, 0.45);
			opacity: 0;
			pointer-events: none;
			transition: opacity 0.22s ease;
			z-index: 104;
		}
		.wiki-drawer-overlay.wiki-drawer-overlay-open {
			opacity: 1;
			pointer-events: auto;
		}
	}

	/* PROJ-664: action row no longer force-shrinks the title on mobile — the
	 * overflow menu keeps it to two buttons (Edit + ⋯), so it can wrap onto
	 * its own line instead of crushing the h1. */
	@media (max-width: 640px) {
		.wiki-page-header {
			flex-wrap: wrap;
		}
	}

	.page-action-menu-item {
		display: block;
		width: 100%;
		text-align: left;
		padding: 0.5rem 0.75rem;
		min-height: 44px;
		border: none;
		background: none;
		color: var(--text-base);
		font-size: 0.875rem;
		cursor: pointer;
		border-radius: 4px;
	}
	.page-action-menu-item:hover { background: var(--surface); }
	.page-action-menu-item-danger { color: var(--danger-text); }
`;

// PROJ-664: owns the off-canvas page-tree drawer's open state, Esc-to-close,
// reset-on-resize-past-breakpoint, and a focus trap scoped to when the drawer
// is actually acting as a drawer (mobile) — on desktop the sidebar stays in
// normal flow, so trapping focus there would break ordinary tabbing.
function useWikiSidebarDrawer() {
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const sidebarRef = useRef<HTMLElement>(null);

	const close = useCallback(() => setOpen(false), []);

	useEffect(() => {
		if (!open) return;
		function onKeyDown(e: KeyboardEvent) {
			if (e.key === "Escape") close();
		}
		document.addEventListener("keydown", onKeyDown);
		const mq = window.matchMedia("(min-width: 641px)");
		const onGrow = (e: MediaQueryListEvent) => {
			if (e.matches) close();
		};
		mq.addEventListener("change", onGrow);
		return () => {
			document.removeEventListener("keydown", onKeyDown);
			mq.removeEventListener("change", onGrow);
		};
	}, [open, close]);

	// PROJ-806: this effect also fires on mount (effects always run after the first
	// render, `open` "changing" from nothing to its initial value), which used to move
	// focus to the "Pages" trigger button on every mobile page load even though the
	// user never opened or closed anything. Only actual open/close transitions —
	// something the person did — should move focus.
	const isFirstRenderRef = useRef(true);
	useEffect(() => {
		const isFirstRender = isFirstRenderRef.current;
		isFirstRenderRef.current = false;
		if (isFirstRender) return;
		if (!window.matchMedia(WIKI_MOBILE_QUERY).matches) return;
		if (open) {
			sidebarRef.current
				?.querySelector<HTMLElement>(
					'a, button, input, select, textarea, [tabindex]:not([tabindex="-1"])'
				)
				?.focus();
		} else {
			triggerRef.current?.focus();
		}
	}, [open]);

	useEffect(() => {
		if (!open) return;
		function onTrapTab(e: KeyboardEvent) {
			if (e.key !== "Tab") return;
			if (!window.matchMedia(WIKI_MOBILE_QUERY).matches) return;
			const container = sidebarRef.current;
			if (!container) return;
			const focusables = Array.from(
				container.querySelectorAll<HTMLElement>(
					'a, button, input, select, textarea, [tabindex]:not([tabindex="-1"])'
				)
			).filter((el) => !el.hasAttribute("disabled"));
			if (focusables.length === 0) return;
			const first = focusables[0];
			const last = focusables[focusables.length - 1];
			if (e.shiftKey && document.activeElement === first) {
				e.preventDefault();
				last.focus();
			} else if (!e.shiftKey && document.activeElement === last) {
				e.preventDefault();
				first.focus();
			}
		}
		document.addEventListener("keydown", onTrapTab);
		return () => document.removeEventListener("keydown", onTrapTab);
	}, [open]);

	return { open, setOpen, close, triggerRef, sidebarRef };
}

export function WikiPageShell(
	props: Readonly<{
		workspaceSlug: string | undefined;
		projectId: string;
		searchQuery: string;
		onSearchQueryChange: (v: string) => void;
		searchResults: SearchResult[];
		searchLoading: boolean;
		treeLoading: boolean;
		pageTree: TreeNode[];
		slug: string;
		onNavigate: (slug: string) => void;
		onCreate: () => void;
		filters: ReturnType<typeof useWikiFilters>;
		stale: ReturnType<typeof useWikiStalePages>;
		mainContentProps: {
			creating: boolean;
			createProps: CreateFormProps;
			slug: string;
			loading: boolean;
			error: string | null;
			page: WikiPageData | null;
			articleProps: Omit<PageArticleProps, "page">;
		};
	}>
) {
	const drawer = useWikiSidebarDrawer();
	const isMobile = useIsMobileViewport();
	// PROJ-664: picking a page or starting a create must close the drawer, or
	// tapping a page in the tree leaves the drawer covering the page just opened.
	const navigateAndClose = useCallback(
		(s: string) => {
			drawer.close();
			props.onNavigate(s);
		},
		[drawer.close, props.onNavigate]
	);
	const createAndClose = useCallback(() => {
		drawer.close();
		props.onCreate();
	}, [drawer.close, props.onCreate]);

	return (
		<div class="flex min-h-screen max-sm:flex-col">
			<style>{WIKI_PAGE_STYLES}</style>
			{isMobile && (
				<button
					type="button"
					ref={drawer.triggerRef}
					class="wiki-drawer-trigger"
					aria-expanded={drawer.open}
					aria-controls="wiki-page-tree"
					onClick={() => drawer.setOpen((o) => !o)}
				>
					<Bars3Icon className="h-4 w-4" aria-hidden="true" />
					{t("wiki.pagesButton")}
				</button>
			)}
			<div
				class={`wiki-drawer-overlay ${drawer.open ? "wiki-drawer-overlay-open" : ""}`}
				aria-hidden="true"
				onClick={drawer.close}
			/>
			<WikiSidebar
				workspaceSlug={props.workspaceSlug}
				projectId={props.projectId}
				searchQuery={props.searchQuery}
				onSearchQueryChange={props.onSearchQueryChange}
				searchResults={props.searchResults}
				searchLoading={props.searchLoading}
				treeLoading={props.treeLoading}
				pageTree={props.pageTree}
				slug={props.slug}
				onNavigate={navigateAndClose}
				onCreate={createAndClose}
				filterType={props.filters.filterType}
				onFilterTypeChange={props.filters.setFilterType}
				typeOptions={props.filters.typeOptions}
				filterStatus={props.filters.filterStatus}
				onFilterStatusChange={props.filters.setFilterStatus}
				filterTags={props.filters.filterTags}
				onFilterTagsChange={props.filters.setFilterTags}
				hasActiveFilters={props.filters.hasActiveFilters}
				filteredResults={props.filters.filteredResults}
				filteredLoading={props.filters.filteredLoading}
				staleOpen={props.stale.staleOpen}
				onToggleStale={props.stale.setStaleOpen}
				stalePages={props.stale.stalePages}
				staleLoading={props.stale.staleLoading}
				drawerOpen={drawer.open}
				isMobile={isMobile}
				sidebarRef={drawer.sidebarRef}
			/>

			<div class="flex-1 p-8 max-sm:p-4 min-w-0">
				<WikiMainContent {...props.mainContentProps} />
			</div>
		</div>
	);
}
