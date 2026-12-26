import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { formatNumber, t } from "../../i18n";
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
	DragHandle,
	type DragHandleProps,
	type DragItemProps,
	getStoryPoints,
	PrioritySelect,
	type Reorder,
	SortableHeader,
	StatusSelect,
	spBadge,
	useReorderDrag,
} from "./issue-render-helpers";
import type { ProjectMeta } from "./types";

function BacklogTableHead({
	sortBy,
	sortDir,
	onSort,
	reorder,
}: {
	sortBy: SortKey;
	sortDir: "asc" | "desc";
	onSort: (key: SortKey) => void;
	reorder: boolean;
}) {
	return (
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
	reorder: Reorder | null;
	isDragging: boolean;
	dropShadow: string | undefined;
	dragProps: DragItemProps;
	handleProps: DragHandleProps;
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
	reorder,
	isDragging,
	dropShadow,
	dragProps,
	handleProps,
}: RowProps) {
	const pts = getStoryPoints(issue);
	return (
		<TableRow
			key={issue.id}
			class="border-b border-border"
			{...dragProps}
			style={{ opacity: isDragging ? 0.5 : 1, boxShadow: dropShadow }}
		>
			{reorder && (
				<TableCell class="px-2 whitespace-nowrap">
					<DragHandle {...handleProps} />
				</TableCell>
			)}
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
	reorder,
	drag,
}: EditProps & {
	issues: readonly Issue[];
	reorder: Reorder | null;
	drag: ReturnType<typeof useReorderDrag>;
}) {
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

interface SectionBodyProps extends EditProps {
	issues: readonly Issue[];
	sortBy: SortKey;
	sortDir: "asc" | "desc";
	onSort: (key: SortKey) => void;
	emptyText: string;
	reorder: Reorder | null;
}

function BacklogSectionBody({
	issues,
	sortBy,
	sortDir,
	onSort,
	emptyText,
	reorder,
	...edit
}: SectionBodyProps) {
	const drag = useReorderDrag(issues, reorder);
	if (issues.length === 0) return <p class="text-text-muted m-0 py-2">{emptyText}</p>;
	return (
		<>
			<div class="overflow-x-auto max-sm:hidden">
				<Table>
					<BacklogTableHead
						sortBy={sortBy}
						sortDir={sortDir}
						onSort={onSort}
						reorder={reorder !== null}
					/>
					<TableBody data-drag-list="">
						{issues.map((issue) => (
							<BacklogRow
								key={issue.id}
								issue={issue}
								reorder={reorder}
								{...edit}
								dragProps={drag.itemProps(issue.id)}
								handleProps={drag.handleProps(issue)}
								isDragging={drag.dragId === issue.id}
								dropShadow={drag.shadow(issue.id)}
							/>
						))}
					</TableBody>
				</Table>
			</div>

			<BacklogMobileCards issues={issues} reorder={reorder} drag={drag} {...edit} />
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
				<span class="text-sm text-text-muted">{t("issues.count", { count: issues.length })}</span>
				{points > 0 && (
					<span class="text-sm text-text-muted">
						{t("issues.backlog.points", { points: formatNumber(points) })}
					</span>
				)}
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
	reorder?: Reorder | null;
}

export default function BacklogView({
	issues,
	sprints,
	projectKey,
	sortBy,
	sortDir,
	onSort,
	reorder = null,
	...edit
}: BacklogViewProps) {
	const [toggled, setToggled] = useState<Record<string, boolean>>({});

	const { sprintGroups, backlog } = groupIssuesBySprint(issues, sprints);
	if (issues.length === 0 && sprintGroups.length === 0) {
		return <EmptyState compact title={t("issues.empty.backlog")} />;
	}
	const isExpanded = (key: string) => toggled[key] ?? key === "backlog";
	const toggle = (key: string) => setToggled({ ...toggled, [key]: !isExpanded(key) });

	return (
		<>
			{sprints === null && (
				<p class="m-0 mb-3 text-sm text-text-muted" data-testid="backlog-pick-project">
					{t("issues.backlog.pickProject")}
				</p>
			)}
			{sprintGroups.map(({ sprint, issues: sprintIssues }) => (
				<BacklogSection
					key={sprint.id}
					sectionId={sprint.id}
					title={sprint.name}
					badge={
						sprint.status === "active"
							? t("issues.sprint.statusOption.active")
							: t("issues.sprint.statusOption.planned")
					}
					dates={sprintDates(sprint)}
					issues={sprintIssues}
					expanded={isExpanded(sprint.id)}
					onToggle={() => toggle(sprint.id)}
					actions={
						<>
							<a
								href={sprintBoardUrl(projectKey, sprint)}
								class="inline-flex items-center text-sm text-accent underline min-h-[2rem] max-sm:min-h-[44px]"
							>
								{t("issues.sprint.openBoard")}
							</a>
							<CopyButton
								text={window.location.origin + sprintBoardUrl(projectKey, sprint)}
								label={t("issues.sprint.copyLinkLabel", { sprint: sprint.name })}
								idleText={t("common.copyLink")}
							/>
						</>
					}
				>
					<BacklogSectionBody
						issues={sprintIssues}
						sortBy={sortBy}
						sortDir={sortDir}
						onSort={onSort}
						emptyText={t("issues.backlog.emptySprint")}
						reorder={reorder}
						{...edit}
					/>
				</BacklogSection>
			))}

			<BacklogSection
				sectionId="backlog"
				title={t("issues.backlog.title")}
				issues={backlog}
				expanded={isExpanded("backlog")}
				onToggle={() => toggle("backlog")}
			>
				<BacklogSectionBody
					issues={backlog}
					sortBy={sortBy}
					sortDir={sortDir}
					onSort={onSort}
					emptyText={t("issues.backlog.empty")}
					reorder={reorder}
					{...edit}
				/>
			</BacklogSection>
		</>
	);
}
