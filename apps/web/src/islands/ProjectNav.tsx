import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { locale, type MessageKey, renderUiError, setDocumentTitle, t } from "../i18n";
import {
	currentProject,
	ensureProjectResolved,
	type ProjectSummary,
	resolvedProjectError,
	URL_CANONICALISED,
	useRecordProjectView,
} from "../lib/project-context";
import { projectBadgeStyle } from "../utils/project-color";
import { Badge } from "./ui/Badge";
import { FormError } from "./ui/FormError";
import { ChevronDownIcon } from "./ui/icons";

interface Props {
	workspaceSlug?: string;
	pageLabel?: string;
	/** Preferred over `pageLabel`: lets the title follow the selected language. */
	pageLabelKey?: MessageKey;
}

const TABS: Array<{ labelKey: MessageKey; path: string }> = [
	{ labelKey: "pages.tabs.overview", path: "/projects/view" },
	{ labelKey: "pages.tabs.issues", path: "/issues" },
	{ labelKey: "pages.tabs.wiki", path: "/wiki" },
	{ labelKey: "pages.tabs.sprints", path: "/sprints" },
	{ labelKey: "pages.tabs.epics", path: "/epics" },
	{ labelKey: "pages.tabs.metrics", path: "/metrics" },
	{ labelKey: "pages.tabs.feedback", path: "/feedback" },
];

const KEY_BADGE_CLASS = "font-mono font-medium bg-surface border border-border text-text-muted";

const TAB_BASE_CLASS =
	"inline-flex items-center shrink-0 whitespace-nowrap px-3 py-2 rounded-t-md text-sm font-medium no-underline" +
	" border border-b-0 -mb-px transition-[color,background] duration-100 max-sm:px-2.5 max-sm:py-1.5" +
	" max-sm:text-ui";

function tabClass(active: boolean): string {
	return `${TAB_BASE_CLASS} ${
		active
			? "text-accent bg-bg border-border font-semibold"
			: "text-text-muted border-transparent hover:text-text-base hover:bg-surface"
	}`;
}

// PROJ-1187: a sprint board's pretty path. Inlined like the issue-path regex below: importing
// utils/issue-url here would split it into a chunk every page loads up front.
const SPRINT_PATH = /^\/projects\/([A-Za-z][A-Za-z0-9]*)\/sprints\/\d{1,9}(?:\/|$)/;

