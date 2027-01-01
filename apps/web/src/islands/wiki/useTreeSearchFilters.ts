import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
	ensureProjectResolved,
	resolvedProjectId,
	useProjectPickerRedirect,
} from "../../lib/project-context";
import { apiFetch } from "../../utils/api-client";
import { readUrlProjectId } from "../../utils/resolve-project-id";
import { buildTypeFilterOptions } from "./filter-options";
import { collectTreeTypes, flattenTree } from "./tree";
import type {
	FlatEntry,
	SearchResult,
	StalePageItem,
	TreeNode,
	WikiListItem,
	WikiPageData,
} from "./types";
import { slugFromPathname } from "./usePageData";

function onWikiIndex(slug: string): boolean {
	return (
		!slug &&
		!new URLSearchParams(window.location.search).get("slug") &&
		!slugFromPathname(window.location.pathname)
	);
}

export function useWikiScope(
	workspaceSlug: string | undefined,
	projectIdProp: string | undefined,
	page: Pick<WikiPageData, "project_id"> | null | undefined,
	slug: string
): string | undefined {
	const waitingForPage = page === undefined;
	const hint = page?.project_id || readUrlProjectId();

	useEffect(() => {
		if (projectIdProp || waitingForPage) return;
		ensureProjectResolved(workspaceSlug, hint);
	}, [workspaceSlug, projectIdProp, waitingForPage, hint]);

	const projectId = projectIdProp || (waitingForPage ? undefined : resolvedProjectId(hint));
	useProjectPickerRedirect(projectId === null && onWikiIndex(slug) ? null : undefined);
	return projectId === undefined ? undefined : (projectId ?? "");
}

export function useWikiTree(workspaceSlug: string | undefined, projectId: string | undefined) {
	const [pageTree, setPageTree] = useState<TreeNode[]>([]);
	const [pageMap, setPageMap] = useState<Record<string, FlatEntry>>({});
	const [treeLoading, setTreeLoading] = useState(false);

	const fetchTree = useCallback(async () => {
		if (!projectId) return;
		setTreeLoading(true);
		try {
			const data = await apiFetch<TreeNode[]>(`/api/wiki/tree?${wikiScopeParams(projectId)}`, {
				workspaceSlug,
			});
			const tree = Array.isArray(data) ? data : [];
			setPageTree(tree);
			setPageMap(flattenTree(tree));
		} catch {
			// non-fatal
		} finally {
			setTreeLoading(false);
		}
	}, [workspaceSlug, projectId]);

	useEffect(() => {
		fetchTree();
	}, [fetchTree]);

	return { pageTree, pageMap, treeLoading, fetchTree };
}

