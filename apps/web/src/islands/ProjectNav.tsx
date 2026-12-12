import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import {
	currentProject,
	ensureProjectResolved,
	type ProjectSummary,
	projectError,
} from "../lib/project-context";
import { projectBadgeStyle } from "../utils/project-color";
import { ChevronDownIcon } from "./ui/icons";

interface Props {
	workspaceSlug?: string;
	pageLabel?: string;
}

const TABS: Array<{ label: string; path: string }> = [
	{ label: "Overview", path: "/projects/view" },
	{ label: "Issues", path: "/issues" },
	{ label: "Wiki", path: "/wiki" },
	{ label: "Sprints", path: "/sprints" },
	{ label: "Epics", path: "/epics" },
	{ label: "Metrics", path: "/metrics" },
	{ label: "Feedback", path: "/feedback" },
];

// Global list pages: landing on one with no project param in the URL is the
// unfiltered "All Projects" view, not a missing project to backfill from the
// last-visited or first project. Detail pages are not list pages — but an
// issue detail page's pretty path carries its own project key
// (/projects/<KEY>/issues/<N>/…), so it resolves from the path instead of
// the sticky fallback. The feedback source detail page has no project key
// in its path or query, so it keeps the old resolution there.
const LIST_PATHS = ["/issues", "/wiki", "/sprints", "/epics", "/metrics", "/feedback"];

// Global href for a tab in the All Projects view. Issues is the unfiltered
// list, Wiki is the workspace-wide wiki (?scope=workspace), Overview is the
// projects list. Sprints, Epics, Metrics and Feedback are workspace-wide
// too — their pages list every project when opened with no project param —
// so they link bare instead of silently scoping to whatever project was open last.
function globalTabHref(path: string): string {
	if (path === "/projects/view") return "/";
	if (path === "/wiki") return "/wiki?scope=workspace";
	return path;
}

const KEY_BADGE_CLASS =
	"font-mono text-[0.72rem] font-medium px-[0.4rem] py-[0.1rem] rounded-[3px] bg-surface border border-border" +
	" text-text-muted";

const TAB_BASE_CLASS =
	"inline-flex items-center shrink-0 whitespace-nowrap px-3 py-2 rounded-t-md text-sm font-medium no-underline" +
	" border border-b-0 -mb-px transition-[color,background] duration-100 max-sm:px-2.5 max-sm:py-1.5" +
	" max-sm:text-[0.8125rem]";

function tabClass(active: boolean): string {
	return `${TAB_BASE_CLASS} ${
		active
			? "text-accent bg-bg border-border font-semibold"
			: "text-text-muted border-transparent hover:text-text-base hover:bg-surface"
	}`;
}

function isTabActive(path: string, activePath: string): boolean {
	if (path === "/projects/view") {
		return activePath === "/projects/view" || activePath.startsWith("/projects/view/");
	}
	// A deployed instance serves each page at its trailing-slash URL ("/issues/"), while
	// the dev server uses "/issues". Compare without the slash so the tab is marked
	// active on both.
	const current = activePath.replace(/\/+$/, "");
	return current === path || current.startsWith(`${path}/`);
}

const MORE_TRIGGER_RESERVE_PX = 84;
const TAB_GAP_PX = 2;

function computeVisibleCount(
	containerWidth: number,
	tabWidths: number[],
	moreReserve: number,
	gapPx: number
): number {
	const total =
		tabWidths.reduce((sum, w) => sum + w, 0) + gapPx * Math.max(tabWidths.length - 1, 0);
	if (total <= containerWidth) return tabWidths.length;
	let sum = 0;
	let count = 0;
	for (; count < tabWidths.length; count++) {
		const next = sum + tabWidths[count] + (count > 0 ? gapPx : 0);
		if (next + gapPx + moreReserve > containerWidth) break;
		sum = next;
	}
	return count;
}

function measureContentWidth(el: HTMLElement): number {
	const style = getComputedStyle(el);
	const paddingX =
		Number.parseFloat(style.paddingLeft || "0") + Number.parseFloat(style.paddingRight || "0");
	return Math.max(el.clientWidth - paddingX, 0);
}

