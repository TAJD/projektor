import { ArrowDownIcon, ArrowUpIcon } from "@heroicons/react/24/outline";
import type { RefObject } from "preact";
import type { Dispatch, StateUpdater } from "preact/hooks";
import { useState } from "preact/hooks";
import type { Issue, SortKey, TaskStatus } from "../board-utils";
import { Button } from "../ui/Button";
import Select from "../ui/Select";
import { Switch } from "../ui/Switch";
import type { DateField } from "./FiltersPopover";
import FiltersPopover from "./FiltersPopover";
import SavedViewsControl from "./SavedViewsControl";
import SearchBox from "./SearchBox";
import type { useSavedViews } from "./useSavedViews";

interface FilterSelectsProps {
	uniqueProjects: Array<{ key: string; name: string }>;
	filterProject: string;
	setFilterProject: (v: string) => void;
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
	uniqueProjects,
	filterProject,
	setFilterProject,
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
			{/* A picker with a single choice is noise — show it only when there is
			    something to pick, or a stale filter (e.g. from a URL) to clear. */}
			{(uniqueProjects.length > 1 || filterProject !== "") && (
				<Select
					ariaLabel="Filter by project"
					value={filterProject}
					onChange={(v) => {
						setFilterProject(v);
						setFilterSprintId("");
					}}
					options={[
						{ value: "", label: "All projects" },
						...uniqueProjects.map((p) => ({ value: p.key, label: p.name })),
					]}
				/>
			)}

			{sprints.length > 0 && (
				<Select
					ariaLabel="Filter by sprint"
					value={filterSprintId}
					onChange={setFilterSprintId}
					options={[
						{ value: "", label: "All sprints" },
						...sprints.map((s) => ({
							value: s.id,
							label: `${s.status === "active" ? "● " : ""}${s.name}`,
						})),
					]}
				/>
			)}

			{(uniqueTypes.length > 1 || filterType !== "") && (
				<Select
					ariaLabel="Filter by type"
					value={filterType}
					onChange={setFilterType}
					options={[
						{ value: "", label: "All types" },
						...uniqueTypes.map(([key, name]) => ({ value: key, label: name })),
					]}
				/>
			)}

			{epics.length > 0 && (
				<Select
					ariaLabel="Filter by epic"
					value={filterEpicId}
					onChange={setFilterEpicId}
					options={[
						{ value: "", label: "All epics" },
						{ value: "none", label: "No epic" },
						...epics.map((epic) => ({
							value: epic.id,
							label: `${epic.project_key ? `${epic.project_key}-${epic.number}` : `#${epic.number}`} ${epic.title}`,
						})),
					]}
				/>
			)}

			{epics.length > 0 && (
				<Switch checked={hideEpics} onChange={setHideEpics} label="Hide epics" />
			)}
		</>
	);
}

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
			<span class="text-sm text-text-muted whitespace-nowrap">Sort</span>
			<Select
				ariaLabel="Sort by"
				value={sortBy}
				onChange={(v) => setSortBy(v as SortKey)}
				options={[
					{ value: "created_at", label: "Created" },
					{ value: "project", label: "Project" },
					{ value: "updated", label: "Updated" },
					{ value: "priority", label: "Priority" },
					{ value: "status", label: "Status" },
					{ value: "title", label: "Title" },
					{ value: "assignee", label: "Assignee" },
					{ value: "number", label: "Number" },
				]}
			/>
			<Button
				type="button"
				variant="outline"
				size="sm"
				aria-label={sortDir === "asc" ? "Sort descending" : "Sort ascending"}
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
				isSearchActive={isSearchActive}
			/>

			<span class="hidden max-sm:contents">
				<Button
					type="button"
					variant="outline"
					size="sm"
					aria-expanded={showMore}
					aria-controls="issue-toolbar-more"
					onClick={() => setShowMore((v) => !v)}
				>
					{showMore ? "Fewer options" : "More options"}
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