// PROJ-489 (R7): the list_stale_pages maintenance queue, shown as a collapsible section
// in the sidebar — fetched lazily (only once expanded) since most sessions won't open it.
export function useWikiStalePages(
	workspaceSlug: string | undefined,
	projectId: string | undefined
) {
	const [staleOpen, setStaleOpen] = useState(false);
	const [stalePages, setStalePages] = useState<StalePageItem[]>([]);
	const [staleLoading, setStaleLoading] = useState(false);

	useEffect(() => {
		if (!staleOpen || !projectId) return;
		let cancelled = false;
		setStaleLoading(true);
		apiFetch<StalePageItem[]>(`/api/wiki/stale-pages?${wikiScopeParams(projectId)}`, {
			workspaceSlug,
		})
			.then((data) => {
				if (!cancelled) setStalePages(Array.isArray(data) ? data : []);
			})
			.catch(() => {
				if (!cancelled) setStalePages([]);
			})
			.finally(() => {
				if (!cancelled) setStaleLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [staleOpen, workspaceSlug, projectId]);

	return { staleOpen, setStaleOpen, stalePages, staleLoading };
}

export function wikiScopeParams(projectId: string): URLSearchParams {
	return new URLSearchParams({ projectId });
}

function appendWikiFilterParams(
	qs: URLSearchParams,
	{
		projectId,
		filterType,
		filterStatus,
		filterTags,
	}: { projectId: string; filterType: string; filterStatus: string; filterTags: string }
) {
	qs.set("projectId", projectId);
	if (filterType) qs.set("type", filterType);
	if (filterStatus) qs.set("status", filterStatus);
	if (filterTags.trim()) qs.set("tags", filterTags);
}

// PROJ-488: type/status/tags filters shared between the sidebar's filtered browse view
// (no search query — a flat list from listWikiPages) and text search below (combined
// with the FTS query via search_wiki's own type/status/tags params).
export function useWikiFilters(
	workspaceSlug: string | undefined,
	projectId: string | undefined,
	pageTree: readonly TreeNode[]
) {
	const [filterType, setFilterType] = useState("");
	const [filterStatus, setFilterStatus] = useState("");
	const [filterTags, setFilterTags] = useState("");
	const [filteredResults, setFilteredResults] = useState<WikiListItem[]>([]);
	const [filteredLoading, setFilteredLoading] = useState(false);
	// PROJ-805: clearing the debounce timer stops a request that hasn't fired yet, but
	// not one already in flight — a slow response for an earlier filter combination
	// could still land after (and overwrite the results of) a faster, newer one. Each
	// debounced fire takes a ticket; only the response whose ticket is still the latest
	// gets applied. The effect cleanup also advances the ticket, so an in-flight
	// response is dropped as soon as *any* input changes — including while the next
	// debounce is still pending, or after the filters are cleared entirely.
	const filterRequestRef = useRef(0);

	const hasActiveFilters = Boolean(filterType || filterStatus || filterTags.trim());

	// PROJ-514: discover any non-well-known `type` values present in the workspace so
	// the sidebar dropdown can offer them, derived from the tree useWikiTree already
	// fetched (getWikiTree now selects `type`) instead of a second, unfiltered fetch.
	const typeOptions = useMemo(() => buildTypeFilterOptions(collectTreeTypes(pageTree)), [pageTree]);

	useEffect(() => {
		if (!hasActiveFilters || !projectId) {
			setFilteredResults([]);
			// A request dropped by the previous run's cleanup never clears this itself.
			setFilteredLoading(false);
			return;
		}
		setFilteredLoading(true);
		const timer = setTimeout(async () => {
			const ticket = ++filterRequestRef.current;
			try {
				const qs = new URLSearchParams();
				appendWikiFilterParams(qs, { projectId, filterType, filterStatus, filterTags });
				const data = await apiFetch<WikiListItem[]>(`/api/wiki?${qs}`, { workspaceSlug });
				if (ticket !== filterRequestRef.current) return;
				setFilteredResults(Array.isArray(data) ? data : []);
			} catch {
				// non-fatal
			} finally {
				if (ticket === filterRequestRef.current) setFilteredLoading(false);
			}
		}, 300);
		return () => {
			clearTimeout(timer);
			filterRequestRef.current++;
		};
	}, [filterType, filterStatus, filterTags, workspaceSlug, projectId, hasActiveFilters]);

	return {
		filterType,
		setFilterType,
		filterStatus,
		setFilterStatus,
		filterTags,
		setFilterTags,
		filteredResults,
		filteredLoading,
		hasActiveFilters,
		typeOptions,
	};
}

export function useWikiSearch(
	workspaceSlug: string | undefined,
	projectId: string | undefined,
	filters: Readonly<{ filterType: string; filterStatus: string; filterTags: string }>
) {
	const [searchQuery, setSearchQuery] = useState("");
	const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
	const [searchLoading, setSearchLoading] = useState(false);
	const { filterType, filterStatus, filterTags } = filters;
	// PROJ-805: same stale-response guard as useWikiFilters above — a slow response for
	// an earlier query could otherwise overwrite a faster, newer one's results, or
	// repopulate the list after the query was cleared. Cleanup advances the ticket too.
	const searchRequestRef = useRef(0);

	useEffect(() => {
		if (!searchQuery.trim() || !projectId) {
			setSearchResults([]);
			// A request dropped by the previous run's cleanup never clears this itself.
			setSearchLoading(false);
			return;
		}
		setSearchLoading(true);
		const timer = setTimeout(async () => {
			const ticket = ++searchRequestRef.current;
			try {
				const qs = new URLSearchParams({ q: searchQuery });
				appendWikiFilterParams(qs, { projectId, filterType, filterStatus, filterTags });
				const data = await apiFetch<SearchResult[]>(`/api/wiki/search?${qs}`, { workspaceSlug });
				if (ticket !== searchRequestRef.current) return;
				setSearchResults(Array.isArray(data) ? data : []);
			} catch {
				// non-fatal
			} finally {
				if (ticket === searchRequestRef.current) setSearchLoading(false);
			}
		}, 300);
		return () => {
			clearTimeout(timer);
			searchRequestRef.current++;
		};
	}, [searchQuery, workspaceSlug, projectId, filterType, filterStatus, filterTags]);

	return { searchQuery, setSearchQuery, searchResults, searchLoading };
}
