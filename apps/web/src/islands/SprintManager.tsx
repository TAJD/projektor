import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { formatNumber, messageRef, renderUiError, t, type UiError } from "../i18n";
import {
	ensureProjectResolved,
	resolvedProjectError,
	resolvedProjectId,
	useProjectPickerRedirect,
} from "../lib/project-context";
import { apiFetch } from "../utils/api-client";
import { dateInputToUnix, formatUnixDate } from "../utils/date-input";
import { issueUrl, sprintBoardUrl } from "../utils/issue-url";
import { fetchAllIssues } from "../utils/paginate";
import type { CustomFieldValue, ProjectLookup as Project } from "./board-utils";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { CopyButton } from "./ui/CopyButton";
import { EmptyState } from "./ui/EmptyState";
import { Field } from "./ui/Field";
import { FormError } from "./ui/FormError";
import { Input } from "./ui/Input";
import { ArrowRightIcon, PlusIcon } from "./ui/icons";
import { Loading } from "./ui/Loading";
import { PageHeader } from "./ui/PageHeader";

export interface Sprint {
	id: string;
	number: number;
	name: string;
	goal: string | null;
	status: "planned" | "active" | "completed";
	// Unix seconds (API contract) — PROJ-875.
	startDate: number | null;
	endDate: number | null;
	projectId: string;
	createdAt: number;
}

interface Issue {
	id: string;
	title: string;
	number: number;
	status_category: string | null;
	project_key: string | null;
	customFields: CustomFieldValue[];
}

interface CompletionSummary {
	sprint: Sprint;
	issues: Issue[];
}

interface SprintVelocity {
	sprint: Sprint;
	pointsCompleted: number;
	pointsTotal: number;
}

interface Props {
	workspaceSlug?: string;
}

