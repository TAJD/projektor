import { useRef, useState } from "preact/hooks";
import type { SortKey } from "../board-utils";
import { parseTagsMode, type SavedViewFilters, type TagsMode } from "../saved-views";
import { readChoices, type SprintChoices, sameChoices } from "../sprint/fields";
import type { DateField } from "./FiltersPopover";
import {
	parseDateField,
	parseListParam,
	parseTagParams,
	useFilterUrlSync,
} from "./useFilterUrlSync";

/**
 * PROJ-1187: the sprint a /projects/KEY/sprints/N/… board was opened at. Its project and
 * sprint come from the path, not the query, and the address bar stays on that path while
 * the board shows that sprint.
 */
export interface RouteSprint {
	projectKey: string;
	sprintId: string;
	name: string;
	/** The pretty pathname the board was opened at. */
	path: string;
}

function readInitialFilters(routeSprint: RouteSprint | null) {
	const search = typeof window === "undefined" ? "" : window.location.search;
	const params = new URLSearchParams(search);
	return {
		sprintChoices: readChoices(search),
		statuses: parseListParam(params.get("status")),
		priorities: parseListParam(params.get("priority")),
		project: routeSprint?.projectKey ?? params.get("project") ?? "",
		epic: params.get("epic") ?? "",
		sprintId: routeSprint?.sprintId ?? params.get("sprintId") ?? "",
		hideEpics: params.get("hideEpics") === "1",
		dateField: parseDateField(params.get("dateField")),
		dateFrom: params.get("dateFrom") ?? "",
		dateTo: params.get("dateTo") ?? "",
		tags: parseTagParams(params),
		tagsMode: parseTagsMode(params.get("tagsMode")),
	};
}

/** Owns all issue-list filter/sort state, plus URL <-> state sync (PROJ-60/211/212). */
export function useIssueFilters(routeSprint: RouteSprint | null = null) {
	// PROJ-862: lazy initialisers read the URL on the first render, so the first
	// issues request already carries the filters.
	const [initial] = useState(() => readInitialFilters(routeSprint));
	const [filterStatuses, setFilterStatuses] = useState<string[]>(initial.statuses);
	const [filterPriorities, setFilterPriorities] = useState<string[]>(initial.priorities);
	const [filterProject, setFilterProject] = useState(initial.project);
	const [filterType, setFilterType] = useState("");
	const [filterEpicId, setFilterEpicId] = useState(initial.epic);
	const [hideEpics, setHideEpics] = useState(initial.hideEpics);
	const [filterDateField, setFilterDateField] = useState<DateField>(initial.dateField);
	const [filterDateFrom, setFilterDateFrom] = useState(initial.dateFrom);
	const [filterDateTo, setFilterDateTo] = useState(initial.dateTo);
	const [filterSprintId, setFilterSprintId] = useState(initial.sprintId);
	const [filterTags, setFilterTags] = useState<string[]>(initial.tags);
	const [filterTagsMode, setFilterTagsMode] = useState<TagsMode>(initial.tagsMode);
	const [sortBy, setSortBy] = useState<SortKey>("rank");
	const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
	const [sprintChoices, setSprintChoices] = useState<SprintChoices>(initial.sprintChoices);
	const pushNext = useRef(false);

	/** A person's pick: unlike other filter changes, Back undoes it. */
	function chooseSprint(sprintId: string, choices: SprintChoices) {
		if (sprintId === filterSprintId && sameChoices(choices, sprintChoices)) return;
		pushNext.current = true;
		setFilterSprintId(sprintId);
		setSprintChoices(choices);
	}

	useFilterUrlSync({
		filterStatuses,
		setFilterStatuses,
		filterPriorities,
		setFilterPriorities,
		setFilterProject,
		filterEpicId,
		setFilterEpicId,
		filterSprintId,
		setFilterSprintId,
		hideEpics,
		setHideEpics,
		filterDateField,
		setFilterDateField,
		filterDateFrom,
		setFilterDateFrom,
		filterDateTo,
		setFilterDateTo,
		filterTags,
		filterTagsMode,
		routeSprint,
		sprintChoices,
		pushNext,
	});

	function handleHeaderClick(key: SortKey) {
		if (sortBy === key) {
			setSortDir((d) => (d === "asc" ? "desc" : "asc"));
		} else {
			setSortBy(key);
			setSortDir("asc");
		}
	}

	const filtersBundle: SavedViewFilters = {
		statuses: filterStatuses,
		priorities: filterPriorities,
		project: filterProject,
		type: filterType,
		epicId: filterEpicId,
		sprintId: filterSprintId,
		hideEpics,
		dateField: filterDateField,
		dateFrom: filterDateFrom,
		dateTo: filterDateTo,
		tags: filterTags,
		tagsMode: filterTagsMode,
	};

	function applyFilters(filters: SavedViewFilters) {
		setFilterStatuses(filters.statuses);
		setFilterPriorities(filters.priorities);
		setFilterProject(filters.project);
		setFilterType(filters.type);
		setFilterEpicId(filters.epicId);
		setFilterSprintId(filters.sprintId);
		setSprintChoices({});
		setHideEpics(filters.hideEpics);
		setFilterDateField(parseDateField(filters.dateField));
		setFilterDateFrom(filters.dateFrom);
		setFilterDateTo(filters.dateTo);
		setFilterTags(filters.tags);
		setFilterTagsMode(filters.tagsMode);
	}

	return {
		filterStatuses,
		setFilterStatuses,
		filterPriorities,
		setFilterPriorities,
		filterProject,
		setFilterProject,
		filterType,
		setFilterType,
		filterEpicId,
		setFilterEpicId,
		hideEpics,
		setHideEpics,
		filterDateField,
		setFilterDateField,
		filterDateFrom,
		setFilterDateFrom,
		filterDateTo,
		setFilterDateTo,
		filterSprintId,
		setFilterSprintId,
		sprintChoices,
		routeSprint,
		setSprintChoices,
		chooseSprint,
		filterTags,
		setFilterTags,
		filterTagsMode,
		setFilterTagsMode,
		sortBy,
		setSortBy,
		sortDir,
		setSortDir,
		handleHeaderClick,
		filtersBundle,
		applyFilters,
	};
}
