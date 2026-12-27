import type { Dispatch, StateUpdater } from "preact/hooks";
import { useEffect } from "preact/hooks";
import { buildFilterUrlQueryString } from "../IssueList-helpers";
import { cleanTagFilter, type TagsMode } from "../saved-views";
import { type SprintChoices, writeChoices } from "../sprint/fields";
import type { DateField } from "./FiltersPopover";
import type { RouteSprint } from "./useIssueFilters";

export function parseListParam(v: string | null): string[] {
	return v ? v.split(",").filter(Boolean) : [];
}

export function parseDateField(v: string | null): DateField {
	return v === "completed" || v === "updated" ? v : "";
}

export function parseTagParams(params: URLSearchParams): string[] {
	return cleanTagFilter(params.getAll("tag"));
}

export function withTagParams(qs: string, tags: readonly string[], mode: TagsMode): string {
	const params = new URLSearchParams(qs);
	params.delete("tag");
	params.delete("tagsMode");
	for (const t of tags) params.append("tag", t);
	if (tags.length > 0 && mode === "any") params.set("tagsMode", "any");
	return params.toString();
}

interface UrlSyncState {
	filterStatuses: string[];
	setFilterStatuses: Dispatch<StateUpdater<string[]>>;
	filterPriorities: string[];
	setFilterPriorities: Dispatch<StateUpdater<string[]>>;
	setFilterProject: Dispatch<StateUpdater<string>>;
	filterEpicId: string;
	setFilterEpicId: Dispatch<StateUpdater<string>>;
	filterSprintId: string;
	setFilterSprintId: Dispatch<StateUpdater<string>>;
	hideEpics: boolean;
	setHideEpics: Dispatch<StateUpdater<boolean>>;
	filterDateField: DateField;
	setFilterDateField: Dispatch<StateUpdater<DateField>>;
	filterDateFrom: string;
	setFilterDateFrom: Dispatch<StateUpdater<string>>;
	filterDateTo: string;
	setFilterDateTo: Dispatch<StateUpdater<string>>;
	filterTags: string[];
	filterTagsMode: TagsMode;
	routeSprint?: RouteSprint | null;
	sprintChoices: SprintChoices;
	/** Set before a change that Back should undo. */
	pushNext: { current: boolean };
}

/**
 * Where the filter state lives in the address bar. Normally the current path plus the
 * query. On a sprint board's pretty path (PROJ-1187) the path already names the project
 * and sprint, so they stay out of the query while that sprint is shown; pick another
 * sprint (or none) and the board moves to /issues?project=KEY&… like any other filter.
 */
export function filterUrl(qs: string, pathname: string, routeSprint?: RouteSprint | null): string {
	if (!routeSprint) return qs ? `?${qs}` : pathname;
	const params = new URLSearchParams(qs);
	const onRoute = params.get("sprintId") === routeSprint.sprintId;
	if (onRoute) {
		params.delete("sprintId");
		params.delete("project");
	} else {
		params.set("project", routeSprint.projectKey);
	}
	const rest = params.toString();
	const path = onRoute ? routeSprint.path : "/issues";
	return rest ? `${path}?${rest}` : path;
}

/** Keeps the URL in sync with filter state (PROJ-60/211/212). */
export function useFilterUrlSync(state: UrlSyncState) {
	const {
		filterStatuses,
		filterPriorities,
		filterEpicId,
		filterSprintId,
		hideEpics,
		filterDateField,
		filterDateFrom,
		filterDateTo,
		filterTags,
		filterTagsMode,
		routeSprint,
		sprintChoices,
		pushNext,
	} = state;

	// PROJ-862: initial state is read from the URL synchronously (useIssueFilters'
	// lazy initialisers), not in a mount effect — the effect ran after the first
	// render, so the first issues request went out with no filters at all.

	// Sync filter state back to URL without page reload.
	useEffect(() => {
		const tagged = withTagParams(
			buildFilterUrlQueryString(window.location.search, {
				filterStatuses,
				filterPriorities,
				filterEpicId,
				filterSprintId,
				hideEpics,
				filterDateField,
				filterDateFrom,
				filterDateTo,
			}),
			filterTags,
			filterTagsMode
		);
		const url = filterUrl(
			writeChoices(tagged, sprintChoices),
			window.location.pathname,
			routeSprint
		);
		// PROJ-1281: a new entry keeps history.state, so Astro's router reloads the page on Back.
		if (pushNext.current) history.pushState(history.state, "", url);
		else history.replaceState(history.state, "", url);
		pushNext.current = false;
	}, [
		filterStatuses,
		filterPriorities,
		filterEpicId,
		filterSprintId,
		hideEpics,
		filterDateField,
		filterDateFrom,
		filterDateTo,
		filterTags,
		filterTagsMode,
		routeSprint,
		sprintChoices,
		pushNext,
	]);
}