function getStoryPoints(issue: Issue): number {
	const cf = issue.customFields?.find((f) => f.key === "story_points");
	if (!cf) return 0;
	const n = parseFloat(cf.value);
	return Number.isNaN(n) ? 0 : n;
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

async function fetchSprintIssues(
	sprintId: string,
	workspaceSlug: string | undefined
): Promise<Issue[]> {
	return fetchAllIssues<Issue>({ sprintId }, workspaceSlug).catch(() => []);
}

function computeVelocity(sprint: Sprint, issues: readonly Issue[]): SprintVelocity {
	return {
		sprint,
		pointsCompleted: issues
			.filter((i) => i.status_category === "done")
			.reduce((sum, i) => sum + getStoryPoints(i), 0),
		pointsTotal: issues.reduce((sum, i) => sum + getStoryPoints(i), 0),
	};
}

function activeCountOf(sprints: readonly Sprint[]): number {
	return sprints.filter((s) => s.status === "active").length;
}

function completedSprintsOf(sprints: readonly Sprint[]): Sprint[] {
	return sprints.filter((s) => s.status === "completed");
}

function sprintCountLabel(n: number): string {
	return t("planning.sprints.count", { count: n });
}

function shouldShowActiveNotice(activeCount: number, showCreate: boolean): boolean {
	return activeCount >= 1 && !showCreate;
}

function shouldShowVelocity(completedCount: number, velocityLoading: boolean): boolean {
	return completedCount > 0 || velocityLoading;
}

export function buildCreateSprintBody(
	projectId: string,
	name: string,
	goal: string,
	start: string,
	end: string
): Record<string, unknown> {
	const body: Record<string, unknown> = { name: name.trim(), projectId };
	if (goal.trim()) body.goal = goal.trim();
	// PROJ-875: the API takes unix seconds, not the date input's "YYYY-MM-DD" string.
	const startDate = dateInputToUnix(start);
	const endDate = dateInputToUnix(end);
	if (startDate !== null) body.startDate = startDate;
	if (endDate !== null) body.endDate = endDate;
	return body;
}

function CompletionSummaryPanel({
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
			<div class="flex justify-between items-start mb-3">
				<h3 class="subsection-title m-0">
					{t("planning.sprints.completeHeading", { name: sprint.name })}
				</h3>
				<button
					type="button"
					class="text-sm text-text-muted hover:text-text-base"
					onClick={onClose}
				>
					{t("common.close")}
				</button>
			</div>
			{(sprint.startDate || sprint.endDate) && (
				<p class="text-sm text-text-muted m-0 mb-3">
					{formatDate(sprint.startDate)} – {formatDate(sprint.endDate)}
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
									class="text-sm text-accent no-underline hover:underline"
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
		async (pid: string) => {
			const ticket = ++requestRef.current;
			setLoading(true);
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
		if (projectId) await fetchSprints(projectId);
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

function useSprintCreateForm(
	projectId: string | null,
	workspaceSlug: string | undefined,
	refetch: () => Promise<void>
) {
	const [showCreate, setShowCreate] = useState(false);
	const [createName, setCreateName] = useState("");
	const [createGoal, setCreateGoal] = useState("");
	const [createStart, setCreateStart] = useState("");
	const [createEnd, setCreateEnd] = useState("");
	const [creating, setCreating] = useState(false);
	const [createError, setCreateError] = useState<string | null>(null);

	function open() {
		setShowCreate(true);
		setCreateName("");
		setCreateGoal("");
		setCreateStart("");
		setCreateEnd("");
		setCreateError(null);
	}

	function close() {
		setShowCreate(false);
	}

	async function submit(e: Event) {
		e.preventDefault();
		if (!projectId || !createName.trim()) return;

		setCreating(true);
		setCreateError(null);
		try {
			await apiFetch("/api/sprints", {
				method: "POST",
				workspaceSlug,
				body: buildCreateSprintBody(projectId, createName, createGoal, createStart, createEnd),
			});
			setShowCreate(false);
			await refetch();
		} catch (e) {
			setCreateError(String(e));
		} finally {
			setCreating(false);
		}
	}

	return {
		showCreate,
		createName,
		createGoal,
		createStart,
		createEnd,
		creating,
		createError,
		setCreateName,
		setCreateGoal,
		setCreateStart,
		setCreateEnd,
		open,
		close,
		submit,
	};
}

function useSprintComplete(
	sprints: readonly Sprint[],
	workspaceSlug: string | undefined,
	refetch: () => Promise<void>
) {
	const [completeId, setCompleteId] = useState<string | null>(null);
	const [completing, setCompleting] = useState(false);
	const [completeError, setCompleteError] = useState<string | null>(null);
	const [completionSummary, setCompletionSummary] = useState<CompletionSummary | null>(null);

	function start(id: string) {
		setCompleteId(id);
		setCompleteError(null);
	}

	function cancel() {
		setCompleteId(null);
	}

	async function confirm(id: string) {
		setCompleting(true);
		setCompleteError(null);
		try {
			const sprintBeingCompleted = sprints.find((s) => s.id === id);
			const issues = await fetchSprintIssues(id, workspaceSlug);

			await apiFetch(`/api/sprints/${id}`, {
				method: "PATCH",
				workspaceSlug,
				body: { status: "completed" },
			});

			setCompleteId(null);
			if (sprintBeingCompleted) {
				setCompletionSummary({ sprint: sprintBeingCompleted, issues });
			}
			await refetch();
		} catch (e) {
			setCompleteError(String(e));
		} finally {
			setCompleting(false);
		}
	}

	return {
		completeId,
		completing,
		completeError,
		completionSummary,
		setCompletionSummary,
		start,
		cancel,
		confirm,
	};
}

interface SprintManagerContentProps {
	project: Project;
	sprints: Sprint[];
	createForm: ReturnType<typeof useSprintCreateForm>;
	complete: ReturnType<typeof useSprintComplete>;
	velocity: ReturnType<typeof useSprintVelocity>;
}

function SprintManagerContent({
	project,
	sprints,
	createForm,
	complete,
	velocity,
}: SprintManagerContentProps) {
	const activeCount = activeCountOf(sprints);
	const completedSprints = completedSprintsOf(sprints);
	const showActiveNotice = shouldShowActiveNotice(activeCount, createForm.showCreate);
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

			{/* Completion summary */}
			{complete.completionSummary && (
				<CompletionSummaryPanel
					summary={complete.completionSummary}
					onClose={() => complete.setCompletionSummary(null)}
				/>
			)}

			{/* Active sprint warning */}
			{showActiveNotice && <ActiveSprintNotice sprints={sprints} />}

			{/* Header row */}
			<div class="flex justify-between items-center mb-4">
				<p class="m-0 text-sm text-text-muted">{sprintCountLabel(sprints.length)}</p>
				{!createForm.showCreate && (
					<Button variant="primary" onClick={createForm.open}>
						<PlusIcon className="h-4 w-4" aria-hidden="true" /> {t("planning.sprints.new")}
					</Button>
				)}
			</div>

			{/* Create form */}
			{createForm.showCreate && (
				<CreateSprintForm
					activeCount={activeCount}
					createName={createForm.createName}
					createGoal={createForm.createGoal}
					createStart={createForm.createStart}
					createEnd={createForm.createEnd}
					creating={createForm.creating}
					createError={createForm.createError}
					onNameChange={createForm.setCreateName}
					onGoalChange={createForm.setCreateGoal}
					onStartChange={createForm.setCreateStart}
					onEndChange={createForm.setCreateEnd}
					onSubmit={createForm.submit}
					onCancel={createForm.close}
				/>
			)}

			<SprintList sprints={sprints} projectKey={project.key} onStartComplete={complete.start} />

			<ConfirmDialog
				open={complete.completeId !== null}
				title={t("planning.sprints.completeTitle")}
				confirmLabel={complete.completing ? "…" : t("planning.sprints.completeConfirm")}
				busy={complete.completing}
				tone="primary"
				onConfirm={() => complete.completeId && complete.confirm(complete.completeId)}
				onCancel={complete.cancel}
			>
				{t("planning.sprints.completePrompt", {
					name: sprints.find((s) => s.id === complete.completeId)?.name ?? "",
				})}
				{complete.completeError && <FormError class="mt-2">{complete.completeError}</FormError>}
			</ConfirmDialog>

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
	const createForm = useSprintCreateForm(projectId, workspaceSlug, refetch);
	const complete = useSprintComplete(sprints, workspaceSlug, refetch);

	if (redirecting) return null;
	if (error) return <FormError>{renderUiError(error)}</FormError>;
	if (loading || !project) return <Loading text={t("planning.sprints.loading")} />;

	return (
		<SprintManagerContent
			project={project}
			sprints={sprints}
			createForm={createForm}
			complete={complete}
			velocity={velocity}
		/>
	);
}

const ACTIVE_SPRINT_NOTICE_CLASS =
	"mb-4 px-[0.875rem] py-[0.625rem] bg-sprint-notice-bg " +
	"border border-sprint-notice-border rounded-md text-sm text-status-in-progress";

function ActiveSprintNotice({ sprints }: { sprints: Sprint[] }) {
	const first = sprints.find((s) => s.status === "active");
	return (
		<div role="status" class={ACTIVE_SPRINT_NOTICE_CLASS}>
			{t("planning.sprints.activeNoticeBefore")}
			<strong>{first?.name}</strong>
			{t("planning.sprints.activeNoticeAfter")}
		</div>
	);
}

const CREATE_FORM_ACTIVE_WARNING_CLASS =
	"mb-[0.875rem] px-3 py-2 bg-danger-bg border border-danger-border " +
	"rounded-sm text-ui text-danger-text";

interface CreateSprintFormProps {
	activeCount: number;
	createName: string;
	createGoal: string;
	createStart: string;
	createEnd: string;
	creating: boolean;
	createError: string | null;
	onNameChange: (v: string) => void;
	onGoalChange: (v: string) => void;
	onStartChange: (v: string) => void;
	onEndChange: (v: string) => void;
	onSubmit: (e: Event) => void;
	onCancel: () => void;
}

interface SprintDateFieldsProps {
	createStart: string;
	createEnd: string;
	onStartChange: (v: string) => void;
	onEndChange: (v: string) => void;
}

function SprintDateFields({
	createStart,
	createEnd,
	onStartChange,
	onEndChange,
}: SprintDateFieldsProps) {
	return (
		<div class="flex flex-col sm:flex-row gap-4 mb-4">
			<Field label={t("planning.sprints.field.startDate")} htmlFor="spr-start" class="flex-1">
				<Input
					id="spr-start"
					class="w-full"
					type="date"
					value={createStart}
					onInput={(e) => onStartChange((e.target as HTMLInputElement).value)}
				/>
			</Field>
			<Field label={t("planning.sprints.field.endDate")} htmlFor="spr-end" class="flex-1">
				<Input
					id="spr-end"
					class="w-full"
					type="date"
					value={createEnd}
					onInput={(e) => onEndChange((e.target as HTMLInputElement).value)}
				/>
			</Field>
		</div>
	);
}

function CreateSprintForm({
	activeCount,
	createName,
	createGoal,
	createStart,
	createEnd,
	creating,
	createError,
	onNameChange,
	onGoalChange,
	onStartChange,
	onEndChange,
	onSubmit,
	onCancel,
}: CreateSprintFormProps) {
	return (
		<div class="mb-6 px-5 py-4 bg-surface border border-border rounded-lg">
			<h3 class="subsection-title m-0 mb-4">{t("planning.sprints.new")}</h3>

			{activeCount >= 1 && (
				<div role="alert" class={CREATE_FORM_ACTIVE_WARNING_CLASS}>
					{t("planning.sprints.create.activeWarning")}
				</div>
			)}

			<form onSubmit={onSubmit}>
				<Field label={t("planning.sprints.field.name")} htmlFor="spr-name" required class="mb-4">
					<Input
						id="spr-name"
						class="w-full"
						type="text"
						placeholder={t("planning.sprints.namePlaceholder")}
						value={createName}
						onInput={(e) => onNameChange((e.target as HTMLInputElement).value)}
						required
						maxLength={100}
					/>
				</Field>

				<Field label={t("planning.sprints.field.goal")} htmlFor="spr-goal" class="mb-4">
					<Input
						id="spr-goal"
						class="w-full"
						type="text"
						placeholder={t("planning.sprints.goalPlaceholder")}
						value={createGoal}
						onInput={(e) => onGoalChange((e.target as HTMLInputElement).value)}
						maxLength={280}
					/>
				</Field>

				<SprintDateFields
					createStart={createStart}
					createEnd={createEnd}
					onStartChange={onStartChange}
					onEndChange={onEndChange}
				/>

				{createError && <FormError class="m-0 mb-3">{createError}</FormError>}

				<div class="flex gap-2 max-sm:flex-col">
					<Button
						type="submit"
						variant="primary"
						class="max-sm:w-full"
						disabled={creating || !createName.trim()}
					>
						{creating ? t("planning.sprints.create.creating") : t("planning.sprints.create.submit")}
					</Button>
					<Button variant="outline" class="max-sm:w-full" onClick={onCancel} disabled={creating}>
						{t("common.cancel")}
					</Button>
				</div>
			</form>
		</div>
	);
}

interface SprintCompleteControlsProps {
	sprintId: string;
	onStart: (id: string) => void;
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

function SprintCompleteControls({ sprintId, onStart }: SprintCompleteControlsProps) {
	return (
		<Button variant="outline" onClick={() => onStart(sprintId)}>
			{t("planning.sprints.complete")}
		</Button>
	);
}

interface SprintRowProps {
	sprint: Sprint;
	projectKey: string;
	onStartComplete: (id: string) => void;
}

function SprintRow({ sprint, projectKey, onStartComplete }: SprintRowProps) {
	return (
		<div class="px-5 py-4 bg-surface border border-border rounded-lg mb-3 last:mb-0">
			<div class="flex items-center gap-3 flex-wrap mb-[0.375rem]">
				<span class="font-semibold text-base text-text-base">{sprint.name}</span>
				{statusBadge(sprint.status)}
			</div>
			{sprint.goal && <p class="text-sm text-text-muted italic mb-2">{sprint.goal}</p>}
			<SprintDates startDate={sprint.startDate} endDate={sprint.endDate} />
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

				{sprint.status === "active" && (
					<SprintCompleteControls sprintId={sprint.id} onStart={onStartComplete} />
				)}
			</div>
		</div>
	);
}

interface SprintListProps {
	sprints: Sprint[];
	projectKey: string;
	onStartComplete: (id: string) => void;
}

function SprintList({ sprints, projectKey, onStartComplete }: SprintListProps) {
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
				<SprintRow
					key={sprint.id}
					sprint={sprint}
					projectKey={projectKey}
					onStartComplete={onStartComplete}
				/>
			))}
		</div>
	);
}
