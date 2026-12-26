import type { Dispatch, StateUpdater } from "preact/hooks";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { type MessageKey, t } from "../../i18n";
import { type ProjectTag, useProjectTags } from "../../lib/project-tags";
import { categoryColor, type TaskStatus } from "../board-utils";
import { Field } from "../ui/Field";
import { Input } from "../ui/Input";
import { XMarkIcon } from "../ui/icons";
import { ActiveTagFilters, TagFilterSection, type TagFilterState } from "./TagFilter";

export type DateField = "" | "completed" | "updated";

// PROJ-588: opened low on a phone, this fixed-position panel had no viewport clamping —
// the date-range fields and "Clear all" could fall below the viewport with nothing to
// scroll to reach them. Same flip/clamp/scroll shape as Select.tsx's computeMenuPosition,
// tuned for this panel's own width and content height rather than a listbox row.
const POPOVER_WIDTH = 256; // 16rem, matches the inline minWidth below
const POPOVER_GAP = 4;
const POPOVER_MARGIN = 8;
const POPOVER_MIN_HEIGHT = 160;
const POPOVER_MAX_HEIGHT = 420;

export interface FiltersPopoverPos {
	top: number;
	left: number;
	maxHeight: number;
}

export function computeFiltersPopoverPosition(rect: DOMRect): FiltersPopoverPos {
	const left = Math.max(
		POPOVER_MARGIN,
		Math.min(rect.left, window.innerWidth - POPOVER_WIDTH - POPOVER_MARGIN)
	);
	const below = window.innerHeight - rect.bottom - POPOVER_GAP - POPOVER_MARGIN;
	const above = rect.top - POPOVER_GAP - POPOVER_MARGIN;
	const flip = below < POPOVER_MIN_HEIGHT && above > below;
	const space = flip ? above : below;
	const maxHeight = Math.max(POPOVER_MIN_HEIGHT, Math.min(POPOVER_MAX_HEIGHT, space));
	const top = flip
		? Math.max(POPOVER_MARGIN, rect.top - POPOVER_GAP - maxHeight)
		: rect.bottom + POPOVER_GAP;
	return { top, left, maxHeight };
}

const PILL_COLORS: Record<string, { bg: string; text: string }> = {
	urgent: { bg: "var(--priority-urgent-solid)", text: "var(--on-accent)" },
	high: { bg: "var(--priority-high-solid)", text: "var(--on-accent)" },
	medium: { bg: "var(--priority-medium-solid)", text: "var(--on-accent)" },
	low: { bg: "var(--priority-low-solid)", text: "var(--on-accent)" },
};

const PRIORITY_KEYS: Record<"urgent" | "high" | "medium" | "low", MessageKey> = {
	urgent: "shared.priorityOption.urgent",
	high: "shared.priorityOption.high",
	medium: "shared.priorityOption.medium",
	low: "shared.priorityOption.low",
};

function StatusPills({
	derivedStatuses,
	filterStatuses,
	setFilterStatuses,
}: {
	derivedStatuses: readonly TaskStatus[];
	filterStatuses: string[];
	setFilterStatuses: Dispatch<StateUpdater<string[]>>;
}) {
	return (
		<div class="flex flex-wrap gap-1 mb-3">
			{derivedStatuses.map((s) => {
				const active = filterStatuses.includes(s.id);
				return (
					<button
						type="button"
						key={s.id}
						aria-pressed={active}
						onClick={() =>
							setFilterStatuses((prev) =>
								active ? prev.filter((id) => id !== s.id) : [...prev, s.id]
							)
						}
						class="py-1 px-[0.625rem] rounded-full cursor-pointer text-ui"
						style={{
							border: active ? "none" : "1px solid var(--border)",
							background: active ? categoryColor(s.category) : "var(--bg)",
							color: active ? "var(--on-accent)" : "var(--text)",
							fontWeight: active ? 600 : 400,
						}}
					>
						{s.name}
					</button>
				);
			})}
		</div>
	);
}

function PriorityPills({
	filterPriorities,
	setFilterPriorities,
}: {
	filterPriorities: string[];
	setFilterPriorities: Dispatch<StateUpdater<string[]>>;
}) {
	return (
		<div class="flex flex-wrap gap-1">
			{(["urgent", "high", "medium", "low"] as const).map((p) => {
				const active = filterPriorities.includes(p);
				const col = PILL_COLORS[p];
				return (
					<button
						type="button"
						key={p}
						aria-pressed={active}
						onClick={() =>
							setFilterPriorities((prev) => (active ? prev.filter((k) => k !== p) : [...prev, p]))
						}
						class="py-1 px-[0.625rem] rounded-full cursor-pointer text-ui capitalize"
						style={{
							border: active ? "none" : "1px solid var(--border)",
							background: active ? col.bg : "var(--bg)",
							color: active ? col.text : "var(--text)",
							fontWeight: active ? 600 : 400,
						}}
					>
						{t(PRIORITY_KEYS[p])}
					</button>
				);
			})}
		</div>
	);
}

