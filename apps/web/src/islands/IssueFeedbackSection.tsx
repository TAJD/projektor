import { formatDate, Rating, StatusPill } from "./feedback-format";
import { SectionDivider } from "./IssueDetailParts";
import type { IssueFeedbackData } from "./issue-detail-helpers";

interface Props {
	feedback: IssueFeedbackData | undefined;
	projectId?: string | null;
}

export function IssueFeedbackSection({ feedback, projectId }: Readonly<Props>) {
	if (!feedback) return null;
	const { total, items } = feedback;
	return (
		<section class="mb-8">
			<SectionDivider title={`Feedback (${total})`} />
			<ul class="list-none m-0 p-0">
				{items.map((f) => {
					const meta = [
						f.submitterLabel,
						f.appVersion ? `v${f.appVersion.replace(/^v/i, "")}` : null,
						f.sourceName,
						formatDate(f.createdAt),
					].filter(Boolean);
					return (
						<li key={f.id} class="py-2 border-b border-border last:border-b-0">
							<div class="flex items-start justify-between gap-3">
								<Rating rating={f.rating} scale={f.ratingScale} />
								<StatusPill status={f.status} />
							</div>
							{f.body && (
								<p class="m-0 mt-1 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
									{f.body}
									{f.bodyTruncated ? "…" : ""}
								</p>
							)}
							<div class="mt-1 text-[0.75rem] text-text-muted [overflow-wrap:anywhere]">
								{meta.join(" · ")}
							</div>
						</li>
					);
				})}
			</ul>
			{total > items.length && (
				<p class="m-0 mt-2 text-xs text-text-muted">
					Showing the newest {items.length} of {total}
				</p>
			)}
			{projectId && (
				<a
					class="inline-block mt-2 text-sm text-accent"
					href={`/feedback?projectId=${encodeURIComponent(projectId)}`}
				>
					Open the feedback inbox
				</a>
			)}
		</section>
	);
}
