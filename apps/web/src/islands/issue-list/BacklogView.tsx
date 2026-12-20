import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { formatIssueRef } from "../../lib/issue-ref";
import { formatUnixDate } from "../../utils/date-input";
import { issueUrl, sprintBoardUrl } from "../../utils/issue-url";
import { projectColorForIssue, projectRefStyle } from "../../utils/project-color";
import {
	type AssigneeRef,
	type BacklogSprint,
	groupIssuesBySprint,
	type Issue,
	type SortKey,
	type TaskStatus,
} from "../board-utils";
import type { Member } from "../issue-detail-helpers";
import { Badge } from "../ui/Badge";
import { CopyButton } from "../ui/CopyButton";
import { EmptyState } from "../ui/EmptyState";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "../ui/Table";
import {
	AssigneeSelect,
	getStoryPoints,
	PrioritySelect,
	SortableHeader,
	StatusSelect,
	spBadge,
} from "./issue-render-helpers";
import type { ProjectMeta } from "./types";

function applyBacklogOrder(issues: readonly Issue[], backlogOrder: string[]): readonly Issue[] {
	if (backlogOrder.length === 0) return issues;
	const inOrder = backlogOrder.flatMap((id) => {
		const issue = issues.find((i) => i.id === id);
		return issue ? [issue] : [];
	});
	const orderedIds = new Set(backlogOrder);
	const rest = issues.filter((i) => !orderedIds.has(i.id));
	return [...inOrder, ...rest];
}

function BacklogTableHead({
	sortBy,
	sortDir,
	onSort,
}: {
	sortBy: SortKey;
	sortDir: "asc" | "desc";
	onSort: (key: SortKey) => void;
}) {
	return (
		<TableHead>
			<TableRow class="bg-surface">
				<TableHeaderCell class="w-8 px-2" />
				<SortableHeader
					label="#"
					sortKey="number"
					sortBy={sortBy}
					sortDir={sortDir}
					onSort={onSort}
				/>
				<SortableHeader
					label="Title"
					sortKey="title"
					sortBy={sortBy}
					sortDir={sortDir}
					onSort={onSort}
					extraClass="w-full"
				/>
				<SortableHeader
					label="Priority"
					sortKey="priority"
					sortBy={sortBy}
					sortDir={sortDir}
					onSort={onSort}
				/>
				<SortableHeader
					label="Assignee"
					sortKey="assignee"
					sortBy={sortBy}
					sortDir={sortDir}
					onSort={onSort}
				/>
				<SortableHeader
					label="Status"
					sortKey="status"
					sortBy={sortBy}
					sortDir={sortDir}
					onSort={onSort}
				/>
			</TableRow>
		</TableHead>
	);
}

interface EditProps {
	/** Projects for the ref tint — a row's ref takes its project's colour. */
	projects: ProjectMeta[];
	statuses: TaskStatus[];
	members: Member[];
	updatingId: string | null;
	updatingPriorityId: string | null;
	changeStatus: (issueId: string, statusId: string) => void;
	changePriority: (issueId: string, priority: string) => void;
	changeAssignees: (issueId: string, assignees: AssigneeRef[]) => void;
}

interface RowProps extends EditProps {
	issue: Issue;
	isDragging: boolean;
	isOver: boolean;
	drag?: DragProps;
}

