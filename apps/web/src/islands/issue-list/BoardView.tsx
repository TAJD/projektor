import type { JSX } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { t } from "../../i18n";
import { issueUrl } from "../../utils/issue-url";
import { projectColorForIssue, projectRefStyle } from "../../utils/project-color";
import {
	type AssigneeRef,
	assigneeInitials,
	assigneeNames,
	BOARD_COLUMNS,
	categoryColor,
	getBacklogIssues,
	getBoardColumnIssues,
	getDropStatusForColumn,
	type Issue,
	issueAssignees,
	rankTarget,
	type TaskStatus,
} from "../board-utils";
import type { Member } from "../issue-detail-helpers";
import { Badge } from "../ui/Badge";
import { TagChips } from "../ui/TagChips";
import {
	AssigneeSelect,
	dropEdgeShadow,
	getStoryPoints,
	KEY_SHORTCUTS,
	priorityBadge,
	type Reorder,
	reorderByKey,
	StatusSelect,
	spBadge,
} from "./issue-render-helpers";
import type { ProjectMeta } from "./types";
import { type DragSourceProps, usePointerDrag } from "./usePointerDrag";

function BoardCard({
	issue,
	projects,
	statuses,
	members,
	dragging,
	dropShadow,
	dragProps,
	linkProps,
	changeStatus,
	changeAssignees,
}: {
	dragging: boolean;
	dropShadow: string | undefined;
	/** The whole card starts a drag: after a small move with a mouse, a long press on touch. */
	dragProps: DragSourceProps;
	/** Alt+ArrowUp / Alt+ArrowDown on the focused card's link moves it within its column. */
	linkProps: Pick<JSX.HTMLAttributes<HTMLAnchorElement>, "onKeyDown" | "aria-keyshortcuts">;
	issue: Issue;
	/** Projects for the ref tint — a card's ref takes its project's colour. */
	projects: ProjectMeta[];
	statuses: TaskStatus[];
	members: Member[];
	changeStatus: (issueId: string, statusId: string) => void;
	changeAssignees: (issueId: string, assignees: AssigneeRef[]) => void;
}) {
	const pts = getStoryPoints(issue);
	// Multiple assignees (Dec 2026): the avatar shows the first assignee's
	// initials, with a "+N" for the rest; the tooltip lists the full set.
	const assignees = issueAssignees(issue);
	const firstAssignee = assignees[0];
	return (
		<article
			key={issue.id}
			class={[
				"bg-surface border border-border rounded-md px-3 py-2.5 shadow-elevation-sm select-none",
				"transition-all duration-150 hover:shadow-elevation-md hover:border-accent hover:-translate-y-px",
			].join(" ")}
			data-drag-id={issue.id}
			{...dragProps}
			style={{
				opacity: dragging ? 0.4 : 1,
				boxShadow: dropShadow,
			}}
		>
			<a
				href={issueUrl(issue.project_key, issue.number, issue.title, issue.id)}
				class="block no-underline"
				draggable={false}
				{...linkProps}
			>
				<div
					class="font-mono text-xs text-text-muted mb-1"
					style={projectRefStyle(projectColorForIssue(projects, issue.project_id ?? null))}
				>
					{issue.project_key ? `${issue.project_key}-${issue.number}` : `#${issue.number}`}
				</div>
				<div class="text-sm font-medium text-text-base leading-[1.35] mb-2">{issue.title}</div>
				<TagChips tags={issue.tags} max={3} class="mb-2" />
				<div class="flex justify-between items-center gap-2">
					<div class="flex items-center gap-1.5">
						{priorityBadge(issue)}
						{pts && spBadge(pts)}
					</div>
					{firstAssignee && (
						<span
							class="flex items-center gap-1 shrink-0 max-sm:hidden"
							title={assigneeNames(assignees)}
						>
							<span
								class={[
									"w-6 h-6 rounded-full bg-accent text-on-accent text-xs font-bold flex items-center",
									"justify-center shrink-0 uppercase",
								].join(" ")}
							>
								{assigneeInitials(firstAssignee.name ?? firstAssignee.id)}
							</span>
							{assignees.length > 1 && (
								<span class="text-xs font-bold text-text-muted">+{assignees.length - 1}</span>
							)}
						</span>
					)}
				</div>
			</a>
			{/* Mobile-only: a tap-to-open status menu (PROJ-416), so a card can
			    change status without a long-press drag across the stacked columns.
			    Rendered as a sibling of the <a>, not nested inside it, so the interactive Select never lands inside
			    anchor content (matching the ListSection desktop-table/mobile-card
			    convention, and avoiding an invalid interactive-in-anchor nesting). */}
			<div class="hidden max-sm:flex flex-wrap items-center gap-2 mt-2">
				<StatusSelect
					issue={issue}
					statuses={statuses}
					busy={false}
					onChange={(statusId) => changeStatus(issue.id, statusId)}
				/>
				<AssigneeSelect
					issue={issue}
					members={members}
					onChange={(a) => changeAssignees(issue.id, a)}
				/>
			</div>
		</article>
	);
}

