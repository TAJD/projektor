import { useEffect, useRef } from "preact/hooks";
import { t } from "../../i18n";
import { formatIssueRef } from "../../lib/issue-ref";
import { issueUrl } from "../../utils/issue-url";
import { projectColorForIssue, projectRefStyle } from "../../utils/project-color";
import { useMediaQuery } from "../../utils/use-media-query";
import type { AssigneeRef, Issue, SortKey, TaskStatus } from "../board-utils";
import type { Member } from "../issue-detail-helpers";
import { EmptyState } from "../ui/EmptyState";
import { Loading } from "../ui/Loading";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "../ui/Table";
import { TagChips } from "../ui/TagChips";
import {
	AssigneeSelect,
	DragHandle,
	getStoryPoints,
	PrioritySelect,
	type Reorder,
	SortableHeader,
	StatusSelect,
	spBadge,
	useReorderDrag,
} from "./issue-render-helpers";
import type { ProjectMeta } from "./types";

interface ListSectionProps {
	issues: Issue[];
	statuses: TaskStatus[];
	/** Projects for the ref tint — a row's ref takes its project's colour. */
	projects: ProjectMeta[];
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
	reorder?: Reorder | null;
}

interface RowsProps {
	issues: Issue[];
	statuses: TaskStatus[];
	/** Projects for the ref tint — a row's ref takes its project's colour. */
	projects: ProjectMeta[];
	members: Member[];
	updatingId: string | null;
	updatingPriorityId: string | null;
	changeStatus: (issueId: string, statusId: string) => void;
	changePriority: (issueId: string, priority: string) => void;
	changeAssignees: (issueId: string, assignees: AssigneeRef[]) => void;
	reorder: Reorder | null;
}

function DesktopTable({
	issues,
	statuses,
	projects,
	members,
	updatingId,
	updatingPriorityId,
	changeStatus,
	changePriority,
	changeAssignees,
	reorder,
	sortBy,
	sortDir,
	onSort,
}: RowsProps & { sortBy: SortKey; sortDir: "asc" | "desc"; onSort: (key: SortKey) => void }) {
	const drag = useReorderDrag(issues, reorder);
	return (
		<div class="overflow-x-auto max-sm:hidden">
			<Table>
				<TableHead>
					<TableRow class="bg-surface">
						{reorder && (
							<TableHeaderCell class="px-2">
								<span class="sr-only">{t("issues.table.reorder")}</span>
							</TableHeaderCell>
						)}
						<SortableHeader
							label="#"
							sortKey="number"
							sortBy={sortBy}
							sortDir={sortDir}
							onSort={onSort}
						/>
						<SortableHeader
							label={t("issues.field.title")}
							sortKey="title"
							sortBy={sortBy}
							sortDir={sortDir}
							onSort={onSort}
							extraClass="w-full"
						/>
						<SortableHeader
							label={t("issues.field.priority")}
							sortKey="priority"
							sortBy={sortBy}
							sortDir={sortDir}
							onSort={onSort}
						/>
						<SortableHeader
							label={t("issues.field.assignee")}
							sortKey="assignee"
							sortBy={sortBy}
							sortDir={sortDir}
							onSort={onSort}
						/>
						<SortableHeader
							label={t("issues.field.status")}
							sortKey="status"
							sortBy={sortBy}
							sortDir={sortDir}
							onSort={onSort}
						/>
					</TableRow>
				</TableHead>
				<TableBody data-drag-list="">
					{issues.map((issue) => {
						const pts = getStoryPoints(issue);
						return (
							<TableRow
								key={issue.id}
								class="border-b border-border"
								{...drag.itemProps(issue.id)}
								style={{
									opacity: drag.dragId === issue.id ? 0.5 : 1,
									boxShadow: drag.shadow(issue.id),
								}}
							>
								{reorder && (
									<TableCell class="px-2 whitespace-nowrap">
										<DragHandle {...drag.handleProps(issue)} />
									</TableCell>
								)}
								<TableCell class="whitespace-nowrap">
									<a
										href={issueUrl(issue.project_key, issue.number, issue.title, issue.id)}
										class="text-text-muted font-mono text-ui no-underline hover:underline focus:underline"
										style={projectRefStyle(
											projectColorForIssue(projects, issue.project_id ?? null)
										)}
									>
										{formatIssueRef(issue.project_key, issue.number)}
									</a>
								</TableCell>
								<TableCell class="text-text-base">
									<a
										href={issueUrl(issue.project_key, issue.number, issue.title, issue.id)}
										class="text-text-base no-underline hover:underline focus:underline"
									>
										{issue.title}
									</a>
									<TagChips tags={issue.tags} class="mt-1" />
								</TableCell>
								<TableCell class="whitespace-nowrap">
									<div class="flex items-center gap-[0.375rem]">
										<PrioritySelect
											issue={issue}
											busy={updatingPriorityId === issue.id}
											onChange={(v) => changePriority(issue.id, v)}
										/>
										{pts && spBadge(pts)}
									</div>
								</TableCell>
								<TableCell class="whitespace-nowrap text-text-base">
									<AssigneeSelect
										issue={issue}
										members={members}
										onChange={(a) => changeAssignees(issue.id, a)}
									/>
								</TableCell>
								<TableCell class="whitespace-nowrap">
									<StatusSelect
										issue={issue}
										statuses={statuses}
										busy={updatingId === issue.id}
										onChange={(v) => changeStatus(issue.id, v)}
									/>
								</TableCell>
							</TableRow>
						);
					})}
				</TableBody>
			</Table>
		</div>
	);
}