function BacklogRow({
	issue,
	projects,
	statuses,
	members,
	updatingId,
	updatingPriorityId,
	changeStatus,
	changePriority,
	changeAssignees,
	isDragging,
	isOver,
	drag,
}: RowProps) {
	const pts = getStoryPoints(issue);
	return (
		<TableRow
			key={issue.id}
			class="border-b border-border group"
			draggable={!!drag}
			onDragStart={drag && ((e: DragEvent) => drag.onDragStart(e, issue.id))}
			onDragOver={drag && ((e: DragEvent) => drag.onDragOver(e, issue.id))}
			onDrop={drag && ((e: DragEvent) => drag.onDrop(e, issue.id))}
			onDragEnd={drag?.onDragEnd}
			style={{
				opacity: isDragging ? 0.5 : 1,
				boxShadow: isOver ? "inset 0 2px 0 0 var(--accent)" : undefined,
			}}
		>
			<TableCell class="px-2 w-8">
				<span
					class="text-text-muted opacity-0 group-hover:opacity-100 transition-opacity select-none text-base leading-none"
					style={{ cursor: isDragging ? "grabbing" : "grab" }}
					aria-hidden="true"
				>
					⠿
				</span>
			</TableCell>
			<TableCell class="whitespace-nowrap">
				<a
					href={issueUrl(issue.project_key, issue.number, issue.title, issue.id)}
					class="text-text-muted font-mono text-ui no-underline hover:underline focus:underline"
					style={projectRefStyle(projectColorForIssue(projects, issue.project_id ?? null))}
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
}

function BacklogMobileCards({
	issues,
	projects,
	statuses,
	members,
	updatingId,
	updatingPriorityId,
	changeStatus,
	changePriority,
	changeAssignees,
}: EditProps & { issues: readonly Issue[] }) {
	return (
		<div class="hidden max-sm:flex max-sm:flex-col max-sm:gap-3">
			{issues.map((issue) => (
				<div key={issue.id} class="py-3 px-4 border border-border rounded-md bg-surface">
					<a
						href={issueUrl(issue.project_key, issue.number, issue.title, issue.id)}
						class="inline-block font-mono text-ui text-text-muted no-underline hover:underline focus:underline mb-1"
						style={projectRefStyle(projectColorForIssue(projects, issue.project_id ?? null))}
					>
						{formatIssueRef(issue.project_key, issue.number)}
					</a>
					<a
						href={issueUrl(issue.project_key, issue.number, issue.title, issue.id)}
						class="no-underline"
					>
						<div class="text-sm text-text-base font-medium mb-2">{issue.title}</div>
					</a>
					<div class="flex gap-[0.375rem] flex-wrap items-center">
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
					</div>
				</div>
			))}
		</div>
	);
}

interface DragProps {
	dragId: string | null;
	overId: string | null;
	onDragStart: (e: DragEvent, issueId: string) => void;
	onDragOver: (e: DragEvent, issueId: string) => void;
	onDrop: (e: DragEvent, issueId: string) => void;
	onDragEnd: () => void;
	onDragLeave: (e: DragEvent) => void;
}

interface SectionBodyProps extends EditProps {
	issues: readonly Issue[];
	sortBy: SortKey;
	sortDir: "asc" | "desc";
	onSort: (key: SortKey) => void;
	emptyText: string;
	drag?: DragProps;
}

function BacklogSectionBody({
	issues,
	sortBy,
	sortDir,
	onSort,
	emptyText,
	drag,
	...edit
}: SectionBodyProps) {
	if (issues.length === 0) return <p class="text-text-muted m-0 py-2">{emptyText}</p>;
	return (
		<>
			<div class="overflow-x-auto max-sm:hidden">
				<Table>
					<BacklogTableHead sortBy={sortBy} sortDir={sortDir} onSort={onSort} />
					<TableBody onDragLeave={drag?.onDragLeave}>
						{issues.map((issue) => (
							<BacklogRow
								key={issue.id}
								issue={issue}
								{...edit}
								drag={drag}
								isDragging={drag?.dragId === issue.id}
								isOver={drag?.overId === issue.id && drag?.dragId !== issue.id}
							/>
						))}
					</TableBody>
				</Table>
			</div>

			<BacklogMobileCards issues={issues} {...edit} />
		</>
	);
}

function totalStoryPoints(issues: readonly Issue[]): number {
	return issues.reduce((sum, issue) => {
		const pts = Number(getStoryPoints(issue));
		return Number.isFinite(pts) ? sum + pts : sum;
	}, 0);
}

function BacklogSection({
	sectionId,
	title,
	badge,
	dates,
	issues,
	expanded,
	onToggle,
	actions,
	children,
}: {
	sectionId: string;
	title: string;
	badge?: string;
	dates?: string | null;
	issues: readonly Issue[];
	expanded: boolean;
	onToggle: () => void;
	actions?: ComponentChildren;
	children: ComponentChildren;
}) {
	const bodyId = `backlog-section-${sectionId}`;
	const points = totalStoryPoints(issues);
	return (
		<section class="mb-6" aria-label={title}>
			<div class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border pb-1 mb-2">
				<h2 class="section-title m-0">
					<button
						type="button"
						class="inline-flex items-center gap-2 min-h-[2rem] max-sm:min-h-[44px] bg-transparent border-0 p-0 text-inherit font-inherit cursor-pointer"
						aria-expanded={expanded}
						aria-controls={bodyId}
						onClick={onToggle}
					>
						<span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
						{title}
					</button>
				</h2>
				{badge && <Badge class="badge-pill border border-border text-text-muted">{badge}</Badge>}
				{dates && <span class="text-sm text-text-muted">{dates}</span>}
				<span class="text-sm text-text-muted">
					{issues.length} {issues.length === 1 ? "issue" : "issues"}
				</span>
				{points > 0 && <span class="text-sm text-text-muted">{points} pts</span>}
				{actions}
			</div>
			{expanded && <div id={bodyId}>{children}</div>}
		</section>
	);
}

function sprintDates(sprint: BacklogSprint): string | null {
	if (!sprint.startDate && !sprint.endDate) return null;
	return `${formatUnixDate(sprint.startDate)} – ${formatUnixDate(sprint.endDate)}`;
}

interface BacklogViewProps extends EditProps {
	issues: Issue[];
	sprints: BacklogSprint[] | null;
	projectKey: string;
	sortBy: SortKey;
	sortDir: "asc" | "desc";
	onSort: (key: SortKey) => void;
}

export default function BacklogView({
	issues,
	sprints,
	projectKey,
	sortBy,
	sortDir,
	onSort,
	...edit
}: BacklogViewProps) {
	const [backlogOrder, setBacklogOrder] = useState<string[]>([]);
	const [backlogDragId, setBacklogDragId] = useState<string | null>(null);
	const [backlogDragOverId, setBacklogDragOverId] = useState<string | null>(null);
	const [toggled, setToggled] = useState<Record<string, boolean>>({});

	const { sprintGroups, backlog } = groupIssuesBySprint(issues, sprints);
	if (issues.length === 0 && sprintGroups.length === 0) {
		return <EmptyState compact title="No backlog issues match the current filters." />;
	}
	const orderedIssues = applyBacklogOrder(backlog, backlogOrder);
	const isExpanded = (key: string) => toggled[key] ?? key === "backlog";
	const toggle = (key: string) => setToggled({ ...toggled, [key]: !isExpanded(key) });

	function onBacklogDragStart(e: DragEvent, issueId: string) {
		e.dataTransfer?.setData("text/plain", issueId);
		setBacklogDragId(issueId);
	}

	function onBacklogDragOver(e: DragEvent, issueId: string) {
		e.preventDefault();
		setBacklogDragOverId(issueId);
	}

	function onBacklogDrop(e: DragEvent, targetId: string) {
		e.preventDefault();
		const draggedId = e.dataTransfer?.getData("text/plain");
		if (!draggedId || draggedId === targetId) {
			setBacklogDragId(null);
			setBacklogDragOverId(null);
			return;
		}
		const ids = orderedIssues.map((i) => i.id);
		const without = ids.filter((id) => id !== draggedId);
		const targetIdx = without.indexOf(targetId);
		without.splice(targetIdx, 0, draggedId);
		setBacklogOrder(without);
		setBacklogDragId(null);
		setBacklogDragOverId(null);
	}

	function onBacklogDragEnd() {
		setBacklogDragId(null);
		setBacklogDragOverId(null);
	}

	const backlogDrag: DragProps = {
		dragId: backlogDragId,
		overId: backlogDragOverId,
		onDragStart: onBacklogDragStart,
		onDragOver: onBacklogDragOver,
		onDrop: onBacklogDrop,
		onDragEnd: onBacklogDragEnd,
		onDragLeave: (e: DragEvent) => {
			if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) {
				setBacklogDragOverId(null);
			}
		},
	};

	return (
		<>
			{sprints === null && (
				<p class="m-0 mb-3 text-sm text-text-muted" data-testid="backlog-pick-project">
					Sprints are planned per project. Choose a project to see its sprints; issues already in a
					sprint aren't listed here.
				</p>
			)}
			{sprintGroups.map(({ sprint, issues: sprintIssues }) => (
				<BacklogSection
					key={sprint.id}
					sectionId={sprint.id}
					title={sprint.name}
					badge={sprint.status === "active" ? "Active" : "Planned"}
					dates={sprintDates(sprint)}
					issues={sprintIssues}
					expanded={isExpanded(sprint.id)}
					onToggle={() => toggle(sprint.id)}
					actions={
						<>
							<a
								href={sprintBoardUrl(projectKey, sprint.id)}
								class="inline-flex items-center text-sm text-accent underline min-h-[2rem] max-sm:min-h-[44px]"
							>
								Open board
							</a>
							<CopyButton
								text={window.location.origin + sprintBoardUrl(projectKey, sprint.id)}
								label={`Copy link to sprint ${sprint.name}`}
								idleText="Copy link"
							/>
						</>
					}
				>
					<BacklogSectionBody
						issues={sprintIssues}
						sortBy={sortBy}
						sortDir={sortDir}
						onSort={onSort}
						emptyText="No issues in this sprint"
						{...edit}
					/>
				</BacklogSection>
			))}

			<BacklogSection
				sectionId="backlog"
				title="Backlog"
				issues={orderedIssues}
				expanded={isExpanded("backlog")}
				onToggle={() => toggle("backlog")}
			>
				<BacklogSectionBody
					issues={orderedIssues}
					sortBy={sortBy}
					sortDir={sortDir}
					onSort={onSort}
					emptyText="No issues in the backlog"
					drag={backlogDrag}
					{...edit}
				/>
			</BacklogSection>
		</>
	);
}
