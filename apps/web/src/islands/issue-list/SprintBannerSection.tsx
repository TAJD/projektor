import type { Dispatch, StateUpdater } from "preact/hooks";
import { useEffect, useRef, useState } from "preact/hooks";
import { type MessageKey, t } from "../../i18n";
import { formatDate } from "../../lib/date";
import { sprintBoardUrl } from "../../utils/issue-url";
import { useCanWriteProject } from "../../utils/project-write";
import type { BacklogSprint, Issue } from "../board-utils";
import { type CompletionSummary, CompletionSummaryPanel } from "../sprint/CompletionSummaryPanel";
import { matchesChoices } from "../sprint/fields";
import { SprintActions } from "../sprint/SprintActions";
import { SprintFieldFilters } from "../sprint/SprintFieldFilters";
import { SprintFieldValues } from "../sprint/SprintFieldValues";
import type { SprintPatch } from "../sprint/SprintFormDialog";
import { SprintSelect } from "../sprint/SprintSelect";
import type { SprintRecord } from "../sprint/types";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import { XMarkIcon } from "../ui/icons";
import type { SprintSwitcher } from "./useSprintSwitcher";

export type SprintDetail = SprintRecord;

const SPRINT_STATUS_KEYS: Record<SprintDetail["status"], MessageKey> = {
	planned: "issues.sprint.status.planned",
	active: "issues.sprint.status.active",
	completed: "issues.sprint.status.completed",
};

function sprintStatusStyle(status: SprintDetail["status"]): {
	background: string;
	color: string;
	borderColor: string;
} {
	if (status === "active") {
		return {
			background: "var(--sprint-active-bg)",
			color: "var(--status-in-progress)",
			borderColor: "var(--sprint-active-border)",
		};
	}
	if (status === "completed") {
		return {
			background: "var(--sprint-completed-bg)",
			color: "var(--status-done)",
			borderColor: "var(--sprint-completed-border)",
		};
	}
	return { background: "var(--surface)", color: "var(--text-muted)", borderColor: "var(--border)" };
}

function SprintProgress({ issues }: { issues: Issue[] }) {
	const doneCount = issues.filter((i) => i.status_category === "done").length;
	const totalCount = issues.length;
	if (totalCount === 0) return null;
	const pct = Math.round((doneCount / totalCount) * 100);
	return (
		<div class="mt-2">
			<div class="flex justify-between text-xs text-text-muted mb-1">
				<span>{t("issues.sprint.progress", { done: doneCount, total: totalCount })}</span>
				<span>{t("issues.sprint.progressPercent", { percent: pct / 100 })}</span>
			</div>
			<div class="h-1.5 bg-bg rounded-full overflow-hidden border border-border">
				<div
					class="h-full rounded-full transition-[width] duration-300 bg-accent"
					style={{ width: `${pct}%` }}
				/>
			</div>
		</div>
	);
}

interface SprintBannerSectionProps {
	switcher: SprintSwitcher;
	projectKey: string;
	setSprintDetail: Dispatch<StateUpdater<SprintDetail | null>>;
	setSprints: Dispatch<StateUpdater<BacklogSprint[]>>;
	reloadSprint: (sprintId: string) => Promise<void>;
	workspaceSlug?: string;
	issues: Issue[];
}

/** The sprint dropdown with one dropdown per select-type sprint field beside it. */
function SwitcherControls({ switcher }: Readonly<{ switcher: SprintSwitcher }>) {
	const { current, offered, choices, focusSwitcher } = switcher;
	const root = useRef<HTMLDivElement>(null);

	// The toolbar dropdown that opened this sprint is gone: take over its focus.
	useEffect(() => {
		if (!focusSwitcher.current) return;
		focusSwitcher.current = false;
		root.current?.querySelector<HTMLElement>(".select-button")?.focus();
	}, []);

	// The open sprint is always listed, even when it isn't one of the project's matches.
	const listed =
		current && !offered.some((s) => s.id === current.id) && matchesChoices(current, choices)
			? [current, ...offered]
			: offered;

	return (
		<div ref={root} class="flex flex-wrap items-end gap-2 min-w-0 max-sm:w-full">
			<div class="min-w-0 max-w-full max-sm:w-full sm:max-w-[24rem] font-semibold">
				<SprintSelect
					sprints={listed}
					value={current?.id ?? ""}
					onChange={switcher.pick}
					members={switcher.members}
					ariaLabel={t("planning.sprintSwitcher.label")}
					placeholder={t("planning.sprintSwitcher.choose")}
				/>
			</div>
			<SprintFieldFilters
				fields={switcher.fields}
				choices={choices}
				onChange={switcher.setChoices}
			/>
		</div>
	);
}

