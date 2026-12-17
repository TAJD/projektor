import type { Dispatch, StateUpdater } from "preact/hooks";
import { useEffect } from "preact/hooks";
import { buildFilterUrlQueryString } from "../IssueList-helpers";
import { cleanTagFilter, type TagsMode } from "../saved-views";
import type { DateField } from "./FiltersPopover";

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
	} = state;

	// PROJ-862: initial state is read from the URL synchronously (useIssueFilters'
	// lazy initialisers), not in a mount effect — the effect ran after the first
	// render, so the first issues request went out with no filters at all.

	// Sync filter state back to URL without page reload.
	useEffect(() => {
		const qs = withTagParams(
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
		history.replaceState(history.state, "", qs ? `?${qs}` : window.location.pathname);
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
	]);
}
