import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { renderUiError, t } from "../i18n";
import { formatDate } from "../lib/date";
import {
	ensureProjectResolved,
	resolvedProjectError,
	resolvedProjectId,
	useProjectPickerRedirect,
} from "../lib/project-context";
import { apiFetch } from "../utils/api-client";
import { useIsWorkspaceAdmin } from "../utils/workspace-role";
import FeedbackList from "./FeedbackList";
import { FEEDBACK_GUIDE_URL } from "./FeedbackSetupSnippet";
import type { FeedbackSource, FeedbackVersionSummary } from "./FeedbackSourceSettings";
import NewSourceModal from "./NewSourceModal";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { FormError } from "./ui/FormError";
import { PlusIcon } from "./ui/icons";
import { Loading } from "./ui/Loading";
import { PageHeader } from "./ui/PageHeader";

interface SourceSummary {
	sourceId: string;
	sourceName: string | null;
	totalCount: number;
	newCount?: number;
	versions: FeedbackVersionSummary[];
}

interface Props {
	workspaceSlug?: string;
	projectId?: string;
}

function statusLabel(s: FeedbackSource): string {
	if (s.revokedAt !== null) return t("feedback.sourceStatus.revoked");
	return s.isActive ? t("feedback.sourceStatus.active") : t("feedback.sourceStatus.paused");
}

function statusClass(s: FeedbackSource): string {
	if (s.revokedAt !== null) return "opacity-60";
	return s.isActive ? "" : "opacity-75";
}

const CARD_CLASS =
	"flex flex-col gap-2 p-4 bg-surface border border-border rounded-lg no-underline shadow-elevation-sm " +
	"transition-all duration-150 hover:border-accent hover:-translate-y-px";
const H2 = "section-title m-0";
const GRID = "grid gap-4 grid-cols-[repeat(auto-fill,minmax(240px,1fr))]";

function SourceCard({
	source,
	summary,
	projectId,
}: {
	source: FeedbackSource;
	summary?: SourceSummary;
	projectId: string;
}) {
	const total = summary?.totalCount ?? 0;
	const fresh = summary?.newCount ?? 0;
	const lastSeenAt = summary?.versions.reduce((max, v) => Math.max(max, v.lastSeenAt), 0) ?? 0;
	return (
		<a
			href={`/feedback/${source.id}?projectId=${encodeURIComponent(projectId)}`}
			class={`${CARD_CLASS} ${statusClass(source)}`}
		>
			<div class="flex items-center justify-between gap-2">
				<span class="font-bold text-text-base">{source.name}</span>
				<Badge class="font-medium bg-bg border border-border text-text-muted">
					{statusLabel(source)}
				</Badge>
			</div>
			<span class="text-xs text-text-muted">
				{total === 0 ? (
					t("feedback.empty.noFeedback")
				) : (
					<>
						{fresh > 0 && (
							<strong class="text-accent">{t("feedback.card.newCount", { count: fresh })}</strong>
						)}
						{fresh > 0 && " · "}
						{t("feedback.card.totalCount", { count: total })}
					</>
				)}
			</span>
			<span class="text-xs text-text-muted">
				{lastSeenAt > 0
					? t("feedback.card.lastActivity", { date: formatDate(lastSeenAt) })
					: t("feedback.card.noActivity")}
			</span>
		</a>
	);
}

function NewSourceCard({ onClick }: { onClick: () => void }) {
	return (
		<button
			type="button"
			onClick={onClick}
			class={`${CARD_CLASS} items-center justify-center text-text-muted font-medium min-h-[104px] cursor-pointer`}
		>
			<PlusIcon className="h-4 w-4" aria-hidden="true" /> {t("feedback.source.new")}
		</button>
	);
}

function NoSources({
	isAdmin,
	onCreate,
}: Readonly<{ isAdmin: boolean | null; onCreate: () => void }>) {
	return (
		<EmptyState
			class="bg-surface rounded-lg border border-border"
			title={t("feedback.inbox.empty.title")}
			description={
				isAdmin !== false
					? t("feedback.inbox.empty.adminDescription")
					: t("feedback.inbox.empty.memberDescription")
			}
			action={
				<div class="flex flex-wrap gap-2 justify-center items-center">
					{isAdmin && (
						<Button variant="primary" onClick={onCreate}>
							{t("feedback.source.new")}
						</Button>
					)}
					<a
						href={FEEDBACK_GUIDE_URL}
						target="_blank"
						rel="noopener noreferrer"
						class="text-sm underline text-text-muted inline-flex items-center min-h-6"
					>
						{t("feedback.inbox.howItWorks")}
					</a>
				</div>
			}
		/>
	);
}

