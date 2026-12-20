import type { AssigneeRef, BacklogSprint, Issue, SortKey, TaskStatus } from "../board-utils";
import type { Member } from "../issue-detail-helpers";
import BacklogView from "./BacklogView";
import BoardView from "./BoardView";
import type { Reorder } from "./issue-render-helpers";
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
	sprints: BacklogSprint[] | null;
	projectKey: string;
	/** Projects for the ref tint — a row's ref takes its project's colour. */
	projects: ProjectMeta[];
	statuses: TaskStatus[];
	members: Member[];
	updatingId: string | null;
	updatingPriorityId: string | null;
	changeStatus: (issueId: string, statusId: string) => void;
	changePriority: (issueId: string, priority: string) => void;
	changeAssignees: (issueId: string, assignees: AssigneeRef[]) => void;
	sortBy: SortKey;
	sortDir: "asc" | "desc";
	onSort: (key: SortKey) => void;
	nextCursor: string | number | null;
	loadingMore: boolean;
	loadMore: () => void;
	/** Switch to the Backlog view (the board links to it for issues it doesn't show). */
	onShowBacklog?: () => void;
	onShowDone?: () => void;
	reorder?: Reorder | null;
}

export default function MainContent({
	isSearchActive,
	searchLoading,
	searchResults,
	searchError,
	searchQuery,
	view,
	issues,
	sprints,
	projectKey,
	projects,
	statuses,
	members,
	updatingId,
	updatingPriorityId,
	changeStatus,
	changePriority,
	changeAssignees,
	sortBy,
	sortDir,
	onSort,
	nextCursor,
	loadingMore,
	loadMore,
	onShowBacklog,
	onShowDone,
	reorder = null,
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
				members={members}
				changeStatus={changeStatus}
				changeAssignees={changeAssignees}
				onShowBacklog={onShowBacklog}
				onShowDone={onShowDone}
				reorder={reorder}
			/>
		);
	}
	if (view === "backlog") {
		return (
			<BacklogView
				issues={issues}
				sprints={sprints}
				projectKey={projectKey}
				projects={projects}
				statuses={statuses}
				members={members}
				updatingId={updatingId}
				updatingPriorityId={updatingPriorityId}
				changeStatus={changeStatus}
				changePriority={changePriority}
				changeAssignees={changeAssignees}
				sortBy={sortBy}
				sortDir={sortDir}
				onSort={onSort}
				reorder={reorder}
			/>
		);
	}
	return (
		<ListSection
			issues={issues}
			projects={projects}
			statuses={statuses}
			members={members}
			updatingId={updatingId}
			updatingPriorityId={updatingPriorityId}
			changeStatus={changeStatus}
			changePriority={changePriority}
			changeAssignees={changeAssignees}
			sortBy={sortBy}
			sortDir={sortDir}
			onSort={onSort}
			nextCursor={nextCursor}
			loadingMore={loadingMore}
			loadMore={loadMore}
			reorder={reorder}
		/>
	);
}