function DateRangeFilter({
	filterDateField,
	setFilterDateField,
	filterDateFrom,
	setFilterDateFrom,
	filterDateTo,
	setFilterDateTo,
}: {
	filterDateField: DateField;
	setFilterDateField: Dispatch<StateUpdater<DateField>>;
	filterDateFrom: string;
	setFilterDateFrom: Dispatch<StateUpdater<string>>;
	filterDateTo: string;
	setFilterDateTo: Dispatch<StateUpdater<string>>;
}) {
	return (
		<>
			{/* Date range (PROJ-212) — bound a chosen timestamp column server-side */}
			<div class="text-xs font-semibold text-text-muted uppercase tracking-[0.04em] mb-2 mt-3">
				{t("issues.filter.dateRange")}
			</div>
			<select
				aria-label={t("issues.filter.dateField")}
				value={filterDateField}
				onChange={(e) => setFilterDateField((e.target as HTMLSelectElement).value as DateField)}
				class="select-native w-full"
			>
				<option value="">{t("issues.filter.noDateFilter")}</option>
				<option value="completed">{t("issues.filter.completedDate")}</option>
				<option value="updated">{t("issues.filter.lastEditedDate")}</option>
			</select>
			{filterDateField && (
				<div class="flex gap-2 mt-2">
					<Field label={t("issues.filter.from")} htmlFor="filter-from" class="flex-1" flush>
						<Input
							id="filter-from"
							type="date"
							aria-label={t("issues.filter.fromDate")}
							value={filterDateFrom}
							onInput={(e) => setFilterDateFrom((e.target as HTMLInputElement).value)}
							class="w-full mt-[0.2rem]"
						/>
					</Field>
					<Field label={t("issues.filter.to")} htmlFor="filter-to" class="flex-1" flush>
						<Input
							id="filter-to"
							type="date"
							aria-label={t("issues.filter.toDate")}
							value={filterDateTo}
							onInput={(e) => setFilterDateTo((e.target as HTMLInputElement).value)}
							class="w-full mt-[0.2rem]"
						/>
					</Field>
				</div>
			)}
		</>
	);
}

interface FiltersPopoverProps {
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
	tagFilter?: TagFilterState;
	isSearchActive: boolean;
}

interface LoadedTagFilter {
	state: TagFilterState;
	projectTags: ProjectTag[] | null;
	tagsError: string | null;
}

function FiltersToggleButton({
	buttonRef,
	isSearchActive,
	activeFilterCount,
	onToggle,
}: {
	buttonRef: { current: HTMLButtonElement | null };
	isSearchActive: boolean;
	activeFilterCount: number;
	onToggle: () => void;
}) {
	// Same shape as every other toolbar button (.btn-outline btn-sm); filled with the
	// accent when filters are active so the state is visible at a glance.
	const active = activeFilterCount > 0;
	return (
		<button
			ref={buttonRef}
			type="button"
			disabled={isSearchActive}
			onClick={onToggle}
			aria-pressed={active}
			class={`btn ${active ? "btn-primary" : "btn-outline"}`}
		>
			{activeFilterCount > 0
				? t("issues.filters.count", { count: activeFilterCount })
				: t("common.filters")}
		</button>
	);
}

