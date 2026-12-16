import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import {
	ensureProjectResolved,
	resolvedProjectId,
	projectError as storeProjectError,
} from "../lib/project-context";
import { apiFetch } from "../utils/api-client";
import { fetchProjects, readUrlProjectId } from "../utils/resolve-project-id";
import { useIsWorkspaceAdmin } from "../utils/workspace-role";
import FeedbackList from "./FeedbackList";
import { FEEDBACK_GUIDE_URL } from "./FeedbackSetupSnippet";
import type { FeedbackSource, FeedbackVersionSummary } from "./FeedbackSourceSettings";
import NewSourceModal from "./NewSourceModal";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { PlusIcon } from "./ui/icons";

interface SourceSummary {
	sourceId: string;
	sourceName: string | null;
	totalCount: number;
	newCount?: number;
	versions: FeedbackVersionSummary[];
}

interface WorkspaceSource extends FeedbackSource {
	projectId: string;
	projectName: string;
	totalCount: number;
	lastSeenAt: number;
}

interface Props {
	workspaceSlug?: string;
	projectId?: string;
}

function formatDate(ts: number): string {
	return new Date(ts * 1000).toLocaleDateString();
}

function statusLabel(s: FeedbackSource): string {
	if (s.revokedAt !== null) return "Revoked";
	return s.isActive ? "Active" : "Paused";
}

function statusClass(s: FeedbackSource): string {
	if (s.revokedAt !== null) return "opacity-60";
	return s.isActive ? "" : "opacity-75";
}

const CARD_CLASS =
	"flex flex-col gap-2 p-4 bg-surface border border-border rounded-lg no-underline shadow-xs " +
	"transition-all duration-150 hover:border-accent hover:-translate-y-px";
const H2 = "m-0 text-base font-bold text-text-base";
const GRID = "grid gap-4 grid-cols-[repeat(auto-fill,minmax(240px,1fr))]";

function SourceCard({
	source,
	summary,
	projectId,
}: {
	source: FeedbackSource;
	summary?: SourceSummary;
	projectId?: string;
}) {
	const total = summary?.totalCount ?? 0;
	const fresh = summary?.newCount ?? 0;
	const lastSeenAt = summary?.versions.reduce((max, v) => Math.max(max, v.lastSeenAt), 0) ?? 0;
	return (
		<a
			href={`/feedback/${source.id}${projectId ? `?projectId=${projectId}` : ""}`}
			class={`${CARD_CLASS} ${statusClass(source)}`}
		>
			<div class="flex items-center justify-between gap-2">
				<span class="font-bold text-text-base">{source.name}</span>
				<span class="text-[0.7rem] font-medium px-1.5 py-0.5 rounded bg-bg border border-border text-text-muted">
					{statusLabel(source)}
				</span>
			</div>
			<span class="text-xs text-text-muted">
				{total === 0 ? (
					"No feedback yet"
				) : (
					<>
						{fresh > 0 && <strong class="text-accent">{fresh} new</strong>}
						{fresh > 0 && " · "}
						{total} total
					</>
				)}
			</span>
			<span class="text-xs text-text-muted">
				{lastSeenAt > 0 ? `Last activity ${formatDate(lastSeenAt)}` : "No activity yet"}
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
			<PlusIcon className="h-4 w-4" aria-hidden="true" /> New source
		</button>
	);
}

function groupSourcesByProject(
	sources: readonly WorkspaceSource[]
): Array<{ projectId: string; projectName: string; sources: WorkspaceSource[] }> {
	const groups: Array<{ projectId: string; projectName: string; sources: WorkspaceSource[] }> = [];
	const byProject = new Map<string, WorkspaceSource[]>();
	for (const s of sources) {
		const list = byProject.get(s.projectId);
		if (list) {
			list.push(s);
		} else {
			const next: WorkspaceSource[] = [s];
			byProject.set(s.projectId, next);
			groups.push({ projectId: s.projectId, projectName: s.projectName, sources: next });
		}
	}
	return groups;
}

function NoSources({
	isAdmin,
	onCreate,
}: Readonly<{ isAdmin: boolean | null; onCreate: () => void }>) {
	return (
		<EmptyState
			class="bg-surface rounded-lg border border-border"
			title="Collect feedback from your users"
			description={
				isAdmin !== false
					? "A feedback source is a collection point, such as an in-app widget or a survey, with its own submit token. Create one, then paste the snippet into your site or app."
					: "No feedback sources yet. Ask a workspace owner or admin to create one."
			}
			action={
				<div class="flex flex-wrap gap-2 justify-center items-center">
					{isAdmin && (
						<Button variant="primary" size="sm" onClick={onCreate}>
							New source
						</Button>
					)}
					<a
						href={FEEDBACK_GUIDE_URL}
						target="_blank"
						rel="noopener noreferrer"
						class="text-sm underline text-text-muted"
					>
						How it works
					</a>
				</div>
			}
		/>
	);
}

function workspaceSummaries(list: readonly WorkspaceSource[]): SourceSummary[] {
	return list.map((s) => ({
		sourceId: s.id,
		sourceName: s.name,
		totalCount: s.totalCount,
		versions: [
			{
				appVersion: null,
				totalCount: s.totalCount,
				withCommentCount: 0,
				thumbsUpPct: null,
				avgFiveStar: null,
				lastSeenAt: s.lastSeenAt,
			},
		],
	}));
}

