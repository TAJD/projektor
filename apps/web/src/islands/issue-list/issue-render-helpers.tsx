import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { formatIssueRef } from "../../lib/issue-ref";
import { statusDisplayName } from "../../lib/status";
import { PRIORITY_OPTIONS } from "../../utils/issue-utils";
import {
	type AssigneeRef,
	assigneeLabel,
	assigneeNames,
	categoryColor,
	type Issue,
	issueAssignees,
	type RankTarget,
	rankTarget,
	type SortKey,
	type TaskStatus,
} from "../board-utils";
import type { Member } from "../issue-detail-helpers";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { ArrowDownIcon, ArrowUpIcon } from "../ui/icons";
import MultiSelect from "../ui/MultiSelect";
import Select from "../ui/Select";
import { TableHeaderCell } from "../ui/Table";

export function getStoryPoints(issue: Issue): string | null {
	const field = (issue.customFields ?? []).find((f) => f.key === "story_points");
	return field?.value ?? null;
}

export function spBadge(pts: string) {
	return (
		<Badge
			class={[
				"text-xs text-text-muted bg-surface border border-border rounded-sm px-[0.3rem]",
				"font-semibold whitespace-nowrap leading-[1.6]",
			].join(" ")}
		>
			{pts} SP
		</Badge>
	);
}

export function priorityBadge(issue: Issue) {
	return (
		<Badge
			class="font-semibold capitalize"
			style={{
				background: `var(--priority-${issue.priority}-bg, var(--priority-low-bg))`,
				color: `var(--priority-${issue.priority}-text, var(--text-muted))`,
			}}
		>
			{issue.priority === "none" ? "–" : issue.priority}
		</Badge>
	);
}

export function statusBadge(issue: Issue) {
	return (
		<span class="font-medium text-sm" style={{ color: categoryColor(issue.status_category) }}>
			{statusDisplayName(issue.status_name, issue.status_key)}
		</span>
	);
}

export function PrioritySelect({
	issue,
	busy,
	onChange,
}: {
	issue: Issue;
	busy: boolean;
	onChange: (value: string) => void;
}) {
	const ref = issue.project_key ? `${issue.project_key}-${issue.number}` : issue.number;
	return (
		<Select
			ariaLabel={`Change priority for issue ${ref}`}
			value={issue.priority}
			disabled={busy}
			compact
			capitalize
			onChange={onChange}
			options={PRIORITY_OPTIONS}
			buttonStyle={{
				background: `var(--priority-${issue.priority}-bg, var(--priority-low-bg))`,
				color: `var(--priority-${issue.priority}-text, var(--text-muted))`,
				fontWeight: 500,
				borderColor: "transparent",
			}}
		/>
	);
}

export function StatusSelect({
	issue,
	statuses,
	busy,
	onChange,
}: {
	issue: Issue;
	statuses: TaskStatus[];
	busy: boolean;
	onChange: (value: string) => void;
}) {
	if (statuses.length === 0) return statusBadge(issue);
	return (
		<Select
			ariaLabel={`Change status for issue ${formatIssueRef(issue.project_key, issue.number)}`}
			value={issue.status_id ?? ""}
			disabled={busy}
			compact
			onChange={onChange}
			options={statuses.map((s) => ({ value: s.id, label: s.name }))}
			buttonStyle={{
				color: categoryColor(issue.status_category),
				fontWeight: 500,
			}}
		/>
	);
}

export function AssigneeSelect({
	issue,
	members,
	onChange,
}: {
	issue: Issue;
	members: readonly Member[];
	onChange: (assignees: AssigneeRef[]) => void;
}) {
	const current = issueAssignees(issue);
	if (members.length === 0) {
		return current.length === 0 ? (
			<span class="text-text-muted">—</span>
		) : (
			<span class="text-sm text-text-base" title={assigneeNames(current)}>
				{assigneeLabel(current)}
			</span>
		);
	}
	const options = [
		...members.map((m) => ({ value: m.id, label: m.name ?? m.email })),
		...current
			.filter((a) => !members.some((m) => m.id === a.id))
			.map((a) => ({ value: a.id, label: a.name ?? a.id })),
	];
	return (
		<MultiSelect
			ariaLabel={`Change assignees for issue ${formatIssueRef(issue.project_key, issue.number)}`}
			values={current.map((a) => a.id)}
			compact
			onChange={(ids) =>
				onChange(
					ids.map((id) => ({
						id,
						name: options.find((o) => o.value === id)?.label ?? null,
					}))
				)
			}
			options={options}
		/>
	);
}

