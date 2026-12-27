import type { Dispatch, StateUpdater } from "preact/hooks";
import { useState } from "preact/hooks";
import { type MessageKey, t } from "../../i18n";
import { formatDate } from "../../lib/date";
import { sprintBoardUrl } from "../../utils/issue-url";
import { useCanWriteProject } from "../../utils/project-write";
import type { BacklogSprint, Issue } from "../board-utils";
import { type CompletionSummary, CompletionSummaryPanel } from "../sprint/CompletionSummaryPanel";
import { SprintActions } from "../sprint/SprintActions";
import type { SprintRecord } from "../sprint/types";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import { XMarkIcon } from "../ui/icons";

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
	filterSprintId: string;
	projectKey: string;
	sprintDetail: SprintDetail | null;
	setSprintDetail: Dispatch<StateUpdater<SprintDetail | null>>;
	setSprints: Dispatch<StateUpdater<BacklogSprint[]>>;
	setFilterSprintId: Dispatch<StateUpdater<string>>;
	workspaceSlug?: string;
	issues: Issue[];
}

export default function SprintBannerSection({
	filterSprintId,
	projectKey,
	sprintDetail,
	setSprintDetail,
	setSprints,
	setFilterSprintId,
	workspaceSlug,
	issues,
}: SprintBannerSectionProps) {
	const [summary, setSummary] = useState<CompletionSummary | null>(null);
	const canWrite = useCanWriteProject(sprintDetail?.projectId, workspaceSlug);

	if (!filterSprintId || !sprintDetail) return null;

	function applyChange(patch: Partial<SprintDetail>) {
		const updated = { ...(sprintDetail as SprintDetail), ...patch };
		setSprintDetail(updated);
		setSprints((prev) =>
			prev.map((s) =>
				s.id === updated.id ? { ...s, name: updated.name, status: updated.status } : s
			)
		);
	}

	return (
		<>
			{summary?.sprint.id === sprintDetail.id && (
				<CompletionSummaryPanel summary={summary} onClose={() => setSummary(null)} />
			)}
			<div class="mb-4 px-[0.875rem] py-[0.625rem] bg-surface border border-border rounded-md">
				<div class="flex items-center gap-2 flex-wrap">
					<span class="min-w-0 font-semibold text-text-base [overflow-wrap:anywhere]">
						{sprintDetail.name}
					</span>
					<Badge
						class="font-semibold badge-pill capitalize border"
						style={sprintStatusStyle(sprintDetail.status)}
					>
						{t(SPRINT_STATUS_KEYS[sprintDetail.status])}
					</Badge>
					{sprintDetail.startDate && (
						<span class="text-sm text-text-muted">
							{formatDate(sprintDetail.startDate)}
							{" – "}
							{sprintDetail.endDate ? formatDate(sprintDetail.endDate) : t("issues.sprint.ongoing")}
						</span>
					)}
					{canWrite && (
						<SprintActions
							key={sprintDetail.id}
							sprint={sprintDetail}
							workspaceSlug={workspaceSlug}
							onChanged={applyChange}
							onCompleted={setSummary}
							onDeleted={() =>
								window.location.assign(
									`/sprints?projectId=${encodeURIComponent(sprintDetail.projectId)}`
								)
							}
						/>
					)}
					<CopyButton
						text={`${window.location.origin}${sprintBoardUrl(projectKey, sprintDetail)}`}
						label={t("issues.sprint.copyLinkLabel", { sprint: sprintDetail.name })}
						idleText={t("common.copyLink")}
					/>
					<Button variant="outline" class="ml-auto" onClick={() => setFilterSprintId("")}>
						<XMarkIcon className="h-4 w-4" aria-hidden="true" /> {t("issues.sprint.clear")}
					</Button>
				</div>
				{sprintDetail.goal && (
					<p class="mt-1 text-sm text-text-muted m-0 [overflow-wrap:anywhere]">
						{sprintDetail.goal}
					</p>
				)}
				<SprintProgress issues={issues} />
			</div>
		</>
	);
}