function isTabActive(path: string, activePath: string): boolean {
	if (path === "/projects/view") {
		return activePath === "/projects/view" || activePath.startsWith("/projects/view/");
	}
	if (path === "/issues" && SPRINT_PATH.test(activePath)) return true;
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

export default function ProjectNav({ workspaceSlug, pageLabel, pageLabelKey }: Props) {
	const currentLocale = locale.value;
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
		const readUrl = () => {
			setActivePath(window.location.pathname);
			setSearch(window.location.search);
		};
		readUrl();
		window.addEventListener(URL_CANONICALISED, readUrl);
		return () => window.removeEventListener(URL_CANONICALISED, readUrl);
	}, []);

	const pathname = search === null ? "" : activePath.replace(/\/+$/, "") || "/";

	// The issue detail pretty path carries the issue's own project key. The
	// same pretty URL is served as /issues/view by the Worker's fallback, where
	// the key arrives once the issue loads and canonicalises the address bar;
	// until then there is no hint at all.
	const issuePathKey =
		search === null
			? null
			: (activePath.match(/^\/projects\/([^/]+)\/issues\/\d+(?:\/|$)/)?.[1] ?? null);
	const isIssueDetail = !!issuePathKey || pathname === "/issues/view";
	// PROJ-1187: a sprint board's pretty path (/projects/KEY/sprints/N/…) names its project
	// too. IssueList sets the tab title to the sprint's name there, so pageLabel doesn't.
	const sprintPathKey =
		search === null ? null : (activePath.match(SPRINT_PATH)?.[1]?.toUpperCase() ?? null);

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
						sprintPathKey ||
						params.get("projectId") ||
						params.get("project") ||
						(!isIssueDetail ? params.get("id") : null)
					);
				})();

	const issuesWithoutProject = !hint && pathname === "/issues";

	const matchesHint = (p: ProjectSummary, h: string) => p.id === h || p.key === h || p.slug === h;

	useEffect(() => {
		if (search === null) return;
		if (issuesWithoutProject) return;
		if (isIssueDetail && !hint) {
			// No project key in the URL yet (the /issues/view?id=… entry,
			// before the issue loads and canonicalises the address bar).
			// The issue's own project arrives via the shared signal, which
			// the issue publishes once loaded.
			return;
		}
		let cancelled = false;
		ensureProjectResolved(
			workspaceSlug,
			hint || null,
			matchesHint,
			!isIssueDetail && !sprintPathKey
		).then(() => {
			if (!cancelled && (pageLabel || pageLabelKey) && !sprintPathKey && currentProject.value) {
				const label = pageLabelKey ? t(pageLabelKey) : pageLabel;
				if (label) {
					setDocumentTitle("pages.projectTitle", {
						page: label,
						project: currentProject.value.name,
					});
				}
			}
		});
		return () => {
			cancelled = true;
		};
	}, [
		workspaceSlug,
		hint,
		pageLabel,
		pageLabelKey,
		currentLocale,
		issuesWithoutProject,
		isIssueDetail,
		search,
		sprintPathKey,
	]);

	const project = currentProject.value;
	const error = resolvedProjectError(hint || null);
	const navShown =
		search !== null &&
		!issuesWithoutProject &&
		!(isIssueDetail && !hint) &&
		!(hint && project && !matchesHint(project, hint));
	const navKey = project && navShown ? project.id : null;
	useRecordProjectView(workspaceSlug, navKey);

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

	if (search === null) return null;
	if (issuesWithoutProject) return null;
	// On an issue detail page with no project key in the URL yet, the
	// project is still unknown — render nothing rather than a stale or
	// guessed one. The header appears once the issue publishes its own
	// project (and the canonical URL gives the path key).
	if (isIssueDetail && !hint) return null;
	// A resolved project that contradicts the URL hint is stale — carried
	// over by client-side navigation from another project — never show it;
	// the effect above is re-resolving the hinted one.
	if (hint && project && !matchesHint(project, hint)) return null;

	if (!project) {
		return error ? <FormError class="px-3 py-2">{renderUiError(error)}</FormError> : null;
	}

	const overviewHref = project.slug
		? `/projects/view/${encodeURIComponent(project.slug)}`
		: "/projects/view";

	// Every tab carries the current project. Issues filters by project key
	// (`?project=KEY`, read by useIssueFilters); the other pages resolve the
	// current project from `?projectId=` (readUrlProjectId), so they take the
	// project id. Overview is already scoped by its slug path.
	const tabs = TABS.map((tab) => {
		const label = t(tab.labelKey);
		if (tab.path === "/projects/view") return { ...tab, label, href: overviewHref };
		if (tab.path === "/issues")
			return { ...tab, label, href: `/issues?project=${encodeURIComponent(project.key)}` };
		return { ...tab, label, href: `${tab.path}?projectId=${encodeURIComponent(project.id)}` };
	});

	const visibleTabs = tabs.slice(0, visibleCount);
	const overflowTabs = tabs.slice(visibleCount);
	const activeIndex = tabs.findIndex((t) => isTabActive(t.path, activePath));
	const activeInOverflow = activeIndex !== -1 && activeIndex >= visibleCount;

	return (
		<div class="border-b border-border bg-nav-bg">
			<div class="flex items-center gap-2 px-6 pt-3 pb-[0.375rem] max-sm:px-3 max-sm:pt-1.5 max-sm:pb-1">
				<a href={overviewHref} class="no-underline inline-flex items-center min-h-6">
					<h2 class="m-0 text-sm max-sm:text-ui font-semibold text-text-base">{project.name}</h2>
				</a>
				<Badge class={KEY_BADGE_CLASS} style={projectBadgeStyle(project.color)}>
					{project.key}
				</Badge>
			</div>
			<nav
				ref={containerRef}
				class="flex flex-nowrap items-center gap-0.5 px-5 max-sm:px-3"
				aria-label={t("pages.tabs.sectionsAriaLabel")}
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
							{t("pages.tabs.more")} <ChevronDownIcon className="h-4 w-4" aria-hidden="true" />
						</button>
						{moreOpen && (
							<div
								id={moreMenuId}
								role="menu"
								aria-label={t("pages.tabs.moreAriaLabel")}
								class="absolute right-0 top-full z-10 mt-1 flex min-w-[10rem] flex-col rounded-md border border-border bg-bg py-1 shadow-elevation-md"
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