export function SortableHeader({
	label,
	sortKey,
	sortBy,
	sortDir,
	onSort,
	extraClass,
}: {
	label: string;
	sortKey: SortKey;
	sortBy: SortKey;
	sortDir: "asc" | "desc";
	onSort: (key: SortKey) => void;
	extraClass?: string;
}) {
	const active = sortBy === sortKey;
	return (
		<TableHeaderCell class={["", extraClass ?? ""].join(" ").trim()}>
			<button
				type="button"
				onClick={() => onSort(sortKey)}
				class={[
					"inline-flex items-center gap-0.5 min-h-6 min-w-6 cursor-pointer bg-transparent border-none p-0 font-semibold",
					"text-text-base text-sm hover:text-accent",
				].join(" ")}
			>
				{label}
				{active && (
					<span aria-hidden="true" className="inline-flex">
						{sortDir === "asc" ? (
							<ArrowUpIcon className="h-3.5 w-3.5" aria-hidden="true" />
						) : (
							<ArrowDownIcon className="h-3.5 w-3.5" aria-hidden="true" />
						)}
					</span>
				)}
			</button>
		</TableHeaderCell>
	);
}

export interface Reorder {
	sortDir: "asc" | "desc";
	onMove: (issueId: string, target: RankTarget) => void;
}

function moveNextTo(list: readonly Issue[], reorder: Reorder, issueId: string, toId: string) {
	const target = rankTarget(list, issueId, toId, reorder.sortDir);
	if (target) reorder.onMove(issueId, target);
	return target !== null;
}

export function ReorderButtons({
	issue,
	list,
	reorder,
	class: extraClass,
}: {
	issue: Issue;
	list: readonly Issue[];
	reorder: Reorder;
	class?: string;
}) {
	const at = list.findIndex((i) => i.id === issue.id);
	const ref = formatIssueRef(issue.project_key, issue.number);
	const above = list[at - 1];
	const below = list[at + 1];
	return (
		<span class={["inline-flex items-center gap-0.5", extraClass ?? ""].join(" ").trim()}>
			<Button
				variant="ghost"
				size="icon"
				aria-label={`Move ${ref} up`}
				title="Move up"
				disabled={!above}
				onClick={() => above && moveNextTo(list, reorder, issue.id, above.id)}
			>
				<ArrowUpIcon className="h-4 w-4" aria-hidden="true" />
			</Button>
			<Button
				variant="ghost"
				size="icon"
				aria-label={`Move ${ref} down`}
				title="Move down"
				disabled={!below}
				onClick={() => below && moveNextTo(list, reorder, issue.id, below.id)}
			>
				<ArrowDownIcon className="h-4 w-4" aria-hidden="true" />
			</Button>
		</span>
	);
}

export function DragHandle() {
	return (
		<span
			class="text-text-muted select-none text-base leading-none cursor-grab"
			aria-hidden="true"
			data-testid="drag-handle"
		>
			⠿
		</span>
	);
}

export function dropEdgeShadow(
	list: readonly Issue[],
	dragId: string | null,
	overId: string | null,
	issueId: string
): string | undefined {
	if (!dragId || overId !== issueId || dragId === issueId) return undefined;
	const from = list.findIndex((i) => i.id === dragId);
	const to = list.findIndex((i) => i.id === issueId);
	if (from < 0 || to < 0) return undefined;
	return to < from ? "inset 0 2px 0 0 var(--accent)" : "inset 0 -2px 0 0 var(--accent)";
}

export type DragItemProps = Pick<
	JSX.HTMLAttributes<HTMLElement>,
	"draggable" | "onDragStart" | "onDragOver" | "onDrop" | "onDragEnd"
>;

export function useReorderDrag(list: readonly Issue[], reorder: Reorder | null) {
	const [dragId, setDragId] = useState<string | null>(null);
	const [overId, setOverId] = useState<string | null>(null);
	const end = () => {
		setDragId(null);
		setOverId(null);
	};
	const itemProps = (issueId: string): DragItemProps =>
		reorder
			? {
					draggable: true,
					onDragStart: (e: DragEvent) => {
						e.dataTransfer?.setData("text/plain", issueId);
						setDragId(issueId);
					},
					onDragOver: (e: DragEvent) => {
						if (!dragId || !list.some((i) => i.id === dragId)) return;
						e.preventDefault();
						setOverId(issueId);
					},
					onDrop: (e: DragEvent) => {
						const from = e.dataTransfer?.getData("text/plain");
						if (from && moveNextTo(list, reorder, from, issueId)) e.preventDefault();
						end();
					},
					onDragEnd: end,
				}
			: {};
	return {
		dragId,
		overId,
		itemProps,
		shadow: (id: string) => dropEdgeShadow(list, dragId, overId, id),
	};
}
