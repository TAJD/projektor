import { type BacklogSprint, groupIssuesBySprint, type Issue } from "../board-utils";
import { Button } from "../ui/Button";
import { PlusIcon } from "../ui/icons";
import type { ViewMode } from "./types-view";
import type { SearchResult } from "./useIssueSearch";

/**
 * The Issues tab lives under a project's header but lists the whole workspace unless a
 * project filter is set, so the count says which: "across all projects" or "in WEB".
 */
export function scopeSuffix(filterProject: string, projectsCount: number): string {
	if (filterProject) return ` in ${filterProject}`;
	return projectsCount > 1 ? " across all projects" : "";
}

function backlogCount(filtered: Issue[], sprints: BacklogSprint[] | null): number {
	const { sprintGroups, backlog } = groupIssuesBySprint(filtered, sprints);
	return sprintGroups.reduce((n, g) => n + g.issues.length, backlog.length);
}

export function countLabel(
	view: ViewMode,
	filtered: Issue[],
	totalIssues: number,
	scope: string,
	sprints: BacklogSprint[] | null
): string {
	const listCount = view === "backlog" ? backlogCount(filtered, sprints) : filtered.length;
	const suffix =
		view !== "backlog" && totalIssues !== filtered.length ? ` (of ${totalIssues})` : "";
	return `${listCount} issue${listCount !== 1 ? "s" : ""}${scope}${suffix}`;
}

function searchCountLabel(results: readonly SearchResult[], query: string): string {
	return `${results.length} result${results.length !== 1 ? "s" : ""} for «${query.trim()}»`;
}

interface HeaderRowProps {
	isSearchActive: boolean;
	searchResults: SearchResult[] | null;
	searchQuery: string;
	view: ViewMode;
	setView: (v: ViewMode) => void;
	filtered: Issue[];
	totalIssues: number;
	projectsCount: number;
	/** Active project filter (a project key), or "" for the whole workspace. */
	filterProject?: string;
	/** The project's sprints for the Backlog view's count, or null outside a project. */
	backlogSprints: BacklogSprint[] | null;
	openCreateModal: () => void;
}

export default function HeaderRow({
	isSearchActive,
	searchResults,
	searchQuery,
	view,
	setView,
	filtered,
	totalIssues,
	projectsCount,
	filterProject = "",
	backlogSprints,
	openCreateModal,
}: HeaderRowProps) {
	const label =
		isSearchActive && searchResults !== null
			? searchCountLabel(searchResults, searchQuery)
			: countLabel(
					view,
					filtered,
					totalIssues,
					scopeSuffix(filterProject, projectsCount),
					backlogSprints
				);

	return (
		<div class="flex justify-between items-center gap-2 mb-3 max-sm:flex-col max-sm:items-stretch">
			<p class="text-sm text-text-muted m-0">{label}</p>

			<div class="flex gap-2 items-center max-sm:justify-between">
				{projectsCount > 0 && (
					<Button variant="primary" size="sm" onClick={openCreateModal}>
						<PlusIcon className="h-4 w-4" aria-hidden="true" /> New issue
					</Button>
				)}

				{!isSearchActive && (
					<fieldset
						aria-label="View mode"
						class="flex border border-border rounded-md overflow-hidden m-0 p-0"
					>
						<legend class="hidden">View mode</legend>
						{(["list", "board", "backlog"] as const).map((v) => (
							<button
								type="button"
								key={v}
								aria-pressed={view === v}
								onClick={() => setView(v)}
								class="border-none py-1 px-3 cursor-pointer text-[0.8rem] capitalize transition-colors duration-100"
								style={{
									borderRight: v !== "backlog" ? "1px solid var(--border)" : "none",
									background: view === v ? "var(--accent)" : "var(--bg)",
									color: view === v ? "var(--on-accent)" : "var(--text-muted)",
									fontWeight: view === v ? 600 : 400,
								}}
							>
								{v}
							</button>
						))}
					</fieldset>
				)}
			</div>
		</div>
	);
}