function ClearButton({ onClick }: Readonly<{ onClick: () => void }>) {
	return (
		<Button variant="outline" class="ml-auto" onClick={onClick}>
			<XMarkIcon className="h-4 w-4" aria-hidden="true" /> {t("issues.sprint.clear")}
		</Button>
	);
}

function NoMatch({ switcher }: Readonly<{ switcher: SprintSwitcher }>) {
	const { fields, choices, offered, sprints } = switcher;
	const chosen = fields
		.filter((f) => choices[f.key])
		.map((f) => t("planning.sprintFields.value", { label: f.label, value: choices[f.key] }))
		.join(", ");
	if (!chosen || sprints.some((s) => s.status === "active" && matchesChoices(s, choices))) {
		return null;
	}
	return (
		<p role="status" class="m-0 text-sm text-text-base [overflow-wrap:anywhere]">
			{t("planning.sprintFields.noActiveMatch", { choices: chosen })}{" "}
			{offered.length > 0
				? t("planning.sprintFields.otherMatches")
				: t("planning.sprintSwitcher.noMatches")}
		</p>
	);
}

export default function SprintBannerSection({
	switcher,
	projectKey,
	setSprintDetail,
	setSprints,
	reloadSprint,
	workspaceSlug,
	issues,
}: SprintBannerSectionProps) {
	const [summary, setSummary] = useState<CompletionSummary | null>(null);
	const sprint = switcher.current;
	const canWrite = useCanWriteProject(sprint?.projectId, workspaceSlug);

	if (!switcher.unmatched && !sprint) return null;

	function applyChange({
		customFields,
		...patch
	}: SprintPatch & { status?: SprintDetail["status"] }) {
		const updated = { ...(sprint as SprintDetail), ...patch } as SprintDetail;
		setSprintDetail(updated);
		setSprints((prev) =>
			prev.map((s) =>
				s.id === updated.id ? { ...s, name: updated.name, status: updated.status } : s
			)
		);
		if (customFields) reloadSprint(updated.id);
	}

	return (
		<>
			{sprint && summary?.sprint.id === sprint.id && (
				<CompletionSummaryPanel summary={summary} onClose={() => setSummary(null)} />
			)}
			<div
				class="mb-4 px-[0.875rem] py-[0.625rem] bg-surface border border-border rounded-md"
				data-testid="sprint-banner"
			>
				<SwitcherControls switcher={switcher} />
				{!sprint && (
					<div class="mt-2 flex items-center gap-2 flex-wrap">
						<div class="min-w-0 grow">
							<NoMatch switcher={switcher} />
						</div>
						<ClearButton onClick={switcher.clear} />
					</div>
				)}
				{sprint && (
					<>
						<div class="mt-2 flex items-center gap-2 flex-wrap">
							<Badge
								class="font-semibold badge-pill capitalize border"
								style={sprintStatusStyle(sprint.status)}
							>
								{t(SPRINT_STATUS_KEYS[sprint.status])}
							</Badge>
							{sprint.startDate && (
								<span class="text-sm text-text-muted">
									{formatDate(sprint.startDate)}
									{" – "}
									{sprint.endDate ? formatDate(sprint.endDate) : t("issues.sprint.ongoing")}
								</span>
							)}
							{canWrite && (
								<SprintActions
									key={sprint.id}
									sprint={sprint}
									workspaceSlug={workspaceSlug}
									onChanged={applyChange}
									onCompleted={setSummary}
									onDeleted={() =>
										window.location.assign(
											`/sprints?projectId=${encodeURIComponent(sprint.projectId)}`
										)
									}
								/>
							)}
							<CopyButton
								text={`${window.location.origin}${sprintBoardUrl(projectKey, sprint)}`}
								label={t("issues.sprint.copyLinkLabel", { sprint: sprint.name })}
								idleText={t("common.copyLink")}
							/>
							<ClearButton onClick={switcher.clear} />
						</div>
						<div class="mt-1">
							<SprintFieldValues values={sprint.customFields} members={switcher.members} />
						</div>
						{sprint.goal && (
							<p class="mt-1 text-sm text-text-muted m-0 [overflow-wrap:anywhere]">{sprint.goal}</p>
						)}
						<SprintProgress issues={issues} />
					</>
				)}
			</div>
		</>
	);
}