/**
 * Backlog issues deliberately have no board column (the Backlog view is where they are
 * triaged), but the count above the board still includes them — so without this note a
 * board of backlog-only issues reads as "6 issues" over four empty columns.
 */
function BacklogNote({ count, onShowBacklog }: { count: number; onShowBacklog?: () => void }) {
	if (count === 0) return null;
	return (
		<p class="m-0 mb-3 text-sm text-text-muted" data-testid="board-backlog-note">
			{t("issues.board.backlogNote", { count })}{" "}
			{onShowBacklog && (
				<button
					type="button"
					onClick={onShowBacklog}
					class="bg-transparent border-none p-0 text-accent underline cursor-pointer font-[inherit]"
				>
					{t("issues.board.viewBacklog")}
				</button>
			)}
		</p>
	);
}

export default function BoardView({
	issues,
	projects,
	statuses,
	members,
	changeStatus,
	changeAssignees,
	onShowBacklog,
	onShowDone,
	reorder = null,
}: {
	reorder?: Reorder | null;
	issues: Issue[];
	/** Projects for the ref tint — a card's ref takes its project's colour. */
	projects: ProjectMeta[];
	statuses: TaskStatus[];
	members: Member[];
	changeStatus: (issueId: string, statusId: string) => void;
	changeAssignees: (issueId: string, assignees: AssigneeRef[]) => void;
	onShowBacklog?: () => void;
	onShowDone?: () => void;
}) {
	const [dragOverColumn, setDragOverColumn] = useState<string | null>(null);
	const [overCardId, setOverCardId] = useState<string | null>(null);
	const columns = BOARD_COLUMNS.map((col) => ({
		col,
		issues: getBoardColumnIssues(issues, col.category, statuses),
		dropStatusId: getDropStatusForColumn(statuses, col.category)?.id,
	}));
	// Where a drag is: the column under the pointer, the column the card came from, and
	// the card under the pointer when it is in that same column (a reorder).
	const locate = (dragId: string, el: Element | null) => {
		const from = columns.find((c) => c.issues.some((i) => i.id === dragId));
		const category = el?.closest("[data-drop-column]")?.getAttribute("data-drop-column");
		const to = columns.find((c) => c.col.category === category);
		const cardId = el?.closest("[data-drag-id]")?.getAttribute("data-drag-id") ?? null;
		return { from, to, cardId: to && to === from ? cardId : null };
	};
	const drag = usePointerDrag({
		longPress: true,
		onOver: (dragId, el) => {
			const { from, to, cardId } = locate(dragId, el);
			setDragOverColumn(from && to && to !== from ? to.col.category : null);
			setOverCardId(reorder ? cardId : null);
		},
		onDrop: (dragId, el) => {
			const { from, to, cardId } = locate(dragId, el);
			// No `from`: a refetch took the card off the board mid-drag. Leave it alone.
			if (!from || !to) return;
			if (to !== from) {
				if (to.dropStatusId) changeStatus(dragId, to.dropStatusId);
				return;
			}
			const target = reorder && cardId && rankTarget(to.issues, dragId, cardId, reorder.sortDir);
			if (reorder && target) reorder.onMove(dragId, target);
		},
		onEnd: () => {
			setDragOverColumn(null);
			setOverCardId(null);
		},
	});
	const rowRef = useRef<HTMLDivElement>(null);
	const [rowHeight, setRowHeight] = useState<string | undefined>(undefined);

	useLayoutEffect(() => {
		const row = rowRef.current;
		if (!row) return;
		const fitToViewport = () => {
			if (window.innerWidth < 640) {
				setRowHeight(undefined);
				return;
			}
			const top = Math.round(row.getBoundingClientRect().top + window.scrollY);
			setRowHeight(`max(24rem, calc(100dvh - ${top}px - 2rem))`);
		};
		fitToViewport();
		const observer = new ResizeObserver(fitToViewport);
		observer.observe(document.body);
		window.addEventListener("resize", fitToViewport);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", fitToViewport);
		};
	}, []);

	return (
		<>
			<BacklogNote count={getBacklogIssues(issues).length} onShowBacklog={onShowBacklog} />
			<div
				ref={rowRef}
				class="flex gap-4 overflow-x-auto max-sm:flex-col"
				style={{ height: rowHeight }}
			>
				{columns.map(({ col, issues: colIssues }) => {
					const isOver = dragOverColumn === col.category;

					return (
						<section
							key={col.category}
							aria-label={t("issues.board.columnLabel", { column: col.label })}
							class="flex-1 min-w-[240px] min-h-0 flex flex-col max-sm:flex-none max-sm:w-full max-sm:min-w-0"
							data-drop-column={col.category}
						>
							<div class="px-3 py-2 bg-surface rounded-t-md border border-b-0 border-border flex justify-between items-center">
								<span class="flex flex-wrap items-baseline gap-x-2">
									<span
										class="font-semibold text-sm"
										style={{ color: categoryColor(col.category) }}
									>
										{col.label}
									</span>
									{col.category === "done" && (
										<span class="text-xs text-text-muted" data-testid="board-done-note">
											{t("issues.board.doneNote")}
											{onShowDone && (
												<>
													{" · "}
													<button
														type="button"
														onClick={onShowDone}
														class="bg-transparent border-none p-0 text-accent underline cursor-pointer font-[inherit]"
													>
														{t("issues.board.viewAllDone")}
													</button>
												</>
											)}
										</span>
									)}
								</span>
								<Badge
									class={[
										"text-xs text-text-muted bg-bg rounded-full px-[0.45rem] py-[0.1rem]",
										"font-semibold border border-border",
									].join(" ")}
								>
									{colIssues.length}
								</Badge>
							</div>

							<div
								class={[
									"flex-1 rounded-b-md min-h-24 max-sm:max-h-[62vh] overflow-y-auto p-2 flex flex-col gap-2",
									"transition-[border-color,background] duration-100",
								].join(" ")}
								data-drag-list=""
								style={{
									border: `1px solid ${isOver ? "var(--accent)" : "var(--border)"}`,
									background: isOver ? "var(--dropzone-bg)" : "var(--bg)",
								}}
							>
								{colIssues.length === 0 ? (
									<p class="text-ui text-text-muted text-center py-4 m-0">
										{t("issues.board.noIssues")}
									</p>
								) : (
									colIssues.map((issue) => (
										<BoardCard
											key={issue.id}
											issue={issue}
											projects={projects}
											statuses={statuses}
											dragging={drag.dragId === issue.id}
											dropShadow={dropEdgeShadow(colIssues, drag.dragId, overCardId, issue.id)}
											dragProps={drag.sourceProps(issue.id)}
											linkProps={
												reorder
													? {
															"aria-keyshortcuts": KEY_SHORTCUTS,
															onKeyDown: (e: KeyboardEvent) =>
																reorderByKey(e, colIssues, reorder, issue.id),
														}
													: {}
											}
											members={members}
											changeStatus={changeStatus}
											changeAssignees={changeAssignees}
										/>
									))
								)}
							</div>
						</section>
					);
				})}
			</div>
		</>
	);
}
