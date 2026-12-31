import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { formatNumber, messageRef, renderUiError, t, type UiError } from "../i18n";
import {
	ensureProjectResolved,
	resolvedProjectError,
	resolvedProjectId,
	useProjectPickerRedirect,
} from "../lib/project-context";
import { apiFetch } from "../utils/api-client";
import { formatUnixDate } from "../utils/date-input";
import { sprintBoardUrl } from "../utils/issue-url";
import { useCanWriteProject } from "../utils/project-write";
import { useIsWorkspaceAdmin } from "../utils/workspace-role";
import type { ProjectLookup as Project } from "./board-utils";
import type { Member } from "./issue-detail-helpers";
import { type CompletionSummary, CompletionSummaryPanel } from "./sprint/CompletionSummaryPanel";
import { SprintActions } from "./sprint/SprintActions";
import { SprintFieldFilters } from "./sprint/SprintFieldFilters";
import { SprintFieldValues } from "./sprint/SprintFieldValues";
import { SprintFormDialog } from "./sprint/SprintFormDialog";
import { fetchSprintIssues, getStoryPoints, type SprintIssue } from "./sprint/sprint-issues";
import type { SprintRecord } from "./sprint/types";
import { useSprintListFields } from "./sprint/useSprintListFields";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { CopyButton } from "./ui/CopyButton";
import { EmptyState } from "./ui/EmptyState";
import { FormError } from "./ui/FormError";
import { ArrowRightIcon, PlusIcon } from "./ui/icons";
import { Loading } from "./ui/Loading";
import { PageHeader } from "./ui/PageHeader";

export interface Sprint extends SprintRecord {
	createdAt: number;
}

interface SprintVelocity {
	sprint: Sprint;
	pointsCompleted: number;
	pointsTotal: number;
}

interface Props {
	workspaceSlug?: string;
}

function statusBadge(status: Sprint["status"]) {
	const styles: Record<Sprint["status"], { bg: string; color: string }> = {
		planned: { bg: "var(--surface)", color: "var(--text-muted)" },
		active: { bg: "var(--sprint-active-bg)", color: "var(--status-in-progress)" },
		completed: { bg: "var(--sprint-completed-bg)", color: "var(--status-done)" },
	};
	const s = styles[status] ?? styles.planned;
	return (
		<Badge
			class="border border-current font-semibold capitalize"
			style={{ background: s.bg, color: s.color }}
		>
			{status === "planned"
				? t("planning.sprints.status.planned")
				: status === "active"
					? t("planning.sprints.status.active")
					: t("planning.sprints.status.completed")}
		</Badge>
	);
}

const formatDate = formatUnixDate;

function computeVelocity(sprint: Sprint, issues: readonly SprintIssue[]): SprintVelocity {
	return {
		sprint,
		pointsCompleted: issues
			.filter((i) => i.status_category === "done")
			.reduce((sum, i) => sum + getStoryPoints(i), 0),
		pointsTotal: issues.reduce((sum, i) => sum + getStoryPoints(i), 0),
	};
}

function completedSprintsOf(sprints: readonly Sprint[]): Sprint[] {
	return sprints.filter((s) => s.status === "completed");
}

function sprintCountLabel(n: number): string {
	return t("planning.sprints.count", { count: n });
}

function shouldShowVelocity(completedCount: number, velocityLoading: boolean): boolean {
	return completedCount > 0 || velocityLoading;
}

const BAR_AREA_PX = 100;

