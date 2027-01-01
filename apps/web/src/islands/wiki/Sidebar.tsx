import type { RefObject } from "preact";
import { useEffect, useState } from "preact/hooks";
import { formatNumber, t } from "../../i18n";
import { apiFetch, PROJECTS_PATH } from "../../utils/api-client";
import { usePublicViewer } from "../../utils/public-viewer";
import type { ProjectLookup as ProjectOption } from "../board-utils";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { ChevronRightIcon, PlusIcon } from "../ui/icons";
import type { SelectOption } from "../ui/Select";
import Select from "../ui/Select";
import { WIKI_STATUS_FILTER_OPTIONS } from "./filter-options";
import { FilteredPagesList, PageTreeList, SearchResultsList, StalePagesList } from "./SidebarLists";
import type { SearchResult, StalePageItem, TreeNode, WikiListItem } from "./types";

// Switching the wiki's project is a full navigation, not an in-place swap.
function useProjects(workspaceSlug: string | undefined) {
	const [projects, setProjects] = useState<ProjectOption[]>([]);

	useEffect(() => {
		apiFetch<ProjectOption[]>(PROJECTS_PATH, { workspaceSlug })
			.then((list) => setProjects(Array.isArray(list) ? list : []))
			.catch(() => {});
	}, [workspaceSlug]);

	return projects;
}

function ScopeControl({
	workspaceSlug,
	projectId,
}: {
	workspaceSlug: string | undefined;
	projectId: string;
}) {
	const projects = useProjects(workspaceSlug);
	const options: SelectOption[] = projects.map((p) => ({
		value: p.id,
		label: `${p.key} — ${p.name}`,
	}));

	return (
		<div class="mb-3">
			<p class="m-0 mb-1 text-xs text-text-muted">{t("wiki.scope")}</p>
			<Select
				value={projectId}
				options={options}
				ariaLabel={t("wiki.projectScope")}
				onChange={(value) => {
					window.location.href = `/wiki?projectId=${encodeURIComponent(value)}`;
				}}
			/>
		</div>
	);
}

// PROJ-488: type/status dropdowns + a comma-separated tags text filter, shared between
// the sidebar's filtered browse view and (via useWikiSearch) text search.
function WikiFilterBar({
	filterType,
	onFilterTypeChange,
	typeOptions,
	filterStatus,
	onFilterStatusChange,
	filterTags,
	onFilterTagsChange,
}: {
	filterType: string;
	onFilterTypeChange: (v: string) => void;
	typeOptions: SelectOption[];
	filterStatus: string;
	onFilterStatusChange: (v: string) => void;
	filterTags: string;
	onFilterTagsChange: (v: string) => void;
}) {
	// Folded by default so the page tree — what you came for — sits near the top;
	// opens itself whenever a filter is active so a narrowed list is never a mystery.
	const activeCount = [filterType, filterStatus, filterTags.trim()].filter(Boolean).length;
	return (
		<details class="wiki-filters mb-3 group" open={activeCount > 0}>
			<summary class="cursor-pointer select-none text-ui text-text-muted py-1 list-none flex items-center gap-1.5">
				<span aria-hidden="true" class="inline-flex transition-transform group-open:rotate-90">
					<ChevronRightIcon className="h-4 w-4" aria-hidden="true" />
				</span>
				{t("common.filters")}
				{activeCount > 0 && (
					<Badge class="ml-1 badge-pill bg-accent text-on-accent">
						{formatNumber(activeCount)}
					</Badge>
				)}
			</summary>
			<div class="mt-1.5 flex flex-col gap-1.5">
				<Select
					value={filterType}
					options={typeOptions}
					ariaLabel={t("wiki.filterByType")}
					onChange={onFilterTypeChange}
				/>
				<Select
					value={filterStatus}
					options={WIKI_STATUS_FILTER_OPTIONS}
					ariaLabel={t("wiki.filterByStatus")}
					onChange={onFilterStatusChange}
				/>
				<Input
					type="text"
					value={filterTags}
					onInput={(e) => onFilterTagsChange((e.target as HTMLInputElement).value)}
					placeholder={t("wiki.filterByTagsPlaceholder")}
					class="w-full"
					aria-label={t("wiki.filterByTags")}
				/>
			</div>
		</details>
	);
}

