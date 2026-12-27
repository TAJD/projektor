import { formatNumber, t } from "../../i18n";
import { formatUnixDate } from "../../utils/date-input";
import { issueUrl } from "../../utils/issue-url";
import { getStoryPoints, type SprintIssue } from "./sprint-issues";
import type { SprintRecord } from "./types";

export interface CompletionSummary {
	sprint: SprintRecord;
	issues: SprintIssue[];
}

export function CompletionSummaryPanel({
	summary,
	onClose,
}: {
	summary: CompletionSummary;
	onClose: () => void;
}) {
	const { sprint, issues } = summary;
	const doneIssues = issues.filter((i) => i.status_category === "done");
	const totalSP = issues.reduce((sum, i) => sum + getStoryPoints(i), 0);
	const doneSP = doneIssues.reduce((sum, i) => sum + getStoryPoints(i), 0);

	return (
		<div class="mb-6 px-5 py-4 bg-success-bg border border-success-border rounded-lg">
			<div class="flex justify-between items-start gap-3 mb-3">
				<h3 class="subsection-title m-0 min-w-0 [overflow-wrap:anywhere]">
					{t("planning.sprints.completeHeading", { name: sprint.name })}
				</h3>
				<button
					type="button"
					class="text-sm text-text-muted hover:text-text-base max-sm:min-h-11 max-sm:min-w-11"
					onClick={onClose}
				>
					{t("common.close")}
				</button>
			</div>
			{(sprint.startDate || sprint.endDate) && (
				<p class="text-sm text-text-muted m-0 mb-3">
					{formatUnixDate(sprint.startDate)} – {formatUnixDate(sprint.endDate)}
				</p>
			)}
			<div class="flex gap-6 mb-4 text-sm flex-wrap">
				<div>
					<span class="text-text-muted">{t("planning.sprints.issuesLabel")}</span>{" "}
					<strong class="text-text-base">
						{formatNumber(doneIssues.length)}/{formatNumber(issues.length)}
					</strong>
				</div>
				{totalSP > 0 && (
					<div>
						<span class="text-text-muted">{t("planning.sprints.storyPointsLabel")}</span>{" "}
						<strong class="text-text-base">
							{formatNumber(doneSP)}/{formatNumber(totalSP)}
						</strong>
					</div>
				)}
			</div>
			{doneIssues.length > 0 && (
				<div>
					<p class="m-0 mb-2 text-ui font-semibold text-text-muted uppercase tracking-[0.04em]">
						{t("planning.sprints.completedIssues")}
					</p>
					<ul class="m-0 p-0 list-none flex flex-col gap-1">
						{doneIssues.map((issue) => (
							<li key={issue.id}>
								<a
									href={issueUrl(issue.project_key, issue.number, issue.title, issue.id)}
									class="text-sm text-accent no-underline hover:underline [overflow-wrap:anywhere]"
								>
									{issue.title}
								</a>
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}
