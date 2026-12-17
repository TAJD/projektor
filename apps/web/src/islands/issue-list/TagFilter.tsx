import type { Dispatch, StateUpdater } from "preact/hooks";
import { foldTagName as fold, MAX_LABELS, type ProjectTag } from "../../lib/project-tags";
import type { TagsMode } from "../saved-views";
import { CheckIcon, XMarkIcon } from "../ui/icons";
import { TagChip, type TagChipData } from "../ui/TagChips";

export function hasTag(list: readonly string[], name: string): boolean {
	const n = fold(name);
	return list.some((t) => fold(t) === n);
}

export function toggleTag(list: readonly string[], name: string): string[] {
	const n = fold(name);
	if (hasTag(list, name)) return list.filter((t) => fold(t) !== n);
	return list.length < MAX_LABELS ? [...list, name] : [...list];
}

export function tagFilterOptions(
	projectTags: readonly ProjectTag[] | null,
	active: readonly string[]
): TagChipData[] {
	const known: TagChipData[] = (projectTags ?? []).map((t) => ({ name: t.name, color: t.color }));
	const unknown = active.filter((a) => !known.some((k) => fold(k.name) === fold(a)));
	return [...known, ...unknown.map((name) => ({ name, color: null }))];
}

function colorOf(projectTags: readonly ProjectTag[] | null, name: string): string | null {
	return projectTags?.find((t) => fold(t.name) === fold(name))?.color ?? null;
}

function ModeToggle({
	mode,
	setMode,
}: {
	mode: TagsMode;
	setMode: Dispatch<StateUpdater<TagsMode>>;
}) {
	return (
		<fieldset class="flex items-center gap-1 mt-2 text-[0.8rem] border-0 p-0 mx-0 mb-0 min-w-0">
			<legend class="sr-only">Match tags</legend>
			<span class="text-text-muted mr-1" aria-hidden="true">
				Match
			</span>
			{(["all", "any"] as const).map((m) => (
				<button
					type="button"
					key={m}
					aria-pressed={mode === m}
					onClick={() => setMode(m)}
					class={`btn btn-sm ${mode === m ? "btn-primary" : "btn-outline"}`}
				>
					{m === "all" ? "All tags" : "Any tag"}
				</button>
			))}
		</fieldset>
	);
}

export interface TagFilterState {
	filterTags: string[];
	setFilterTags: Dispatch<StateUpdater<string[]>>;
	filterTagsMode: TagsMode;
	setFilterTagsMode: Dispatch<StateUpdater<TagsMode>>;
	filterProject: string;
	workspaceSlug?: string;
}

interface LoadedTags {
	state: TagFilterState;
	projectTags: ProjectTag[] | null;
	tagsError: string | null;
}

export function TagFilterSection({ state, projectTags, tagsError }: LoadedTags) {
	const { filterTags, setFilterTags, filterTagsMode, setFilterTagsMode } = state;
	const options = tagFilterOptions(projectTags, filterTags);
	const atLimit = filterTags.length >= MAX_LABELS;
	let note: string | null = null;
	if (!state.filterProject)
		note = options.length ? null : "Choose a project to filter by its tags.";
	else if (tagsError) note = `Couldn't load tags: ${tagsError}`;
	else if (projectTags === null) note = "Loading tags…";
	else if (options.length === 0) note = "This project has no tags yet.";

	return (
		<>
			<div class="text-[0.7rem] font-semibold text-text-muted uppercase tracking-[0.04em] mb-2 mt-3">
				Tags
			</div>
			{note && (
				<p
					class="text-[0.8rem] text-text-muted m-0 w-0 min-w-full"
					role={tagsError ? "alert" : undefined}
				>
					{note}
				</p>
			)}
			{options.length > 0 && (
				<div class="flex flex-wrap gap-1 w-0 min-w-full max-h-40 overflow-y-auto p-0.5">
					{options.map((tag) => {
						const active = hasTag(filterTags, tag.name);
						return (
							<button
								type="button"
								key={tag.name}
								aria-pressed={active}
								disabled={atLimit && !active}
								onClick={() => setFilterTags((prev) => toggleTag(prev, tag.name))}
								class="inline-flex items-center min-h-8 max-w-full rounded-full bg-transparent border-none p-0.5 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
								style={active ? { outline: "2px solid var(--accent)" } : undefined}
							>
								{active && <CheckIcon className="h-3.5 w-3.5 mr-0.5 shrink-0" aria-hidden="true" />}
								<TagChip tag={tag} />
							</button>
						);
					})}
				</div>
			)}
			{atLimit && (
				<p class="text-[0.8rem] text-text-muted mt-1 mb-0 w-0 min-w-full" role="status">
					You can filter by up to {MAX_LABELS} tags. Remove one to choose another.
				</p>
			)}
			{filterTags.length > 1 && <ModeToggle mode={filterTagsMode} setMode={setFilterTagsMode} />}
		</>
	);
}

export function ActiveTagFilters({ state, projectTags }: LoadedTags) {
	const { filterTags, setFilterTags, filterTagsMode } = state;
	if (filterTags.length === 0) return null;
	return (
		<fieldset class="inline-flex flex-wrap items-center gap-1 min-w-0 border-0 p-0 m-0">
			<legend class="sr-only">Active tag filters</legend>
			{filterTags.length > 1 && (
				<span class="text-[0.75rem] text-text-muted">
					{filterTagsMode === "any" ? "Any of" : "All of"}
				</span>
			)}
			{filterTags.map((name) => (
				<button
					type="button"
					key={name}
					aria-label={`Remove tag filter ${name}`}
					title={`Remove tag filter ${name}`}
					onClick={() => setFilterTags((prev) => toggleTag(prev, name))}
					class="inline-flex items-center gap-0.5 min-h-8 max-w-48 bg-transparent border-none p-0 cursor-pointer text-text-muted"
				>
					<TagChip tag={{ name, color: colorOf(projectTags, name) }} />
					<XMarkIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
				</button>
			))}
		</fieldset>
	);
}
