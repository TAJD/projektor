import type { RefObject } from "preact";
import type { Dispatch, StateUpdater } from "preact/hooks";
import { useState } from "preact/hooks";
import { type MessageKey, t } from "../../i18n";
import type { Issue, SortKey, TaskStatus } from "../board-utils";
import { Button } from "../ui/Button";
import { ArrowDownIcon, ArrowUpIcon } from "../ui/icons";
import Select from "../ui/Select";
import { Switch } from "../ui/Switch";
import type { DateField } from "./FiltersPopover";
import FiltersPopover from "./FiltersPopover";
import SavedViewsControl from "./SavedViewsControl";
import SearchBox from "./SearchBox";
import type { TagFilterState } from "./TagFilter";
import type { useSavedViews } from "./useSavedViews";

interface FilterSelectsProps {
	setFilterSprintId: Dispatch<StateUpdater<string>>;
	sprints: Array<{ id: string; name: string; status: string }>;
	filterSprintId: string;
	uniqueTypes: Array<[string, string]>;
	filterType: string;
	setFilterType: (v: string) => void;
	epics: Issue[];
	filterEpicId: string;
	setFilterEpicId: (v: string) => void;
	hideEpics: boolean;
	setHideEpics: (v: boolean) => void;
}

function FilterSelects({
	setFilterSprintId,
	sprints,
	filterSprintId,
	uniqueTypes,
	filterType,
	setFilterType,
	epics,
	filterEpicId,
	setFilterEpicId,
	hideEpics,
	setHideEpics,
}: FilterSelectsProps) {
	return (
		<>
			{sprints.length > 0 && (
				<Select
					ariaLabel={t("issues.filter.bySprint")}
					value={filterSprintId}
					onChange={setFilterSprintId}
					options={[
						{ value: "", label: t("issues.filter.allSprints") },
						...sprints.map((s) => ({
							value: s.id,
							label: `${s.status === "active" ? "● " : ""}${s.name}`,
						})),
					]}
				/>
			)}

			{(uniqueTypes.length > 1 || filterType !== "") && (
				<Select
					ariaLabel={t("issues.filter.byType")}
					value={filterType}
					onChange={setFilterType}
					options={[
						{ value: "", label: t("issues.filter.allTypes") },
						...uniqueTypes.map(([key, name]) => ({ value: key, label: name })),
					]}
				/>
			)}

			{epics.length > 0 && (
				<Select
					ariaLabel={t("issues.filter.byEpic")}
					value={filterEpicId}
					onChange={setFilterEpicId}
					options={[
						{ value: "", label: t("issues.filter.allEpics") },
						{ value: "none", label: t("issues.filter.noEpic") },
						...epics.map((epic) => ({
							value: epic.id,
							label: `${epic.project_key ? `${epic.project_key}-${epic.number}` : `#${epic.number}`} ${epic.title}`,
						})),
					]}
				/>
			)}

			{epics.length > 0 && (
				<Switch checked={hideEpics} onChange={setHideEpics} label={t("issues.filter.hideEpics")} />
			)}
		</>
	);
}

const SORT_OPTIONS: Array<{ value: SortKey; key: MessageKey }> = [
	{ value: "rank", key: "issues.sort.rank" },
	{ value: "created_at", key: "issues.sort.created" },
	{ value: "project", key: "issues.field.project" },
	{ value: "updated", key: "issues.sort.updated" },
	{ value: "priority", key: "issues.field.priority" },
	{ value: "status", key: "issues.field.status" },
	{ value: "title", key: "issues.field.title" },
	{ value: "assignee", key: "issues.field.assignee" },
	{ value: "number", key: "issues.sort.number" },
];