function FiltersPopoverContent(
	props: Pick<
		FiltersPopoverProps,
		| "derivedStatuses"
		| "filterStatuses"
		| "setFilterStatuses"
		| "filterPriorities"
		| "setFilterPriorities"
		| "filterDateField"
		| "setFilterDateField"
		| "filterDateFrom"
		| "setFilterDateFrom"
		| "filterDateTo"
		| "setFilterDateTo"
	> & { activeFilterCount: number; tags?: LoadedTagFilter }
) {
	const {
		derivedStatuses,
		filterStatuses,
		setFilterStatuses,
		filterPriorities,
		setFilterPriorities,
		activeFilterCount,
	} = props;
	return (
		<>
			<div class="text-xs font-semibold text-text-muted uppercase tracking-[0.04em] mb-2">
				{t("issues.field.status")}
			</div>
			<StatusPills
				derivedStatuses={derivedStatuses}
				filterStatuses={filterStatuses}
				setFilterStatuses={setFilterStatuses}
			/>
			<div class="text-xs font-semibold text-text-muted uppercase tracking-[0.04em] mb-2">
				{t("issues.field.priority")}
			</div>
			<PriorityPills
				filterPriorities={filterPriorities}
				setFilterPriorities={setFilterPriorities}
			/>
			<DateRangeFilter
				filterDateField={props.filterDateField}
				setFilterDateField={props.setFilterDateField}
				filterDateFrom={props.filterDateFrom}
				setFilterDateFrom={props.setFilterDateFrom}
				filterDateTo={props.filterDateTo}
				setFilterDateTo={props.setFilterDateTo}
			/>
			{props.tags && <TagFilterSection {...props.tags} />}
			{activeFilterCount > 0 && (
				<div class="border-t border-border pt-2 mt-3">
					<button
						type="button"
						onClick={() => {
							setFilterStatuses([]);
							setFilterPriorities([]);
							props.setFilterDateField("");
							props.setFilterDateFrom("");
							props.setFilterDateTo("");
							props.tags?.state.setFilterTags([]);
							props.tags?.state.setFilterTagsMode("all");
						}}
						class="bg-transparent border-none text-text-muted cursor-pointer text-ui p-0 inline-flex items-center gap-1"
					>
						<XMarkIcon className="h-4 w-4" aria-hidden="true" /> {t("issues.filters.clearAll")}
					</button>
				</div>
			)}
		</>
	);
}

export default function FiltersPopover({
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
	isSearchActive,
}: FiltersPopoverProps) {
	const [showFiltersPopover, setShowFiltersPopover] = useState(false);
	const [hasOpened, setHasOpened] = useState(false);
	const filterTags = tagFilter?.filterTags ?? [];
	const { tags: projectTags, error: tagsError } = useProjectTags(
		hasOpened || filterTags.length > 0 ? tagFilter?.filterProject : null,
		tagFilter?.workspaceSlug
	);
	const tags: LoadedTagFilter | undefined = tagFilter && {
		state: tagFilter,
		projectTags,
		tagsError,
	};
	const containerRef = useRef<HTMLDivElement>(null);
	const popoverRef = useRef<HTMLDivElement>(null);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const [popoverPos, setPopoverPos] = useState<FiltersPopoverPos | null>(null);

	const reposition = useCallback(() => {
		const rect = buttonRef.current?.getBoundingClientRect();
		if (rect) setPopoverPos(computeFiltersPopoverPosition(rect));
	}, []);

	useEffect(() => {
		if (!showFiltersPopover) return;
		function onPointer(e: MouseEvent) {
			const target = e.target as Node;
			if (!containerRef.current?.contains(target) && !popoverRef.current?.contains(target)) {
				setShowFiltersPopover(false);
			}
		}
		// Orientation change / desktop resize can invalidate a clamped position computed
		// at open time (e.g. rotating the phone the popover was flipped-above on).
		window.addEventListener("resize", reposition);
		document.addEventListener("mousedown", onPointer);
		return () => {
			window.removeEventListener("resize", reposition);
			document.removeEventListener("mousedown", onPointer);
		};
	}, [showFiltersPopover, reposition]);

	const dateFilterActive = !!(filterDateField && (filterDateFrom || filterDateTo));
	const activeFilterCount =
		filterStatuses.length +
		filterPriorities.length +
		(dateFilterActive ? 1 : 0) +
		filterTags.length;

	return (
		<>
			<div class="relative" ref={containerRef}>
				<FiltersToggleButton
					buttonRef={buttonRef}
					isSearchActive={isSearchActive}
					activeFilterCount={activeFilterCount}
					onToggle={() => {
						if (showFiltersPopover) {
							setShowFiltersPopover(false);
						} else {
							reposition();
							setHasOpened(true);
							setShowFiltersPopover(true);
						}
					}}
				/>
				{showFiltersPopover && popoverPos && (
					<div
						ref={popoverRef}
						class="fixed z-[200] bg-surface border border-border rounded-lg p-3 shadow-elevation-sm min-w-64 max-w-[calc(100vw-16px)] overflow-y-auto overscroll-contain"
						style={{
							top: `${popoverPos.top}px`,
							left: `${popoverPos.left}px`,
							maxHeight: `${popoverPos.maxHeight}px`,
						}}
					>
						<FiltersPopoverContent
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
							tags={tags}
							activeFilterCount={activeFilterCount}
						/>
					</div>
				)}
			</div>
			{tags && <ActiveTagFilters {...tags} />}
		</>
	);
}
