import { PlusIcon } from "@heroicons/react/24/outline";
import { useCallback, useEffect, useState } from "preact/hooks";
import {
	currentProject,
	ensureProjectResolved,
	projectReady,
	projectError as storeProjectError,
} from "../lib/project-context";
import { apiFetch } from "../utils/api-client";
import { fetchProjects, readUrlProjectId } from "../utils/resolve-project-id";
import type { FeedbackSource, FeedbackVersionSummary } from "./FeedbackSourceSettings";
import NewSourceModal from "./NewSourceModal";

interface SourceSummary {
	sourceId: string;
	sourceName: string | null;
	totalCount: number;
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
	return s.isActive ? "Active" : "Inactive";
}

function statusClass(s: FeedbackSource): string {
	if (s.revokedAt !== null) return "opacity-60";
	return s.isActive ? "" : "opacity-75";
}

const CARD_CLASS =
	"flex flex-col gap-2 p-4 bg-surface border border-border rounded-lg no-underline shadow-xs " +
	"transition-all duration-150 hover:border-accent hover:-translate-y-px";

function SourceCard({ source, summary }: { source: FeedbackSource; summary?: SourceSummary }) {
	const total = summary?.totalCount ?? 0;
	const lastSeenAt = summary?.versions.reduce((max, v) => Math.max(max, v.lastSeenAt), 0) ?? 0;
	return (
		<a href={`/feedback/${source.id}`} class={`${CARD_CLASS} ${statusClass(source)}`}>
			<div class="flex items-center justify-between gap-2">
				<span class="font-bold text-text-base">{source.name}</span>
				<span class="text-[0.7rem] font-medium px-1.5 py-0.5 rounded bg-bg border border-border text-text-muted">
					{statusLabel(source)}
				</span>
			</div>
			<span class="text-xs text-text-muted">
				{total === 0 ? "No feedback yet" : `${total} total`}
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

/** Global mode groups sources under their project (workspace-list order:
 * project name, then newest first). */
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

export default function FeedbackSourceGrid({ workspaceSlug, projectId: projectIdProp }: Props) {
	// Global mode: no projectId prop AND no project hint in the URL (the All
	// Projects context). The grid lists every project's sources and never
	// resolves a fallback project — ensureProjectResolved (and its
	// localStorage/first-project fallback) is skipped entirely here. Scoped
	// mode (prop, or URL hint via the store) is unchanged.
	const isGlobal = projectIdProp === undefined && readUrlProjectId() === null;

	useEffect(() => {
		if (!projectIdProp && !isGlobal) ensureProjectResolved(workspaceSlug);
	}, [projectIdProp, isGlobal, workspaceSlug]);

	const resolvedReady = projectIdProp !== undefined || isGlobal || projectReady.value;
	const projectId = projectIdProp ?? (isGlobal ? "" : (currentProject.value?.id ?? ""));
	const resolveError = projectIdProp || isGlobal ? null : storeProjectError.value;

	const [sources, setSources] = useState<FeedbackSource[]>([]);
	const [workspaceSources, setWorkspaceSources] = useState<WorkspaceSource[]>([]);
	const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);
	const [summaries, setSummaries] = useState<SourceSummary[]>([]);
	const [loading, setLoading] = useState(true);
	const [forbidden, setForbidden] = useState(false);
	const [fetchError, setFetchError] = useState<string | null>(null);
	const error = resolveError ?? fetchError;
	const [showCreate, setShowCreate] = useState(false);

	const fetchAll = useCallback(
		async (opts?: Readonly<{ background?: boolean }>) => {
			if (isGlobal) {
				if (!opts?.background) setLoading(true);
				setFetchError(null);
				setForbidden(false);
				try {
					const [rows, allProjects] = await Promise.all([
						apiFetch<WorkspaceSource[]>("/api/feedback-sources", { workspaceSlug }),
						fetchProjects<{ id: string; name: string }>(workspaceSlug),
					]);
					const list = Array.isArray(rows) ? rows : [];
					setWorkspaceSources(list);
					setProjects(allProjects);
					// The workspace list already carries each source's totals and
					// last-seen, so no per-project summary call is needed.
					setSummaries(
						list.map((s) => ({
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
						}))
					);
				} catch (e) {
					if (String(e).includes(": 403")) setForbidden(true);
					else setFetchError(String(e));
				} finally {
					if (!opts?.background) setLoading(false);
				}
				return;
			}
			if (!projectId) return;
			if (!opts?.background) setLoading(true);
			setFetchError(null);
			setForbidden(false);
			try {
				const [sourcesData, summaryData] = await Promise.all([
					apiFetch<FeedbackSource[]>(`/api/projects/${projectId}/feedback-sources`, {
						workspaceSlug,
					}),
					apiFetch<SourceSummary[]>(`/api/projects/${projectId}/feedback/summary`, {
						workspaceSlug,
					}),
				]);
				setSources(Array.isArray(sourcesData) ? sourcesData : []);
				setSummaries(Array.isArray(summaryData) ? summaryData : []);
			} catch (e) {
				if (String(e).includes(": 403")) setForbidden(true);
				else setFetchError(String(e));
			} finally {
				if (!opts?.background) setLoading(false);
			}
		},
		[isGlobal, projectId, workspaceSlug]
	);

	useEffect(() => {
		if (!resolvedReady) return;
		if (!isGlobal && !projectId) {
			setLoading(false);
			return;
		}
		fetchAll();
	}, [resolvedReady, isGlobal, projectId, fetchAll]);

	if (loading) return <p aria-live="polite">Loading feedback sources…</p>;
	if (forbidden) {
		return (
			<div class="p-4 bg-surface border border-border rounded-md text-text-muted">
				<strong>Access denied.</strong> Only workspace owners and admins can manage feedback
				sources.
			</div>
		);
	}
	if (error) {
		return (
			<p role="alert" class="text-danger-text">
				Failed to load feedback sources: {error}
			</p>
		);
	}

	const summaryBySource = new Map(summaries.map((s) => [s.sourceId, s]));

	if (isGlobal) {
		const groups = groupSourcesByProject(workspaceSources);
		// The new source belongs to one project: the modal carries a picker
		// (default: first project) instead of scoping the whole page.
		const defaultProjectId = projects[0]?.id ?? "";
		return (
			<section>
				<h1 class="text-xl font-bold text-text-base mb-4">Feedback sources</h1>
				{groups.length === 0 ? (
					<p class="text-sm text-text-muted">No feedback sources yet.</p>
				) : (
					groups.map(({ projectId: groupProjectId, projectName, sources: groupSources }) => (
						<section key={groupProjectId} class="mb-6 last:mb-0">
							<h2 class="m-0 mb-3 text-sm font-semibold text-text-base">
								{projectName}{" "}
								<span class="font-normal text-text-muted">
									{groupSources.length} source{groupSources.length !== 1 ? "s" : ""}
								</span>
							</h2>
							<div class="grid gap-4 grid-cols-[repeat(auto-fill,minmax(240px,1fr))]">
								{groupSources.map((s) => (
									<SourceCard key={s.id} source={s} summary={summaryBySource.get(s.id)} />
								))}
							</div>
						</section>
					))
				)}
				<div class="grid gap-4 grid-cols-[repeat(auto-fill,minmax(240px,1fr))] mt-4">
					<NewSourceCard onClick={() => setShowCreate(true)} />
				</div>
				{showCreate && (
					<NewSourceModal
						projectId={defaultProjectId}
						projects={projects}
						workspaceSlug={workspaceSlug}
						onClose={() => setShowCreate(false)}
						onCreated={() => fetchAll({ background: true })}
					/>
				)}
			</section>
		);
	}

	return (
		<section>
			<h1 class="text-xl font-bold text-text-base mb-4">Feedback sources</h1>
			<div class="grid gap-4 grid-cols-[repeat(auto-fill,minmax(240px,1fr))]">
				{sources.map((s) => (
					<SourceCard key={s.id} source={s} summary={summaryBySource.get(s.id)} />
				))}
				<NewSourceCard onClick={() => setShowCreate(true)} />
			</div>
			{showCreate && (
				<NewSourceModal
					projectId={projectId}
					workspaceSlug={workspaceSlug}
					onClose={() => setShowCreate(false)}
					onCreated={() => fetchAll({ background: true })}
				/>
			)}
		</section>
	);
}