function MobileCards({
	issues,
	statuses,
	projects,
	members,
	updatingId,
	updatingPriorityId,
	changeStatus,
	changePriority,
	changeAssignees,
	reorder,
}: RowsProps) {
	const drag = useReorderDrag(issues, reorder);
	return (
		<div class="hidden max-sm:flex max-sm:flex-col max-sm:gap-3" data-drag-list="">
			{issues.map((issue) => (
				<div
					key={issue.id}
					class="py-3 px-4 border border-border rounded-md bg-surface"
					{...drag.itemProps(issue.id)}
					style={{
						opacity: drag.dragId === issue.id ? 0.5 : 1,
						boxShadow: drag.shadow(issue.id),
					}}
				>
					<a
						href={issueUrl(issue.project_key, issue.number, issue.title, issue.id)}
						class="block no-underline mb-2 group"
					>
						<span
							class="block font-mono text-xs text-text-muted mb-0.5"
							style={projectRefStyle(projectColorForIssue(projects, issue.project_id ?? null))}
						>
							{formatIssueRef(issue.project_key, issue.number)}
						</span>
						<span class="block text-sm leading-snug text-text-base font-medium group-hover:underline group-focus:underline">
							{issue.title}
						</span>
					</a>
					<TagChips tags={issue.tags} class="mb-2" />
					<div class="flex gap-2 flex-wrap items-center">
						<PrioritySelect
							issue={issue}
							busy={updatingPriorityId === issue.id}
							onChange={(v) => changePriority(issue.id, v)}
						/>
						<StatusSelect
							issue={issue}
							statuses={statuses}
							busy={updatingId === issue.id}
							onChange={(v) => changeStatus(issue.id, v)}
						/>
						<AssigneeSelect
							issue={issue}
							members={members}
							onChange={(a) => changeAssignees(issue.id, a)}
						/>
						{reorder && (
							<span class="ml-auto inline-flex">
								<DragHandle {...drag.handleProps(issue)} />
							</span>
						)}
					</div>
				</div>
			))}
		</div>
	);
}

export default function ListSection({
	issues,
	statuses,
	projects,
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
	reorder = null,
}: ListSectionProps) {
	// Auto-paginate on scroll (PROJ-303): load the next page as soon as the sentinel
	// at the bottom of the list scrolls into view, instead of requiring a manual click.
	const sentinelRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (nextCursor == null) return;
		const node = sentinelRef.current;
		if (!node) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) loadMore();
			},
			{ rootMargin: "400px" }
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [nextCursor, loadMore]);

	// PROJ-862: render ONE layout (Tailwind's max-sm breakpoint), not both hidden by CSS.
	const isMobile = useMediaQuery("(max-width: 639.98px)");

	if (issues.length === 0) {
		return <EmptyState compact title={t("issues.empty.list")} />;
	}

	const rows: RowsProps = {
		issues,
		statuses,
		projects,
		members,
		updatingId,
		updatingPriorityId,
		changeStatus,
		changePriority,
		changeAssignees,
		reorder,
	};

	return (
		<>
			{!isMobile && <DesktopTable {...rows} sortBy={sortBy} sortDir={sortDir} onSort={onSort} />}

			{isMobile && <MobileCards {...rows} />}

			{/* Auto-load sentinel (PROJ-201/303): fetches the next page once it scrolls
			    into view; only rendered while the server has another page. */}
			{nextCursor != null && (
				<div ref={sentinelRef} class="flex justify-center mt-4 py-2">
					{loadingMore && (
						<Loading text={t("issues.loadingMore")} class="text-sm text-text-muted" />
					)}
				</div>
			)}
		</>
	);
}