function SortControls({
	sortBy,
	setSortBy,
	sortDir,
	setSortDir,
}: {
	sortBy: SortKey;
	setSortBy: (v: SortKey) => void;
	sortDir: "asc" | "desc";
	setSortDir: Dispatch<StateUpdater<"asc" | "desc">>;
}) {
	return (
		<span class="ml-auto max-sm:ml-0 max-sm:w-full flex gap-2 items-center max-sm:flex-nowrap">
			<span class="text-sm text-text-muted whitespace-nowrap">{t("issues.sort.label")}</span>
			<Select
				ariaLabel={t("issues.sort.by")}
				value={sortBy}
				onChange={(v) => setSortBy(v as SortKey)}
				options={SORT_OPTIONS.map((option) => ({
					value: option.value,
					label: t(option.key),
				}))}
			/>
			<Button
				type="button"
				variant="outline"
				aria-label={sortDir === "asc" ? t("issues.sort.descending") : t("issues.sort.ascending")}
				onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
			>
				{sortDir === "asc" ? (
					<ArrowUpIcon className="h-4 w-4" aria-hidden="true" />
				) : (
					<ArrowDownIcon className="h-4 w-4" aria-hidden="true" />
				)}
			</Button>
		</span>
	);
}

interface ToolbarProps extends FilterSelectsProps {
	searchQuery: string;
	setSearchQuery: (v: string) => void;
	isSearchActive: boolean;
	searchInputRef: RefObject<HTMLInputElement>;

	derivedStatuses: readonly TaskStatus[];
	filterStatuses: string[];
	setFilterStatuses: Dispatch<StateUpdater<string[]>>;
	filterPriorities: string[];
	setFilterPriorities: Dispatch<StateUpdater<string[]>>;
	filterDateField: DateField;
	setFilterDateField: Dispatch<StateUpdater<DateField>>;
	filterDateFrom: string;
	setFilterDateFrom: Dispatch<StateUpdater<string>>;
	filterDateTo: string;
	setFilterDateTo: Dispatch<StateUpdater<string>>;
	tagFilter: TagFilterState;

	saved: ReturnType<typeof useSavedViews>;

	sortBy: SortKey;
	setSortBy: (v: SortKey) => void;
	sortDir: "asc" | "desc";
	setSortDir: Dispatch<StateUpdater<"asc" | "desc">>;
}

export default function Toolbar(props: ToolbarProps) {
	const {
		searchQuery,
		setSearchQuery,
		isSearchActive,
		searchInputRef,
		derivedStatuses,
		filterStatuses,
		setFilterStatuses,
		filterPriorities,
		setFilterPriorities,
		filterDateField,
		setFilterDateField,
		filterDateFrom,
		setFilterDateFrom,
		filterDateTo,
		setFilterDateTo,
		tagFilter,
		saved,
		sortBy,
		setSortBy,
		sortDir,
		setSortDir,
	} = props;

	// Phones: search + Filters stay visible; the rest folds behind one toggle so the
	// issues themselves are on the first screen instead of a wall of dropdowns.
	const [showMore, setShowMore] = useState(false);

	return (
		<div class="flex gap-2 flex-wrap items-center mb-4">
			<SearchBox
				searchQuery={searchQuery}
				setSearchQuery={setSearchQuery}
				isSearchActive={isSearchActive}
				searchInputRef={searchInputRef}
			/>

			<FiltersPopover
				derivedStatuses={derivedStatuses}
				filterStatuses={filterStatuses}
				setFilterStatuses={setFilterStatuses}
				filterPriorities={filterPriorities}
				setFilterPriorities={setFilterPriorities}
				filterDateField={filterDateField}
				setFilterDateField={setFilterDateField}
				filterDateFrom={filterDateFrom}
				setFilterDateFrom={setFilterDateFrom}
				filterDateTo={filterDateTo}
				setFilterDateTo={setFilterDateTo}
				tagFilter={tagFilter}
				isSearchActive={isSearchActive}
			/>

			<span class="hidden max-sm:contents">
				<Button
					type="button"
					variant="outline"
					aria-expanded={showMore}
					aria-controls="issue-toolbar-more"
					onClick={() => setShowMore((v) => !v)}
				>
					{showMore ? t("issues.toolbar.fewerOptions") : t("issues.toolbar.moreOptions")}
				</Button>
			</span>

			<div
				id="issue-toolbar-more"
				data-testid="issue-toolbar-more"
				class={`contents ${showMore ? "max-sm:flex" : "max-sm:hidden"} max-sm:w-full max-sm:flex-col max-sm:gap-2`}
			>
				<FilterSelects {...props} />

				<SavedViewsControl saved={saved} />

				<SortControls
					sortBy={sortBy}
					setSortBy={setSortBy}
					sortDir={sortDir}
					setSortDir={setSortDir}
				/>
			</div>
		</div>
	);
}