function useSources(projectId: string, isGlobal: boolean, workspaceSlug?: string) {
	const [sources, setSources] = useState<FeedbackSource[]>([]);
	const [workspaceSources, setWorkspaceSources] = useState<WorkspaceSource[]>([]);
	const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);
	const [summaries, setSummaries] = useState<SourceSummary[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const requestRef = useRef(0);

	const fetchAll = useCallback(
		async (opts?: Readonly<{ background?: boolean }>) => {
			if (!isGlobal && !projectId) return;
			const ticket = ++requestRef.current;
			const current = () => ticket === requestRef.current;
			if (!opts?.background) setLoading(true);
			setError(null);
			try {
				if (isGlobal) {
					const [rows, allProjects] = await Promise.all([
						apiFetch<WorkspaceSource[]>("/api/feedback-sources", { workspaceSlug }),
						fetchProjects<{ id: string; name: string }>(workspaceSlug),
					]);
					if (!current()) return;
					const list = Array.isArray(rows) ? rows : [];
					setWorkspaceSources(list);
					setProjects(allProjects);
					setSummaries(workspaceSummaries(list));
					return;
				}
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
		[isGlobal, projectId, workspaceSlug]
	);

	return {
		sources,
		workspaceSources,
		projects,
		summaries,
		loading,
		setLoading,
		error,
		fetchAll,
	};
}

export default function FeedbackInbox({ workspaceSlug, projectId: projectIdProp }: Props) {
	const isGlobal = projectIdProp === undefined && readUrlProjectId() === null;

	useEffect(() => {
		if (!projectIdProp && !isGlobal) ensureProjectResolved(workspaceSlug);
	}, [projectIdProp, isGlobal, workspaceSlug]);

	const storeProjectId = resolvedProjectId();
	const resolvedReady = projectIdProp !== undefined || isGlobal || storeProjectId !== undefined;
	const projectId = projectIdProp ?? (isGlobal ? "" : (storeProjectId ?? ""));
	const resolveError = projectIdProp || isGlobal ? null : storeProjectError.value;
	const isAdmin = useIsWorkspaceAdmin(workspaceSlug);
	const {
		sources,
		workspaceSources,
		projects,
		summaries,
		loading,
		setLoading,
		error: fetchError,
		fetchAll,
	} = useSources(projectId, isGlobal, workspaceSlug);
	const error = resolveError ?? fetchError;
	const [showCreate, setShowCreate] = useState(false);
	const refreshCounts = useCallback(() => fetchAll({ background: true }), [fetchAll]);

	useEffect(() => {
		if (!resolvedReady) return;
		if (!isGlobal && !projectId) {
			setLoading(false);
			return;
		}
		fetchAll();
	}, [resolvedReady, isGlobal, projectId, fetchAll, setLoading]);

	if (loading) return <p aria-live="polite">Loading feedback…</p>;
	if (error) {
		return (
			<p role="alert" class="text-danger-text">
				Failed to load feedback: {error}
			</p>
		);
	}

	const summaryBySource = new Map(summaries.map((s) => [s.sourceId, s]));

	if (isGlobal) {
		const groups = groupSourcesByProject(workspaceSources);
		return (
			<section>
				<h1 class="text-xl font-bold text-text-base mb-4">Feedback sources</h1>
				{groups.length === 0 ? (
					<NoSources isAdmin={isAdmin} onCreate={() => setShowCreate(true)} />
				) : (
					groups.map(({ projectId: groupProjectId, projectName, sources: groupSources }) => (
						<section key={groupProjectId} class="mb-6 last:mb-0">
							<h2 class="m-0 mb-3 text-sm font-semibold text-text-base">
								{projectName}{" "}
								<span class="font-normal text-text-muted">
									{groupSources.length} source{groupSources.length !== 1 ? "s" : ""}
								</span>
							</h2>
							<div class={GRID}>
								{groupSources.map((s) => (
									<SourceCard
										key={s.id}
										source={s}
										summary={summaryBySource.get(s.id)}
										projectId={groupProjectId}
									/>
								))}
							</div>
						</section>
					))
				)}
				{isAdmin && groups.length > 0 && (
					<div class={`${GRID} mt-4`}>
						<NewSourceCard onClick={() => setShowCreate(true)} />
					</div>
				)}
				{showCreate && (
					<NewSourceModal
						projectId={projects[0]?.id ?? ""}
						projects={projects}
						workspaceSlug={workspaceSlug}
						onClose={() => setShowCreate(false)}
						onCreated={refreshCounts}
					/>
				)}
			</section>
		);
	}

	const hasSources = sources.length > 0;
	return (
		<section class="flex flex-col gap-8">
			<div>
				<h1 class="text-xl font-bold text-text-base mb-4">Feedback</h1>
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
					<h2 class={`${H2} mb-3`}>Sources</h2>
					{isAdmin === false && (
						<p class="m-0 mb-3 text-[0.8rem] text-text-muted">
							Workspace owners and admins create and configure sources.
						</p>
					)}
					<div class={GRID}>
						{sources.map((s) => (
							<SourceCard key={s.id} source={s} summary={summaryBySource.get(s.id)} />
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
