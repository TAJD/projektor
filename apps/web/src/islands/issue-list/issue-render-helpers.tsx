import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { type MessageKey, t } from "../../i18n";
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
import { ArrowDownIcon, ArrowUpIcon } from "../ui/icons";
import MultiSelect from "../ui/MultiSelect";
import Select from "../ui/Select";
import { TableHeaderCell } from "../ui/Table";
import { type DragSourceProps, usePointerDrag } from "./usePointerDrag";

const PRIORITY_KEYS: Record<string, MessageKey> = {
	urgent: "shared.priorityOption.urgent",
	high: "shared.priorityOption.high",
	medium: "shared.priorityOption.medium",
	low: "shared.priorityOption.low",
};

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
			{t("issues.storyPoints.badge", { points: pts })}
		</Badge>
	);
}

export function priorityBadge(issue: Issue) {
	const key = PRIORITY_KEYS[issue.priority];
	return (
		<Badge
			class="font-semibold capitalize"
			style={{
				background: `var(--priority-${issue.priority}-bg, var(--priority-low-bg))`,
				color: `var(--priority-${issue.priority}-text, var(--text-muted))`,
			}}
		>
			{issue.priority === "none" ? "–" : key ? t(key) : issue.priority}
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
			ariaLabel={t("issues.aria.changePriority", { ref: String(ref) })}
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
			ariaLabel={t("issues.aria.changeStatus", {
				ref: formatIssueRef(issue.project_key, issue.number),
			})}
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
			ariaLabel={t("issues.aria.changeAssignees", {
				ref: formatIssueRef(issue.project_key, issue.number),
			})}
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
}

export const KEY_SHORTCUTS = "Alt+ArrowUp Alt+ArrowDown";

let liveRegion: HTMLElement | null = null;

/** Say something to screen readers through one shared polite live region. */
export function announce(text: string) {
	if (!liveRegion?.isConnected) {
		liveRegion = document.createElement("div");
		liveRegion.setAttribute("role", "status");
		liveRegion.setAttribute("aria-live", "polite");
		liveRegion.className = "sr-only";
		document.body.appendChild(liveRegion);
	}
	liveRegion.textContent = text;
}

/**
 * Alt+ArrowUp / Alt+ArrowDown moves an issue one place in `list` and announces where it
 * went: the keyboard and screen-reader way to reorder, now that there are no arrow
 * buttons (PROJ-1192).
 */
export function reorderByKey(
	e: KeyboardEvent,
	list: readonly Issue[],
	reorder: Reorder,
	issueId: string
) {
	if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
	e.preventDefault();
	const at = list.findIndex((i) => i.id === issueId);
	if (at < 0) return;
	const issue = list[at];
	const ref = formatIssueRef(issue.project_key, issue.number);
	const up = e.key === "ArrowUp";
	const neighbour = list[up ? at - 1 : at + 1];
	if (!neighbour) {
		announce(
			up ? t("issues.reorder.alreadyFirst", { ref }) : t("issues.reorder.alreadyLast", { ref })
		);
		return;
	}
	moveNextTo(list, reorder, issueId, neighbour.id);
	announce(
		t("issues.reorder.moved", {
			ref,
			position: up ? at : at + 2,
			total: list.length,
		})
	);
	// The re-render moves the row: keep focus on the control that moved it.
	const control = e.currentTarget as HTMLElement;
	requestAnimationFrame(() => {
		if (control.isConnected && document.activeElement !== control) control.focus();
	});
}

export type DragHandleProps = DragSourceProps &
	Pick<JSX.HTMLAttributes<HTMLElement>, "onKeyDown" | "aria-label" | "aria-keyshortcuts">;

/**
 * Starts a row's drag. `touch-none` lets a touch on it drag instead of scrolling (the rest
 * of the row still scrolls), and on a touch screen it is a full 44px target. It is also
 * a button: focused, Alt+ArrowUp / Alt+ArrowDown moves the row.
 */
export function DragHandle(props: DragHandleProps) {
	return (
		<button
			type="button"
			{...props}
			class={[
				"inline-flex items-center justify-center text-text-muted select-none text-base leading-none",
				"bg-transparent border-0 p-0 font-[inherit] rounded-sm",
				"cursor-grab touch-none pointer-coarse:min-w-11 pointer-coarse:min-h-11",
			].join(" ")}
			data-testid="drag-handle"
		>
			<span aria-hidden="true">⠿</span>
		</button>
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

export type DragItemProps = Partial<DragSourceProps> & { "data-drag-id"?: string };

/**
 * Drag-to-reorder for one list: rows carry `itemProps` (on touch, a long press anywhere on
 * the row lifts it), their handle `handleProps` (drags at once).
 */
export function useReorderDrag(list: readonly Issue[], reorder: Reorder | null) {
	const [overId, setOverId] = useState<string | null>(null);
	const listedId = (el: Element | null) => {
		const id = el?.closest("[data-drag-id]")?.getAttribute("data-drag-id");
		return id && list.some((i) => i.id === id) ? id : null;
	};
	const drag = usePointerDrag({
		onOver: (_dragId, el) => setOverId(listedId(el)),
		onDrop: (dragId, el) => {
			const to = listedId(el);
			if (reorder && to) moveNextTo(list, reorder, dragId, to);
		},
		onEnd: () => setOverId(null),
	});
	return {
		dragId: drag.dragId,
		overId,
		itemProps: (issueId: string): DragItemProps =>
			reorder ? { "data-drag-id": issueId, ...drag.pressProps(issueId) } : {},
		handleProps: (issue: Issue): DragHandleProps =>
			reorder
				? {
						...drag.sourceProps(issue.id),
						"aria-label": t("issues.aria.reorder", {
							ref: formatIssueRef(issue.project_key, issue.number),
						}),
						"aria-keyshortcuts": KEY_SHORTCUTS,
						onKeyDown: (e: KeyboardEvent) => reorderByKey(e, list, reorder, issue.id),
					}
				: {},
		shadow: (id: string) => dropEdgeShadow(list, drag.dragId, overId, id),
	};
}
