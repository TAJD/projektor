import type { Issue, SortKey, TaskStatus } from "../board-utils";
import BacklogView from "./BacklogView";
import BoardView from "./BoardView";
import ListSection from "./ListSection";
import SearchResultsSection from "./SearchResultsSection";
import type { ProjectMeta } from "./types";
import type { ViewMode } from "./types-view";
import type { SearchResult } from "./useIssueSearch";

interface MainContentProps {
	isSearchActive: boolean;
	searchLoading: boolean;
	searchResults: SearchResult[] | null;
	searchError: string | null;
	searchQuery: string;
	view: ViewMode;
	issues: Issue[];
	/** Projects for the ref tint — a row's ref takes its project's colour. */
	projects: ProjectMeta[];
	statuses: TaskStatus[];
	updatingId: string | null;
	updatingPriorityId: string | null;
	changeStatus: (issueId: string, statusId: string) => void;
	changePriority: (issueId: string, priority: string) => void;
	sortBy: SortKey;
	sortDir: "asc" | "desc";
	onSort: (key: SortKey) => void;
	nextCursor: string | number | null;
	loadingMore: boolean;
	loadMore: () => void;
	/** Switch to the Backlog view (the board links to it for issues it doesn't show). */
	onShowBacklog?: () => void;
	onShowDone?: () => void;
}

export default function MainContent({
	isSearchActive,
	searchLoading,
	searchResults,
	searchError,
	searchQuery,
	view,
	issues,
	projects,
	statuses,
	updatingId,
	updatingPriorityId,
	changeStatus,
	changePriority,
	sortBy,
	sortDir,
	onSort,
	nextCursor,
	loadingMore,
	loadMore,
	onShowBacklog,
	onShowDone,
}: MainContentProps) {
	if (isSearchActive) {
		return (
			<SearchResultsSection
				searchLoading={searchLoading}
				searchResults={searchResults}
				searchError={searchError}
				searchQuery={searchQuery}
			/>
		);
	}
	if (view === "board") {
		return (
			<BoardView
				issues={issues}
				projects={projects}
				statuses={statuses}
				changeStatus={changeStatus}
				onShowBacklog={onShowBacklog}
				onShowDone={onShowDone}
			/>
		);
	}
	if (view === "backlog") {
		return (
			<BacklogView
				issues={issues}
				projects={projects}
				statuses={statuses}
				updatingId={updatingId}
				updatingPriorityId={updatingPriorityId}
				changeStatus={changeStatus}
				changePriority={changePriority}
				sortBy={sortBy}
				sortDir={sortDir}
				onSort={onSort}
			/>
		);
	}
	return (
		<ListSection
			issues={issues}
			projects={projects}
			statuses={statuses}
			updatingId={updatingId}
			updatingPriorityId={updatingPriorityId}
			changeStatus={changeStatus}
			changePriority={changePriority}
			sortBy={sortBy}
			sortDir={sortDir}
			onSort={onSort}
			nextCursor={nextCursor}
			loadingMore={loadingMore}
			loadMore={loadMore}
		/>
	);
}
