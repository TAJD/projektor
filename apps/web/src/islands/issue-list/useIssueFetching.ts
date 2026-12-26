import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { apiFetch } from "../../utils/api-client";
import type { Issue } from "../board-utils";
import { buildFilterQueryParams, type FilterQueryFilters } from "../IssueList-helpers";
import type { TagsMode } from "../saved-views";
import type { ProjectMeta } from "./types";
import type { ViewMode } from "./types-view";

type FilterInputs = FilterQueryFilters & {
	filterTags?: readonly string[];
	filterTagsMode?: TagsMode;
	orderBy?: "created" | "rank";
};

export function applyTagFilterParams(
	qs: URLSearchParams,
	tags: readonly string[] | undefined,
	mode: TagsMode | undefined
): URLSearchParams {
	if (!tags || tags.length === 0) return qs;
	if (tags.length === 1 && tags[0].includes(",")) qs.append("labels", JSON.stringify(tags));
	else for (const t of tags) qs.append("labels", t);
	if (mode === "any" && tags.length > 1) qs.set("labelsMode", "any");
	return qs;
}

// PROJ-862: board/backlog page through at most this many 100-issue pages (5,000 issues).
const BOARD_MAX_PAGES = 50;
// Board/backlog walks can issue up to ~100 sequential page reads. Live hints arrive in
// bursts, so consecutive live reconciles never overlap and are spaced at least this far
// apart; the newest queued hint still gets one final walk.
export const LIVE_REFRESH_MIN_INTERVAL_MS = 1_000;

type IssuePage = {
	items: Issue[];
	nextCursor: string | number | null;
	total: number | null;
};

const EXPLICIT_FILTER_KEYS = [
	"statusIds",
	"completedAfter",
	"completedBefore",
	"updatedAfter",
	"updatedBefore",
];
const DONE_WINDOW_SECONDS = 14 * 24 * 60 * 60;

function appendUnique(prev: Issue[], next: Issue[]): Issue[] {
	const seen = new Set(prev.map((i) => i.id));
	return [...prev, ...next.filter((i) => !seen.has(i.id) && seen.add(i.id))];
}

function planWalks(view: ViewMode, base: URLSearchParams): URLSearchParams[] {
	if (view === "list" || EXPLICIT_FILTER_KEYS.some((k) => base.has(k))) return [base];
	const open = new URLSearchParams(base);
	open.set("open", "true");
	if (view === "backlog") return [open];
	const done = new URLSearchParams(base);
	done.set("category", "done");
	done.set("completedAfter", String(Math.floor(Date.now() / 1000) - DONE_WINDOW_SECONDS));
	return [open, done];
}

