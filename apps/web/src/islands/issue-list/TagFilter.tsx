import type { Dispatch, StateUpdater } from "preact/hooks";
import { t } from "../../i18n";
import { foldTagName as fold, MAX_LABELS, type ProjectTag } from "../../lib/project-tags";
import type { TagsMode } from "../saved-views";
import { CheckIcon, XMarkIcon } from "../ui/icons";
import { TagChip, type TagChipData } from "../ui/TagChips";

export function hasTag(list: readonly string[], name: string): boolean {
	const n = fold(name);
	return list.some((tag) => fold(tag) === n);
}

export function toggleTag(list: readonly string[], name: string): string[] {
	const n = fold(name);
	if (hasTag(list, name)) return list.filter((tag) => fold(tag) !== n);
	return list.length < MAX_LABELS ? [...list, name] : [...list];
}

export function tagFilterOptions(
	projectTags: readonly ProjectTag[] | null,
	active: readonly string[]
): TagChipData[] {
	const known: TagChipData[] = (projectTags ?? []).map((tag) => ({
		name: tag.name,
		color: tag.color,
	}));
	const unknown = active.filter((a) => !known.some((k) => fold(k.name) === fold(a)));
	return [...known, ...unknown.map((name) => ({ name, color: null }))];
}

function colorOf(projectTags: readonly ProjectTag[] | null, name: string): string | null {
	return projectTags?.find((tag) => fold(tag.name) === fold(name))?.color ?? null;
}

function ModeToggle({
	mode,
	setMode,
}: {
	mode: TagsMode;
	setMode: Dispatch<StateUpdater<TagsMode>>;
}) {
	return (
		<fieldset class="flex items-center gap-1 mt-2 text-ui border-0 p-0 mx-0 mb-0 min-w-0">
			<legend class="sr-only">{t("issues.tags.matchTags")}</legend>
			<span class="text-text-muted mr-1" aria-hidden="true">
				{t("issues.tags.match")}
			</span>
			{(["all", "any"] as const).map((m) => (
				<button
					type="button"
					key={m}
					aria-pressed={mode === m}
					onClick={() => setMode(m)}
					class={`btn btn-sm ${mode === m ? "btn-primary" : "btn-outline"}`}
				>
					{m === "all" ? t("issues.tags.all") : t("issues.tags.any")}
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
	if (!state.filterProject) note = options.length ? null : t("issues.tags.chooseProject");
	else if (tagsError) note = t("issues.tags.loadFailed", { error: tagsError });
	else if (projectTags === null) note = t("issues.tags.loading");
	else if (options.length === 0) note = t("issues.tags.empty");

	return (
		<>
			<div class="text-xs font-semibold text-text-muted uppercase tracking-[0.04em] mb-2 mt-3">
				{t("issues.field.tags")}
			</div>
			{note && (
				<p
					class="text-ui text-text-muted m-0 w-0 min-w-full"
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
								class="inline-flex items-center min-h-8 max-w-full rounded-full bg-transparent border-none p-0.5 cursor-pointer disabled:cursor-not-allowed disabled:opacity-(--disabled-opacity)"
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
				<p class="text-ui text-text-muted mt-1 mb-0 w-0 min-w-full" role="status">
					{t("issues.tags.limit", { max: MAX_LABELS })}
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
			<legend class="sr-only">{t("issues.tags.activeLabel")}</legend>
			{filterTags.length > 1 && (
				<span class="text-xs text-text-muted">
					{filterTagsMode === "any" ? t("issues.tags.anyOf") : t("issues.tags.allOf")}
				</span>
			)}
			{filterTags.map((name) => (
				<button
					type="button"
					key={name}
					aria-label={t("issues.tags.remove", { tag: name })}
					title={t("issues.tags.remove", { tag: name })}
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