function useSources(projectId: string, workspaceSlug?: string) {
	const [sources, setSources] = useState<FeedbackSource[]>([]);
	const [summaries, setSummaries] = useState<SourceSummary[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const requestRef = useRef(0);

	const fetchAll = useCallback(
		async (opts?: Readonly<{ background?: boolean }>) => {
			if (!projectId) return;
			const ticket = ++requestRef.current;
			const current = () => ticket === requestRef.current;
			if (!opts?.background) setLoading(true);
			setError(null);
			try {
				const [sourcesData, summaryData] = await Promise.all([
					apiFetch<FeedbackSource[]>(`/api/projects/${projectId}/feedback-sources`, {
						workspaceSlug,
					}),
					apiFetch<SourceSummary[]>(`/api/projects/${projectId}/feedback/summary`, {
						workspaceSlug,
					}),
				]);
				if (!current()) return;
				setSources(Array.isArray(sourcesData) ? sourcesData : []);
				setSummaries(Array.isArray(summaryData) ? summaryData : []);
			} catch (e) {
				if (current()) setError(String(e));
			} finally {
				if (current()) setLoading(false);
			}
		},
		[projectId, workspaceSlug]
	);

	return {
		sources,
		summaries,
		loading,
		setLoading,
		error,
		fetchAll,
	};
}

export default function FeedbackInbox({ workspaceSlug, projectId: projectIdProp }: Props) {
	useEffect(() => {
		if (!projectIdProp) ensureProjectResolved(workspaceSlug);
	}, [projectIdProp, workspaceSlug]);

	const storeProjectId = resolvedProjectId();
	const redirecting = useProjectPickerRedirect(
		projectIdProp === undefined ? storeProjectId : projectIdProp
	);
	const resolvedReady = projectIdProp !== undefined || storeProjectId !== undefined;
	const projectId = projectIdProp ?? storeProjectId ?? "";
	const resolveError = projectIdProp ? null : resolvedProjectError();
	const isAdmin = useIsWorkspaceAdmin(workspaceSlug);
	const {
		sources,
		summaries,
		loading,
		setLoading,
		error: fetchError,
		fetchAll,
	} = useSources(projectId, workspaceSlug);
	const error = resolveError ?? fetchError;
	const [showCreate, setShowCreate] = useState(false);
	const refreshCounts = useCallback(() => fetchAll({ background: true }), [fetchAll]);

	useEffect(() => {
		if (!resolvedReady) return;
		if (!projectId) {
			setLoading(false);
			return;
		}
		fetchAll();
	}, [resolvedReady, projectId, fetchAll, setLoading]);

	if (redirecting) return null;
	if (loading) return <Loading text={t("feedback.loading")} />;
	if (error) {
		return (
			<FormError>{t("feedback.inbox.loadError", { error: renderUiError(error) ?? "" })}</FormError>
		);
	}

	const summaryBySource = new Map(summaries.map((s) => [s.sourceId, s]));

	const hasSources = sources.length > 0;
	return (
		<section class="flex flex-col gap-8">
			<div>
				<PageHeader title={t("feedback.title")} />
				{hasSources ? (
					<FeedbackList
						workspaceSlug={workspaceSlug}
						projectId={projectId}
						sources={sources.map((s) => ({ id: s.id, name: s.name }))}
						defaultStatus="new"
						onChanged={refreshCounts}
					/>
				) : (
					<NoSources isAdmin={isAdmin} onCreate={() => setShowCreate(true)} />
				)}
			</div>
			{hasSources && (
				<div>
					<h2 class={`${H2} mb-3`}>{t("feedback.inbox.sourcesHeading")}</h2>
					{isAdmin === false && (
						<p class="m-0 mb-3 text-ui text-text-muted">{t("feedback.inbox.memberHint")}</p>
					)}
					<div class={GRID}>
						{sources.map((s) => (
							<SourceCard
								key={s.id}
								source={s}
								summary={summaryBySource.get(s.id)}
								projectId={projectId}
							/>
						))}
						{isAdmin && <NewSourceCard onClick={() => setShowCreate(true)} />}
					</div>
				</div>
			)}
			{showCreate && (
				<NewSourceModal
					projectId={projectId}
					workspaceSlug={workspaceSlug}
					onClose={() => setShowCreate(false)}
					onCreated={refreshCounts}
				/>
			)}
		</section>
	);
}