function VelocityChart({ data, loading }: { data: SprintVelocity[]; loading: boolean }) {
	const maxPts = Math.max(...data.map((d) => d.pointsTotal), 1);

	return (
		<div class="mt-8 p-5 bg-surface border border-border rounded-lg">
			<h2 class="section-title m-0 mb-4">{t("planning.velocity.title")}</h2>
			{loading ? (
				<Loading text={t("planning.velocity.loading")} class="text-sm text-text-muted m-0" />
			) : data.length === 0 ? (
				<EmptyState compact title={t("planning.velocity.empty")} />
			) : (
				<div>
					<div class="flex items-end gap-2 h-[148px]">
						{data.map(({ sprint, pointsCompleted, pointsTotal }) => {
							const totalH = Math.round((pointsTotal / maxPts) * BAR_AREA_PX);
							const doneH = totalH > 0 ? Math.round((pointsCompleted / pointsTotal) * totalH) : 0;
							return (
								<div
									key={sprint.id}
									class="flex-1 flex flex-col items-center justify-end min-w-0 h-[148px]"
								>
									<div class="text-xs font-semibold text-text-base mb-1">
										{formatNumber(pointsCompleted)}
										{pointsTotal > 0 && pointsCompleted !== pointsTotal && (
											<span class="font-normal text-text-muted">/{formatNumber(pointsTotal)}</span>
										)}
									</div>
									<div
										class="relative w-full rounded-t bg-velocity-bar-bg"
										style={{ height: `${Math.max(totalH, 2)}px` }}
									>
										{doneH > 0 && (
											<div
												class="absolute bottom-0 left-0 right-0 rounded-t bg-status-done opacity-80"
												style={{ height: `${doneH}px` }}
											/>
										)}
									</div>
									<div class="mt-1 text-xs text-text-muted truncate w-full text-center leading-tight px-1">
										{sprint.name}
									</div>
								</div>
							);
						})}
					</div>
					<div class="mt-3 flex gap-4 text-xs text-text-muted">
						<span class="inline-flex items-center gap-1">
							<span class="inline-block w-3 h-2 rounded-xs bg-status-done opacity-80" />
							{t("planning.velocity.completedSp")}
						</span>
						<span class="inline-flex items-center gap-1">
							<span class="inline-block w-3 h-2 rounded-xs bg-velocity-bar-bg" />
							{t("planning.velocity.totalSp")}
						</span>
					</div>
				</div>
			)}
		</div>
	);
}

function useSprintData(workspaceSlug: string | undefined) {
	const [project, setProject] = useState<Project | null>(null);
	const [sprints, setSprints] = useState<Sprint[]>([]);
	const [loading, setLoading] = useState(true);
	const [fetchError, setFetchError] = useState<UiError | null>(null);

	useEffect(() => {
		ensureProjectResolved(workspaceSlug);
	}, [workspaceSlug]);

	const projectId = resolvedProjectId();
	const redirecting = useProjectPickerRedirect(projectId);
	const error = resolvedProjectError() ?? fetchError;

	const requestRef = useRef(0);

	const fetchSprints = useCallback(
		// quiet keeps the page on screen, so focus can return to the button that opened a dialog.
		async (pid: string, quiet = false) => {
			const ticket = ++requestRef.current;
			if (!quiet) setLoading(true);
			setFetchError(null);
			try {
				const [proj, sprintData] = await Promise.all([
					apiFetch<Project>(`/api/projects/${pid}`, { workspaceSlug }),
					apiFetch<{ items: Sprint[] }>(`/api/sprints?projectId=${encodeURIComponent(pid)}`, {
						workspaceSlug,
					}),
				]);
				if (ticket !== requestRef.current) return;
				setProject(proj);
				setSprints(Array.isArray(sprintData?.items) ? sprintData.items : []);
			} catch {
				if (ticket === requestRef.current) {
					setFetchError(messageRef("planning.sprints.loadError"));
				}
			} finally {
				if (ticket === requestRef.current) setLoading(false);
			}
		},
		[workspaceSlug]
	);

	useEffect(() => {
		if (projectId === undefined) return;
		if (!projectId) {
			setLoading(false);
			return;
		}
		fetchSprints(projectId);
	}, [projectId, fetchSprints]);

	const refetch = useCallback(async () => {
		if (projectId) await fetchSprints(projectId, true);
	}, [projectId, fetchSprints]);

	return {
		redirecting,
		projectId: projectId ?? null,
		project,
		sprints,
		loading,
		error,
		fetchSprints,
		refetch,
	};
}

function useSprintVelocity(sprints: readonly Sprint[], workspaceSlug: string | undefined) {
	const [velocityData, setVelocityData] = useState<SprintVelocity[]>([]);
	const [velocityLoading, setVelocityLoading] = useState(false);

	// Fetch issues for completed sprints to build velocity chart
	useEffect(() => {
		const completed = sprints.filter((s) => s.status === "completed").slice(-6);
		if (completed.length === 0) {
			setVelocityData([]);
			return;
		}

		let cancelled = false;
		setVelocityLoading(true);

		Promise.all(
			completed.map((sprint) =>
				fetchSprintIssues(sprint.id, workspaceSlug).then((issues) =>
					computeVelocity(sprint, issues)
				)
			)
		)
			.then((results) => {
				if (!cancelled) setVelocityData(results);
			})
			.finally(() => {
				if (!cancelled) setVelocityLoading(false);
			});

		return () => {
			cancelled = true;
		};
	}, [sprints, workspaceSlug]);

	return { velocityData, velocityLoading };
}

