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
	type SortKey,
	type TaskStatus,
} from "../board-utils";
import type { Member } from "../issue-detail-helpers";
import { ArrowDownIcon, ArrowUpIcon } from "../ui/icons";
import MultiSelect from "../ui/MultiSelect";
import Select from "../ui/Select";

export function getStoryPoints(issue: Issue): string | null {
	const field = (issue.customFields ?? []).find((f) => f.key === "story_points");
	return field?.value ?? null;
}

export function spBadge(pts: string) {
	return (
		<span
			class={[
				"text-[0.68rem] text-text-muted bg-surface border border-border rounded-[3px] px-[0.3rem]",
				"font-semibold whitespace-nowrap leading-[1.6]",
			].join(" ")}
		>
			{pts} SP
		</span>
	);
}

export function priorityBadge(issue: Issue) {
	return (
		<span
			class="inline-flex items-center px-1.5 py-0.5 rounded text-[0.7rem] font-semibold capitalize whitespace-nowrap"
			style={{
				background: `var(--priority-${issue.priority}-bg, var(--priority-low-bg))`,
				color: `var(--priority-${issue.priority}-text, var(--text-muted))`,
			}}
		>
			{issue.priority === "none" ? "–" : issue.priority}
		</span>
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
		<th
			class={[
				"text-left px-3 py-2 border-b-2 border-border font-semibold whitespace-nowrap text-text-base",
				extraClass ?? "",
			]
				.join(" ")
				.trim()}
		>
			<button
				type="button"
				onClick={() => onSort(sortKey)}
				class={[
					"inline-flex items-center gap-0.5 cursor-pointer bg-transparent border-none p-0 font-semibold",
					"text-text-base text-[0.9rem] hover:text-accent",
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
		</th>
	);
}
