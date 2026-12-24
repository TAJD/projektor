import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { formatNumber, t } from "../i18n";
import { apiFetch } from "../utils/api-client";
import type { FeedbackVersionSummary } from "./FeedbackSourceSettings";
import { EmptyState } from "./ui/EmptyState";
import { FormError } from "./ui/FormError";
import { Loading } from "./ui/Loading";

interface SourceSummary {
	sourceId: string;
	sourceName: string | null;
	totalCount: number;
	versions: FeedbackVersionSummary[];
}

interface Props {
	workspaceSlug?: string;
	projectId: string;
	sourceId: string;
}

function versionMetric(v: FeedbackVersionSummary): string {
	const parts: string[] = [];
	if (v.thumbsUpPct !== null) {
		parts.push(t("feedback.summary.thumbsUp", { pct: v.thumbsUpPct / 100 }));
	}
	if (v.avgFiveStar !== null) {
		parts.push(
			t("feedback.summary.avgStars", {
				value: formatNumber(v.avgFiveStar, {
					minimumFractionDigits: 1,
					maximumFractionDigits: 1,
				}),
			})
		);
	}
	if (parts.length === 0) parts.push(t("feedback.summary.noRatings"));
	return parts.join(" · ");
}

export default function FeedbackSummary({ workspaceSlug, projectId, sourceId }: Props) {
	const [summary, setSummary] = useState<SourceSummary | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const requestRef = useRef(0);

	const fetchSummary = useCallback(async () => {
		if (!projectId) return;
		const ticket = ++requestRef.current;
		setLoading(true);
		setError(null);
		try {
			const data = await apiFetch<SourceSummary[]>(`/api/projects/${projectId}/feedback/summary`, {
				workspaceSlug,
			});
			if (ticket !== requestRef.current) return;
			const list = Array.isArray(data) ? data : [];
			setSummary(list.find((s) => s.sourceId === sourceId) ?? null);
		} catch (e) {
			if (ticket === requestRef.current) setError(String(e));
		} finally {
			if (ticket === requestRef.current) setLoading(false);
		}
	}, [projectId, sourceId, workspaceSlug]);

	useEffect(() => {
		fetchSummary();
	}, [fetchSummary]);

	if (error) {
		return <FormError>{error}</FormError>;
	}
	if (loading) return <Loading text={t("feedback.summary.loading")} />;
	if (!summary || summary.versions.length === 0) {
		return <EmptyState compact title={t("feedback.summary.empty")} />;
	}

	return (
		<section class="flex flex-col gap-4">
			<div class="bg-surface rounded-lg border border-border p-4">
				<div class="flex items-baseline gap-2 mb-2">
					<span class="text-ui text-text-muted">
						{t("feedback.card.totalCount", { count: summary.totalCount })}
					</span>
				</div>
				<ul class="flex flex-col gap-1">
					{summary.versions.map((v) => (
						<li
							key={v.appVersion ?? "unknown"}
							class="flex flex-wrap gap-x-3 text-sm text-text-muted"
						>
							<span class="font-medium text-text-base">
								{v.appVersion ?? t("feedback.summary.unknownVersion")}
							</span>
							<span>{versionMetric(v)}</span>
							{v.withCommentCount > 0 && (
								<span>{t("feedback.summary.withComments", { count: v.withCommentCount })}</span>
							)}
						</li>
					))}
				</ul>
			</div>
		</section>
	);
}