interface SprintManagerContentProps {
	project: Project;
	sprints: Sprint[];
	canWrite: boolean;
	workspaceSlug?: string;
	refetch: () => Promise<void>;
	velocity: ReturnType<typeof useSprintVelocity>;
	byField: ReturnType<typeof useSprintListFields<Sprint>>;
}

function SprintManagerContent({
	project,
	sprints,
	canWrite,
	workspaceSlug,
	refetch,
	velocity,
	byField,
}: SprintManagerContentProps) {
	const [creating, setCreating] = useState(false);
	const [summary, setSummary] = useState<CompletionSummary | null>(null);
	const isAdmin = useIsWorkspaceAdmin(workspaceSlug);
	const completedSprints = completedSprintsOf(sprints);
	const showVelocity = shouldShowVelocity(completedSprints.length, velocity.velocityLoading);

	return (
		<div>
			<PageHeader
				title={t("pages.tabs.sprints")}
				breadcrumb={[
					{ label: t("pages.home.heading"), href: "/" },
					{ label: project.name, href: "/projects/view" },
					{ label: t("pages.tabs.sprints") },
				]}
				keyBadge={
					<Badge class="font-mono bg-surface border border-border text-text-muted">
						{project.key}
					</Badge>
				}
			/>

			{summary && <CompletionSummaryPanel summary={summary} onClose={() => setSummary(null)} />}

			<ActiveSprintNotice sprints={sprints} projectKey={project.key} />

			<div class="flex flex-wrap items-end gap-2 mb-4 empty:hidden">
				<SprintFieldFilters
					fields={byField.fields}
					choices={byField.choices}
					onChange={byField.choose}
				/>
			</div>

			{/* Header row */}
			<div class="flex flex-wrap justify-between items-center gap-x-4 gap-y-2 mb-4">
				<p class="m-0 text-sm text-text-muted">{sprintCountLabel(byField.matching.length)}</p>
				{isAdmin && (
					<a
						href={`/settings/sprint-fields?project=${encodeURIComponent(project.key)}`}
						class="ml-auto text-sm underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center"
					>
						{t("planning.sprintFields.manage")}
					</a>
				)}
				{canWrite && (
					<Button variant="primary" onClick={() => setCreating(true)}>
						<PlusIcon className="h-4 w-4" aria-hidden="true" /> {t("planning.sprints.new")}
					</Button>
				)}
			</div>

			{creating && (
				<SprintFormDialog
					projectId={project.id}
					workspaceSlug={workspaceSlug}
					onClose={() => setCreating(false)}
					onSaved={refetch}
				/>
			)}

			<SprintList
				sprints={byField.matching}
				filtered={byField.matching.length < sprints.length}
				members={byField.members}
				projectKey={project.key}
				canWrite={canWrite}
				workspaceSlug={workspaceSlug}
				onChanged={refetch}
				onCompleted={setSummary}
			/>

			{/* Velocity chart */}
			{showVelocity && (
				<VelocityChart data={velocity.velocityData} loading={velocity.velocityLoading} />
			)}
		</div>
	);
}

export default function SprintManager({ workspaceSlug }: Props) {
	const { redirecting, projectId, project, sprints, loading, error, refetch } =
		useSprintData(workspaceSlug);
	const velocity = useSprintVelocity(sprints, workspaceSlug);
	const canWrite = useCanWriteProject(projectId, workspaceSlug);
	const byField = useSprintListFields(projectId, sprints, workspaceSlug);

	if (redirecting) return null;
	if (error) return <FormError>{renderUiError(error)}</FormError>;
	// The field dropdowns sit above "New sprint": drawn late, they move it from under a press.
	if (loading || !project || !byField.loaded) {
		return <Loading text={t("planning.sprints.loading")} />;
	}

	return (
		<SprintManagerContent
			project={project}
			sprints={sprints}
			canWrite={canWrite}
			workspaceSlug={workspaceSlug}
			refetch={refetch}
			velocity={velocity}
			byField={byField}
		/>
	);
}

const ACTIVE_SPRINT_NOTICE_CLASS =
	"mb-4 px-[0.875rem] py-[0.625rem] bg-sprint-notice-bg " +
	"border border-sprint-notice-border rounded-md text-sm text-status-in-progress";