export default function ProjectNav({ workspaceSlug, pageLabel }: Props) {
	const [activePath, setActivePath] = useState("");
	const [search, setSearch] = useState<string | null>(null);
	const [tabWidths, setTabWidths] = useState<number[] | null>(null);
	const [containerWidth, setContainerWidth] = useState(0);
	const [moreOpen, setMoreOpen] = useState(false);
	const containerRef = useRef<HTMLElement | null>(null);
	const tabRefs = useRef<Array<HTMLElement | null>>([]);
	const moreRootRef = useRef<HTMLDivElement | null>(null);
	const moreTriggerRef = useRef<HTMLButtonElement | null>(null);
	const moreMenuId = useId();

	useEffect(() => {
		setActivePath(window.location.pathname);
		setSearch(window.location.search);
	}, []);

	const pathname = search === null ? "" : activePath.replace(/\/+$/, "") || "/";

	// The issue detail pretty path carries the issue's own project key.
	// Resolving from it means the header shows that project, never the
	// sticky last-visited one — even when the issue was opened from All
	// Projects. The same pretty URL is served as /issues/view by the
	// Worker's fallback, where the key arrives once the issue loads and
	// canonicalises the address bar; until then there is no hint at all.
	const issuePathKey =
		search === null
			? null
			: (activePath.match(/^\/projects\/([^/]+)\/issues\/\d+(?:\/|$)/)?.[1] ?? null);
	const isIssueDetail = !!issuePathKey || pathname === "/issues/view";

	const hint =
		search === null
			? null
			: (() => {
					const params = new URLSearchParams(search);
					const slugMatch = activePath.match(/^\/projects\/view\/([^/]+)\/?$/);
					// Path-derived hints first: the path is the page's identity.
					// On the issue detail route ?id= is the *issue* id, not a
					// project id, so it must never be read as a project hint
					// there — the project comes from the path key, or (on
					// /issues/view?id=… before the issue loads) from the
					// shared signal the issue publishes.
					return (
						slugMatch?.[1] ||
						issuePathKey ||
						params.get("projectId") ||
						params.get("project") ||
						(!isIssueDetail ? params.get("id") : null)
					);
				})();

	// No project param on a global list page = the All Projects view. The
	// store's sticky last-project (or first project) must not leak into it.
	const isAllProjects = !hint && LIST_PATHS.includes(pathname);

	const matchesHint = (p: ProjectSummary, h: string) => p.id === h || p.key === h || p.slug === h;

	useEffect(() => {
		if (search === null) return;
		if (isAllProjects) {
			// Nothing to resolve — and deliberately no fetch: the header and
			// tabs are the global ones.
			if (pageLabel) document.title = `${pageLabel} — All Projects`;
			return;
		}
		if (isIssueDetail && !hint) {
			// No project key in the URL yet (the /issues/view?id=… entry,
			// before the issue loads and canonicalises the address bar).
			// The issue's own project arrives via the shared signal, which
			// the issue publishes once loaded — never resolve the sticky
			// last-visited project here.
			return;
		}
		let cancelled = false;
		ensureProjectResolved(workspaceSlug, hint || null, matchesHint, !isIssueDetail).then(() => {
			if (!cancelled && pageLabel && currentProject.value) {
				document.title = `${pageLabel} — ${currentProject.value.name}`;
			}
		});
		return () => {
			cancelled = true;
		};
	}, [workspaceSlug, hint, pageLabel, isAllProjects, isIssueDetail, search]);

	const project = currentProject.value;
	const error = projectError.value;
	// "all" once the mode is known; null while a scoped project is still resolving.
	const navKey = isAllProjects ? "all" : project ? project.id : null;

	useLayoutEffect(() => {
		if (!navKey) return;
		if (tabRefs.current.length !== TABS.length) return;
		// Only measure while every tab is rendered (none collapsed into the "More" menu yet) -
		// collapsed tabs' refs go null, which would otherwise read as 0-width and make
		// computeVisibleCount think everything fits again, re-expanding and re-collapsing forever.
		if (tabRefs.current.some((el) => el == null)) return;
		const widths = tabRefs.current.map((el) => el?.offsetWidth ?? 0);
		if (widths.every((w) => w === 0)) return;
		if (tabWidths && widths.every((w, i) => w === tabWidths[i])) return;
		setTabWidths(widths);
	});

	useEffect(() => {
		if (!navKey || typeof document === "undefined" || !document.fonts?.ready) return;
		document.fonts.ready.then(() => {
			if (tabRefs.current.length !== TABS.length) return;
			setTabWidths(tabRefs.current.map((el) => el?.offsetWidth ?? 0));
		});
	}, [navKey]);

	useLayoutEffect(() => {
		const el = containerRef.current;
		if (!el) return;
		setContainerWidth(measureContentWidth(el));
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver((entries) => {
			const width = entries[0]?.contentRect.width;
			if (typeof width === "number") setContainerWidth(width);
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, [navKey]);

	useEffect(() => {
		if (!moreOpen) return;
		function onPointerDown(e: MouseEvent) {
			if (!(e.target instanceof Node) || !moreRootRef.current?.contains(e.target))
				setMoreOpen(false);
		}
		function onKeyDown(e: KeyboardEvent) {
			if (e.key !== "Escape") return;
			setMoreOpen(false);
			moreTriggerRef.current?.focus();
		}
		document.addEventListener("mousedown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("mousedown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [moreOpen]);

	const visibleCount = useMemo(() => {
		if (!tabWidths || containerWidth <= 0) return TABS.length;
		return computeVisibleCount(containerWidth, tabWidths, MORE_TRIGGER_RESERVE_PX, TAB_GAP_PX);
	}, [tabWidths, containerWidth]);

	// On an issue detail page with no project key in the URL yet, the
	// project is still unknown — render nothing rather than a stale or
	// guessed one. The header appears once the issue publishes its own
	// project (and the canonical URL gives the path key).
	if (isIssueDetail && !hint) return null;
	// A resolved project that contradicts the URL hint is stale — carried
	// over by client-side navigation from another project — never show it;
	// the effect above is re-resolving the hinted one.
	if (!isAllProjects && hint && project && !matchesHint(project, hint)) return null;

	if (!isAllProjects && !project) {
		return error ? (
			<p role="alert" class="text-danger-text px-3 py-2 text-sm">
				{error}
			</p>
		) : null;
	}

	const overviewHref = isAllProjects
		? "/"
		: project?.slug
			? `/projects/view/${encodeURIComponent(project.slug)}`
			: "/projects/view";

	// Scoped view: every tab carries the current project, so a project's tab
	// shows that project's content instead of the workspace-wide list. Issues
	// filters by project key (`?project=KEY`, read by useIssueFilters); the
	// other pages resolve the current project from `?projectId=`
	// (readUrlProjectId), so they take the project id. Overview is already
	// scoped by its slug path.
	const scopedTabs = project
		? TABS.map((t) => {
				if (t.path === "/projects/view") return { ...t, href: overviewHref };
				if (t.path === "/issues")
					return { ...t, href: `/issues?project=${encodeURIComponent(project.key)}` };
				return { ...t, href: `${t.path}?projectId=${encodeURIComponent(project.id)}` };
			})
		: null;
	const tabs = isAllProjects
		? TABS.map((t) => ({ ...t, href: globalTabHref(t.path) }))
		: (scopedTabs ?? TABS.map((t) => ({ ...t, href: globalTabHref(t.path) })));

	const visibleTabs = tabs.slice(0, visibleCount);
	const overflowTabs = tabs.slice(visibleCount);
	const activeIndex = tabs.findIndex((t) => isTabActive(t.path, activePath));
	const activeInOverflow = activeIndex !== -1 && activeIndex >= visibleCount;

	return (
		<div class="border-b border-border bg-nav-bg">
			<div class="flex items-center gap-2 px-6 pt-3 pb-[0.375rem] max-sm:px-3 max-sm:pt-1.5 max-sm:pb-1">
				<a href={overviewHref} class="no-underline">
					<h2 class="m-0 text-[0.9375rem] max-sm:text-[0.8125rem] font-semibold text-text-base">
						{isAllProjects ? "All Projects" : project?.name}
					</h2>
				</a>
				{!isAllProjects && project && (
					<span class={KEY_BADGE_CLASS} style={projectBadgeStyle(project.color)}>
						{project.key}
					</span>
				)}
			</div>
			<nav
				ref={containerRef}
				class="flex flex-nowrap items-center gap-0.5 px-5 max-sm:px-3"
				aria-label="Project sections"
			>
				{visibleTabs.map((tab, i) => {
					const active = isTabActive(tab.path, activePath);
					return (
						<span
							key={tab.path}
							ref={(el) => {
								tabRefs.current[i] = el;
							}}
							class="inline-flex items-center shrink-0"
						>
							<a
								href={tab.href}
								class={tabClass(active)}
								aria-current={active ? "page" : undefined}
							>
								{tab.label}
							</a>
						</span>
					);
				})}
				{overflowTabs.length > 0 && (
					<div class="relative inline-flex items-center shrink-0" ref={moreRootRef}>
						<button
							type="button"
							ref={moreTriggerRef}
							class={tabClass(activeInOverflow || moreOpen)}
							aria-haspopup="menu"
							aria-expanded={moreOpen}
							aria-controls={moreOpen ? moreMenuId : undefined}
							aria-current={activeInOverflow ? "true" : undefined}
							onClick={() => setMoreOpen((open) => !open)}
						>
							More <ChevronDownIcon className="h-4 w-4" aria-hidden="true" />
						</button>
						{moreOpen && (
							<div
								id={moreMenuId}
								role="menu"
								aria-label="More project sections"
								class="absolute right-0 top-full z-10 mt-1 flex min-w-[10rem] flex-col rounded-md border border-border bg-bg py-1 shadow-md"
							>
								{overflowTabs.map((tab) => {
									const active = isTabActive(tab.path, activePath);
									return (
										<a
											key={tab.path}
											role="menuitem"
											href={tab.href}
											class="flex min-h-11 items-center gap-1.5 px-3 text-sm font-medium text-text-base no-underline hover:bg-surface"
											aria-current={active ? "page" : undefined}
											onClick={() => setMoreOpen(false)}
										>
											{tab.label}
										</a>
									);
								})}
							</div>
						)}
					</div>
				)}
			</nav>
		</div>
	);
}