export function WikiSidebar({
	workspaceSlug,
	projectId,
	searchQuery,
	onSearchQueryChange,
	searchResults,
	searchLoading,
	treeLoading,
	pageTree,
	slug,
	onNavigate,
	onCreate,
	filterType,
	onFilterTypeChange,
	typeOptions,
	filterStatus,
	onFilterStatusChange,
	filterTags,
	onFilterTagsChange,
	hasActiveFilters,
	filteredResults,
	filteredLoading,
	staleOpen,
	onToggleStale,
	stalePages,
	staleLoading,
	drawerOpen,
	isMobile,
	sidebarRef,
}: {
	workspaceSlug: string | undefined;
	projectId: string;
	searchQuery: string;
	onSearchQueryChange: (value: string) => void;
	searchResults: SearchResult[];
	searchLoading: boolean;
	treeLoading: boolean;
	pageTree: TreeNode[];
	slug: string;
	onNavigate: (slug: string) => void;
	onCreate: () => void;
	filterType: string;
	onFilterTypeChange: (v: string) => void;
	typeOptions: SelectOption[];
	filterStatus: string;
	onFilterStatusChange: (v: string) => void;
	filterTags: string;
	onFilterTagsChange: (v: string) => void;
	hasActiveFilters: boolean;
	filteredResults: WikiListItem[];
	filteredLoading: boolean;
	staleOpen: boolean;
	onToggleStale: (open: boolean) => void;
	stalePages: StalePageItem[];
	staleLoading: boolean;
	// PROJ-664: below 640px this aside becomes an off-canvas drawer (see
	// WikiPageShell) instead of stacking full-width in flow above the article.
	drawerOpen: boolean;
	// PROJ-806: whether the drawer is acting as a drawer at all (mobile viewport) — on
	// desktop the sidebar is always in normal flow and must never be inert, even though
	// `drawerOpen` itself stays false there (it's only ever opened via the mobile trigger).
	isMobile: boolean;
	sidebarRef: RefObject<HTMLElement>;
}) {
	const asideClass = [
		"w-[240px] shrink-0 bg-surface border-r border-border p-4 overflow-y-auto",
		"wiki-sidebar",
		drawerOpen ? "wiki-sidebar-open" : "",
	].join(" ");
	const isPublicViewer = usePublicViewer(workspaceSlug);
	return (
		<aside
			id="wiki-page-tree"
			class={asideClass}
			aria-label={t("wiki.pagesSidebar")}
			ref={sidebarRef}
			inert={isMobile && !drawerOpen}
		>
			<ScopeControl workspaceSlug={workspaceSlug} projectId={projectId} />
			{!isPublicViewer && (
				<Button variant="primary" onClick={onCreate} class="w-full mb-4">
					<PlusIcon className="h-4 w-4" aria-hidden="true" /> {t("wiki.newPage")}
				</Button>
			)}
			<Input
				type="search"
				value={searchQuery}
				onInput={(e) => onSearchQueryChange((e.target as HTMLInputElement).value)}
				placeholder={t("wiki.searchPlaceholder")}
				class="w-full mb-3"
				aria-label={t("wiki.searchLabel")}
			/>
			<WikiFilterBar
				filterType={filterType}
				onFilterTypeChange={onFilterTypeChange}
				typeOptions={typeOptions}
				filterStatus={filterStatus}
				onFilterStatusChange={onFilterStatusChange}
				filterTags={filterTags}
				onFilterTagsChange={onFilterTagsChange}
			/>
			{searchQuery.trim() ? (
				<SearchResultsList
					loading={searchLoading}
					results={searchResults}
					onSelect={(s) => {
						onSearchQueryChange("");
						onNavigate(s);
					}}
				/>
			) : hasActiveFilters ? (
				<FilteredPagesList
					loading={filteredLoading}
					results={filteredResults}
					onSelect={onNavigate}
				/>
			) : (
				<PageTreeList loading={treeLoading} tree={pageTree} slug={slug} onNavigate={onNavigate} />
			)}
			<details
				class="mt-3 pt-3 border-t border-border"
				open={staleOpen}
				// biome-ignore lint/suspicious/noExplicitAny: Preact's JSX types don't declare onToggle on <details>
				onToggle={((e: any) => onToggleStale(e.currentTarget.open)) as any}
			>
				<summary class="cursor-pointer text-ui text-text-muted select-none py-1">
					{t("wiki.needsVerification")}
				</summary>
				<div class="pt-2">
					<StalePagesList loading={staleLoading} results={stalePages} onSelect={onNavigate} />
				</div>
			</details>
		</aside>
	);
}