function ActiveSprintNotice({ sprints, projectKey }: { sprints: Sprint[]; projectKey: string }) {
	const active = sprints.filter((s) => s.status === "active");
	if (active.length === 0) return null;
	const link = (s: Sprint) => (
		<a
			href={sprintBoardUrl(projectKey, s)}
			class="font-semibold text-inherit underline [overflow-wrap:anywhere] max-sm:inline-flex max-sm:min-h-11 max-sm:items-center"
		>
			{s.name}
		</a>
	);
	return (
		<div role="status" class={ACTIVE_SPRINT_NOTICE_CLASS}>
			{active.length === 1 ? (
				<>
					{t("planning.sprints.activeNoticeBefore")}
					{link(active[0])}
					{t("planning.sprints.activeNoticeAfter")}
				</>
			) : (
				<>
					{t("planning.sprints.activeNoticeMany", { count: active.length })}
					<ul>
						{active.map((s) => (
							<li key={s.id}>{link(s)}</li>
						))}
					</ul>
				</>
			)}
		</div>
	);
}

/** "Nov 3 → Nov 17, 2026"-style range; a sprint with no dates shows nothing rather
 * than a row of "Start: — End: —" placeholders. */
function SprintDates({
	startDate,
	endDate,
}: Readonly<{ startDate: number | null; endDate: number | null }>) {
	if (!startDate && !endDate) return null;
	return (
		<p class="text-ui text-text-muted mb-2" data-testid="sprint-dates">
			{startDate ? formatDate(startDate) : t("planning.sprints.noStartDate")}
			<span aria-hidden="true"> → </span>
			<span class="sr-only"> {t("planning.sprints.dateRangeTo")} </span>
			{endDate ? formatDate(endDate) : t("planning.sprints.noEndDate")}
		</p>
	);
}

interface SprintListProps {
	sprints: Sprint[];
	/** Some sprints are hidden by the field dropdowns. */
	filtered: boolean;
	members: readonly Member[] | null;
	projectKey: string;
	canWrite: boolean;
	workspaceSlug?: string;
	onChanged: () => Promise<void>;
	onCompleted: (summary: CompletionSummary) => void;
}

function SprintRow({
	sprint,
	projectKey,
	canWrite,
	workspaceSlug,
	onChanged,
	onCompleted,
	members,
}: Omit<SprintListProps, "sprints" | "filtered"> & { sprint: Sprint }) {
	return (
		<div
			class="px-5 py-4 bg-surface border border-border rounded-lg mb-3 last:mb-0"
			data-testid="sprint-row"
		>
			<div class="flex items-center gap-3 flex-wrap mb-[0.375rem]">
				<a
					href={sprintBoardUrl(projectKey, sprint)}
					class="min-w-0 font-semibold text-base text-text-base no-underline hover:underline [overflow-wrap:anywhere] max-sm:inline-flex max-sm:min-h-11 max-sm:items-center"
				>
					{sprint.name}
				</a>
				{statusBadge(sprint.status)}
			</div>
			{sprint.goal && (
				<p class="text-sm text-text-muted italic mb-2 [overflow-wrap:anywhere]">{sprint.goal}</p>
			)}
			<SprintDates startDate={sprint.startDate} endDate={sprint.endDate} />
			<div class="mb-2 empty:hidden">
				<SprintFieldValues values={sprint.customFields} members={members} />
			</div>
			<div class="flex gap-2 items-center flex-wrap">
				<Button as="a" href={sprintBoardUrl(projectKey, sprint)} variant="outline">
					{t("planning.sprints.viewIssues")}{" "}
					<ArrowRightIcon className="h-4 w-4" aria-hidden="true" />
				</Button>
				<CopyButton
					text={`${window.location.origin}${sprintBoardUrl(projectKey, sprint)}`}
					label={t("planning.sprints.copyLinkLabel", { sprint: sprint.name })}
					idleText={t("common.copyLink")}
				/>
				{canWrite && (
					<SprintActions
						sprint={sprint}
						workspaceSlug={workspaceSlug}
						onChanged={onChanged}
						onCompleted={onCompleted}
						onDeleted={onChanged}
					/>
				)}
			</div>
		</div>
	);
}

function SprintList({ sprints, filtered, ...row }: SprintListProps) {
	if (sprints.length === 0 && filtered) {
		return <EmptyState title={t("planning.sprintSwitcher.noMatches")} />;
	}
	if (sprints.length === 0) {
		return (
			<EmptyState
				title={t("planning.sprints.empty")}
				description={t("planning.sprints.emptyDescription")}
			/>
		);
	}
	return (
		<div>
			{sprints.map((sprint) => (
				<SprintRow key={sprint.id} sprint={sprint} {...row} />
			))}
		</div>
	);
}