/** Owns the paginated issue set: fetching, "Load more", and loading/error state (PROJ-201/211). */
export function useIssueFetching(
	workspaceSlug: string | undefined,
	view: ViewMode,
	filters: FilterInputs,
	projects: ProjectMeta[],
	taskTypes: Array<{ id: string; key: string; name: string }>,
	lookupsReady = true
) {
	const [issues, setIssues] = useState<Issue[]>([]);
	// Read inside callbacks that must see the currently rendered rows without becoming
	// a dependency of the callback (a live refresh preserves the loaded depth).
	const issuesRef = useRef<Issue[]>([]);
	issuesRef.current = issues;
	const [loading, setLoading] = useState(true);
	const hasLoadedOnce = useRef(false);
	// Guards against out-of-order responses when filters change rapidly: only the
	// response from the most recently issued fetchIssues call is applied.
	const fetchSeq = useRef(0);
	const [error, setError] = useState<string | null>(null);
	// Pagination (PROJ-201/303): list view loads 30 at a time and appends automatically
	// as the user scrolls near the bottom (see useInfiniteScroll / ListSection).
	const [nextCursor, setNextCursor] = useState<string | number | null>(null);
	const [loadingMore, setLoadingMore] = useState(false);
	// Real total matching the current filters (server-computed), not just how many
	// have been loaded so far — PROJ-303: the header count must never look capped.
	const [total, setTotal] = useState(0);

	// Build the filter query params shared by the initial fetch and "Load more"
	// (everything except limit/cursor, which the callers set). Keyed on the
	// *serialized* params, not input identities: the filter arrays and lookup
	// lists get fresh identities on mount/arrival without changing the resulting
	// query, and each identity change used to refire the issues fetch — 4
	// byte-identical GETs per page load.
	const filterParams = applyTagFilterParams(
		buildFilterQueryParams(filters, projects, taskTypes),
		filters.filterTags,
		filters.filterTagsMode
	);
	if (filters.orderBy === "rank") filterParams.set("orderBy", "rank");
	const filterQs = filterParams.toString();
	const buildFilterParams = useCallback(() => new URLSearchParams(filterQs), [filterQs]);
	// The refresh scheduler may fire from an earlier render's closure; compare against the
	// latest query so a stale trailing run cannot fetch an obsolete filter set.
	const activeFilterRef = useRef(filterQs);
	activeFilterRef.current = filterQs;

	// List view paginates 30 at a time (PROJ-201). Board/backlog operate on the
	// whole working set, so they request a larger page.
	const pageSize = view === "list" ? 30 : 100;

	const fetchIssues = useCallback(async () => {
		const seq = ++fetchSeq.current;
		setLoading(true);
		setError(null);
		try {
			const base = buildFilterParams();
			base.set("limit", String(pageSize));
			const walks = planWalks(view, base);
			const pages = await Promise.all(
				walks.map((qs) => apiFetch<IssuePage>(`/api/issues?${qs.toString()}`, { workspaceSlug }))
			);
			if (seq !== fetchSeq.current) return; // superseded by a newer request
			setIssues(
				walks.length === 1
					? pages[0].items
					: appendUnique(
							[],
							pages.flatMap((p) => p.items)
						)
			);
			setNextCursor(pages[0].nextCursor ?? null);
			setTotal(pages.reduce((sum, p) => sum + (p.total ?? p.items.length), 0));
			hasLoadedOnce.current = true;
			// PROJ-862: board and backlog show the whole working set — keep paging
			// (the API caps a page at 100) instead of silently stopping at 100.
			if (view !== "list" && pages.some((p) => p.nextCursor != null)) {
				setLoading(false);
				await loadRemainingPages(
					walks,
					pages.map((p) => p.nextCursor ?? null),
					seq
				);
			}
		} catch (e) {
			if (seq !== fetchSeq.current) return;
			setError(String(e));
		} finally {
			if (seq === fetchSeq.current) setLoading(false);
		}
	}, [workspaceSlug, buildFilterParams, pageSize, view]);

	async function loadRemainingPages(
		bases: URLSearchParams[],
		firsts: Array<string | number | null>,
		seq: number
	) {
		setLoadingMore(true);
		try {
			for (let i = 0; i < bases.length; i++) {
				let cursor = firsts[i];
				setNextCursor(cursor);
				for (let page = 0; cursor != null && page < BOARD_MAX_PAGES; page++) {
					const qs = new URLSearchParams(bases[i]);
					qs.set("cursor", String(cursor));
					const data: IssuePage = await apiFetch(`/api/issues?${qs.toString()}`, {
						workspaceSlug,
					});
					if (seq !== fetchSeq.current) return;
					setIssues((prev) => appendUnique(prev, data.items));
					cursor = data.nextCursor ?? null;
					setNextCursor(cursor);
				}
			}
		} finally {
			if (seq === fetchSeq.current) setLoadingMore(false);
		}
	}

	const loadMore = useCallback(async () => {
		if (nextCursor == null || loadingMore) return;
		setLoadingMore(true);
		setError(null);
		try {
			const qs = buildFilterParams();
			qs.set("limit", String(pageSize));
			qs.set("cursor", String(nextCursor));
			const data = await apiFetch<{
				items: Issue[];
				nextCursor: string | number | null;
				total: number | null;
			}>(`/api/issues?${qs.toString()}`, {
				workspaceSlug,
			});
			// A page can repeat a loaded issue (one moved or created since the last page): keep
			// the loaded copy, which carries any local edit.
			setIssues((prev) => {
				const loaded = new Set(prev.map((i) => i.id));
				return [...prev, ...data.items.filter((i) => !loaded.has(i.id))];
			});
			setNextCursor(data.nextCursor ?? null);
			// PROJ-857: later pages return total: null — keep the first page's count.
			setTotal((prev) => data.total ?? prev);
		} catch (e) {
			setError(String(e));
		} finally {
			setLoadingMore(false);
		}
	}, [workspaceSlug, buildFilterParams, pageSize, nextCursor, loadingMore]);

	// Live refresh scheduling: one walk in flight, one trailing walk at most, and a
	// minimum spacing between walk starts. Waiters resolve when the final trailing walk
	// has settled, so callers see a consistent final state.
	const refreshInFlight = useRef(false);
	const refreshQueued = useRef(false);
	const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const refreshStartedAt = useRef(0);
	const refreshWaiters = useRef<Array<() => void>>([]);
	const settleRefreshWaiters = useCallback(() => {
		const waiters = refreshWaiters.current;
		refreshWaiters.current = [];
		for (const resolve of waiters) resolve();
	}, []);

	/**
	 * Live-view reconcile: reread the current query at the depth already on screen.
	 * Unlike fetchIssues it never flips `loading`, so cards and scroll position stay put
	 * while the authoritative rows, total and next cursor update.
	 *
	 * List view refetches exactly as many pages as are loaded (a burst of new issues
	 * shifts rows, so the loaded window is recomputed server-side); board and backlog
	 * already own the whole working set, so their full page walk is repeated.
	 */
	const runRefresh = useCallback(async (): Promise<void> => {
		if (!hasLoadedOnce.current || activeFilterRef.current !== filterQs) {
			settleRefreshWaiters();
			return;
		}
		refreshInFlight.current = true;
		refreshStartedAt.current = Date.now();
		try {
			const seq = ++fetchSeq.current;
			const base = buildFilterParams();
			base.set("limit", String(pageSize));
			const walks = planWalks(view, base);
			const targetRows =
				view === "list" ? Math.max(issuesRef.current.length, pageSize) : Number.POSITIVE_INFINITY;
			const seen = new Set<string>();
			const items: Issue[] = [];
			let total = 0;
			let next: string | number | null = null;
			for (const walk of walks) {
				let cursor: string | number | null = null;
				let firstPage = true;
				for (let page = 0; page < BOARD_MAX_PAGES; page++) {
					const qs = new URLSearchParams(walk);
					if (cursor != null) qs.set("cursor", String(cursor));
					const data: IssuePage = await apiFetch(`/api/issues?${qs.toString()}`, {
						workspaceSlug,
					});
					if (seq !== fetchSeq.current) return;
					if (firstPage) total += data.total ?? data.items.length;
					firstPage = false;
					for (const item of data.items) {
						if (seen.has(item.id)) continue;
						seen.add(item.id);
						items.push(item);
					}
					next = data.nextCursor ?? null;
					if (next == null) break;
					if (items.length >= targetRows) break;
					cursor = next;
				}
			}
			setIssues(items);
			setNextCursor(next);
			setTotal(total);
			setError(null);
		} catch {
			// Keep the last loaded state; the next hint, reconnect or explicit retry tries again.
		} finally {
			refreshInFlight.current = false;
			if (refreshQueued.current) {
				refreshQueued.current = false;
				const wait = LIVE_REFRESH_MIN_INTERVAL_MS - (Date.now() - refreshStartedAt.current);
				if (wait > 0) {
					refreshTimer.current = setTimeout(() => {
						refreshTimer.current = null;
						refreshQueued.current = false;
						void runRefresh();
					}, wait);
				} else {
					void runRefresh();
				}
			} else {
				settleRefreshWaiters();
			}
		}
	}, [workspaceSlug, buildFilterParams, filterQs, pageSize, view, settleRefreshWaiters]);

	const refreshIssues = useCallback((): Promise<void> => {
		if (!hasLoadedOnce.current) return Promise.resolve();
		if (refreshInFlight.current || refreshTimer.current !== null) {
			// Coalesce into the single trailing walk.
			refreshQueued.current = true;
			return new Promise((resolve) => refreshWaiters.current.push(resolve));
		}
		const wait = LIVE_REFRESH_MIN_INTERVAL_MS - (Date.now() - refreshStartedAt.current);
		if (wait > 0) {
			refreshQueued.current = true;
			refreshTimer.current = setTimeout(() => {
				refreshTimer.current = null;
				refreshQueued.current = false;
				void runRefresh();
			}, wait);
			return new Promise((resolve) => refreshWaiters.current.push(resolve));
		}
		return runRefresh();
	}, [runRefresh]);

	// A filter change supersedes any pending trailing live refresh; the filter-driven
	// fetchIssues call already reloads the authoritative set for the new query.
	useEffect(() => {
		if (refreshTimer.current !== null) {
			clearTimeout(refreshTimer.current);
			refreshTimer.current = null;
		}
		refreshQueued.current = false;
		settleRefreshWaiters();
	}, [filterQs, settleRefreshWaiters]);

	useEffect(
		() => () => {
			if (refreshTimer.current !== null) {
				clearTimeout(refreshTimer.current);
				refreshTimer.current = null;
			}
			refreshQueued.current = false;
			settleRefreshWaiters();
		},
		[settleRefreshWaiters]
	);

	useEffect(() => {
		if (!lookupsReady) return;
		fetchIssues();
	}, [fetchIssues, lookupsReady]);

	return {
		issues,
		setIssues,
		loading,
		hasLoadedOnce,
		error,
		nextCursor,
		loadingMore,
		total,
		fetchIssues,
		refreshIssues,
		loadMore,
	};
}
