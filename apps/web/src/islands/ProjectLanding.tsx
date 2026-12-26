import type { RefObject } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { messageRef, renderUiError, t, type UiError } from "../i18n";
import { formatDate } from "../lib/date";
import {
	currentProject,
	ensureProjectResolved,
	type ProjectSummary,
	projectsList,
	resolvedProjectError,
	resolvedProjectId,
	useProjectPickerRedirect,
} from "../lib/project-context";
import { statusDisplayName } from "../lib/status";
import { useLive, useLiveBurst, useViewerGate } from "../lib/use-live";
import { apiFetch } from "../utils/api-client";
import { PROJECT_COLORS, projectBadgeStyle } from "../utils/project-color";
import type ProjectAccessSection from "./ProjectAccess";
import ProjectFlowCharts from "./ProjectFlowCharts";
import type ProjectTagSettingsSection from "./ProjectTagSettings";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { EmptyState } from "./ui/EmptyState";
import { FormError } from "./ui/FormError";
import { Textarea } from "./ui/Input";
import { CheckIcon } from "./ui/icons";
import { Loading } from "./ui/Loading";
import { PageHeader } from "./ui/PageHeader";

interface Project {
	id: string;
	name: string;
	key: string;
	slug: string | null;
	description: string | null;
	/** Optional display colour (hex or named); null = no colour. */
	color: string | null;
	archivedAt: number | null;
	workspaceId: string;
	createdAt: number;
	updatedAt: number;
}

interface RecentIssue {
	id: string;
	number: number;
	title: string;
	project_key: string | null;
	status_name: string | null;
	status_key: string | null;
	status_category: string | null;
	updated_at: number;
}

interface RecentWikiPage {
	id: string;
	slug: string;
	title: string;
	updated_at: number;
}

interface Props {
	workspaceSlug?: string;
}

const CATEGORY_COLORS: Record<string, string> = {
	todo: "var(--status-todo)",
	in_progress: "var(--status-in-progress)",
	in_review: "var(--status-in-review)",
	done: "var(--status-done)",
	cancelled: "var(--status-cancelled)",
};

const KEY_BADGE_CLASS = "font-mono font-medium bg-surface border border-border text-text-muted";
const TEXTAREA_CLASS = "w-full leading-[1.5] resize-y";
const DESC_VIEW_CLASS =
	"cursor-pointer -mx-2 px-2 py-[0.375rem] rounded-sm border border-transparent " +
	"transition-[border-color,background] duration-100 hover:border-border hover:bg-surface";
const SECTION_HEADING_CLASS = "section-title m-0 mb-3";
const ISSUE_LINK_CLASS =
	"text-text-base no-underline text-sm flex-1 min-w-0 overflow-hidden text-ellipsis " +
	"whitespace-nowrap leading-6 hover:underline focus:underline";

function sortByRecency<T extends { updated_at: number }>(items: unknown, limit: number): T[] {
	return (Array.isArray(items) ? (items as T[]) : [])
		.slice()
		.sort((a, b) => b.updated_at - a.updated_at)
		.slice(0, limit);
}

async function loadProjectData(
	idOrSlug: string,
	workspaceSlug: string | undefined,
	setters: Readonly<{
		setProject: (p: Project) => void;
		setRecentIssues: (v: RecentIssue[]) => void;
		setRecentWiki: (v: RecentWikiPage[]) => void;
	}>
) {
	// /api/projects/:id resolves either a UUID or a slug, but the issues/wiki
	// endpoints below filter on the real project UUID — resolve the project first.
	const proj = await apiFetch<Project>(`/api/projects/${encodeURIComponent(idOrSlug)}`, {
		workspaceSlug,
	});
	setters.setProject(proj);

	const [issuesData, wikiData] = await Promise.all([
		apiFetch<{ items: RecentIssue[] }>(`/api/issues?project=${proj.id}`, { workspaceSlug }).catch(
			() => null
		),
		apiFetch<RecentWikiPage[]>(
			`/api/wiki?projectId=${encodeURIComponent(proj.id)}&sort=updated&limit=5`,
			{ workspaceSlug }
		).catch(() => null),
	]);

	if (issuesData) setters.setRecentIssues(sortByRecency<RecentIssue>(issuesData?.items, 5));
	if (wikiData) setters.setRecentWiki(sortByRecency<RecentWikiPage>(wikiData, 5));
}

function useDescriptionEditing(
	project: Project | null,
	workspaceSlug: string | undefined,
	onSaved: (description: string | null) => void
) {
	const [editingDesc, setEditingDesc] = useState(false);
	const [editDesc, setEditDesc] = useState("");
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<UiError | null>(null);
	const textareaRef = useRef<HTMLTextAreaElement>(null);

	function startEditDesc() {
		if (!project) return;
		setEditDesc(project.description ?? "");
		setSaveError(null);
		setEditingDesc(true);
		setTimeout(() => textareaRef.current?.focus(), 0);
	}

	function cancelEditDesc() {
		setEditingDesc(false);
		setSaveError(null);
	}

	async function saveDesc() {
		if (!project) return;
		setSaving(true);
		setSaveError(null);
		try {
			const description = editDesc.trim() || null;
			await apiFetch(`/api/projects/${project.id}`, {
				method: "PATCH",
				workspaceSlug,
				body: { description },
			});
			onSaved(description);
			setEditingDesc(false);
		} catch (e) {
			setSaveError(messageRef("projects.saveFailed", { error: String(e) }));
		} finally {
			setSaving(false);
		}
	}

	return {
		editingDesc,
		editDesc,
		setEditDesc,
		saving,
		saveError,
		textareaRef,
		startEditDesc,
		cancelEditDesc,
		saveDesc,
	};
}

/** PATCHes the project colour (null clears it) and reports it back via onSaved. */
function useProjectColor(
	project: Project | null,
	workspaceSlug: string | undefined,
	onSaved: (color: string | null) => void
) {
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<UiError | null>(null);

	async function saveColor(color: string | null) {
		if (!project || saving) return;
		setSaving(true);
		setSaveError(null);
		try {
			await apiFetch(`/api/projects/${project.id}`, {
				method: "PATCH",
				workspaceSlug,
				body: { color },
			});
			onSaved(color);
		} catch (e) {
			setSaveError(messageRef("projects.saveFailed", { error: String(e) }));
		} finally {
			setSaving(false);
		}
	}

	return { saving, saveError, saveColor };
}

/** Preset swatch row + "None" (clear). Lives in the project settings modal — the
 * only place a project's colour is set. */
function ProjectColorPicker({
	color,
	saving,
	saveError,
	onPick,
}: {
	color: string | null;
	saving: boolean;
	saveError: UiError | null;
	onPick: (color: string | null) => void;
}) {
	return (
		<fieldset class="mt-3 border-0 p-0 m-0" aria-label={t("projects.color.pickerLabel")}>
			<div class="text-xs font-semibold text-text-muted uppercase tracking-[0.05em] mb-2">
				{t("projects.color.label")}
			</div>
			<div class="flex items-center gap-2 flex-wrap">
				{PROJECT_COLORS.map((c) => {
					const selected = color === c.value;
					return (
						<button
							key={c.value}
							type="button"
							title={c.name}
							aria-label={t("projects.color.set", { name: c.name })}
							aria-pressed={selected}
							disabled={saving}
							onClick={() => onPick(c.value)}
							class="w-6 h-6 rounded-full border-2 cursor-pointer disabled:opacity-(--disabled-opacity) inline-flex items-center justify-center text-xs font-bold leading-none"
							style={{
								backgroundColor: c.value,
								borderColor: selected ? "var(--text-base)" : "transparent",
								// The check is the selected marker: a ring alone
								// reads the same as a keyboard focus ring, so a
								// merely focused swatch looked "selected" in
								// verification. White + shadow stays legible on
								// every preset, including light Amber.
								color: "#fff",
								textShadow: "0 1px 2px rgba(0,0,0,0.55)",
							}}
						>
							{selected ? <CheckIcon className="h-3 w-3" aria-hidden="true" /> : null}
						</button>
					);
				})}
				<button
					type="button"
					disabled={saving}
					aria-pressed={color == null}
					onClick={() => onPick(null)}
					class={`text-xs px-2 py-1 rounded-sm border cursor-pointer disabled:opacity-(--disabled-opacity) ${
						color == null
							? // "None" had no visible selected state at all — a
								// null colour read as "nothing selected". The
								// border is an inline style, not a Tailwind
								// arbitrary value (PROJ-756 forbids those).
								"bg-surface text-text-base font-semibold"
							: "border-border bg-surface text-text-muted"
					}`}
					style={color == null ? { borderColor: "var(--text-base)" } : undefined}
				>
					{t("common.none")}
				</button>
			</div>
			{saveError && <FormError class="m-0 mt-1">{renderUiError(saveError)}</FormError>}
		</fieldset>
	);
}

function ProjectTagSettings(props: Readonly<{ projectId: string; workspaceSlug?: string }>) {
	const [Section, setSection] = useState<typeof ProjectTagSettingsSection | null>(null);
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		let cancelled = false;
		import("./ProjectTagSettings")
			.then((m) => {
				if (!cancelled) setSection(() => m.default);
			})
			.catch(() => {
				if (!cancelled) setFailed(true);
			});
		return () => {
			cancelled = true;
		};
	}, []);

	if (Section) return <Section {...props} />;
	return failed ? (
		<FormError class="m-0 mt-6">{t("projects.tagSettings.loadFailed")}</FormError>
	) : (
		<Loading text={t("projects.loadingTags")} class="m-0 mt-6 text-sm text-text-muted" />
	);
}

function ProjectAccess(props: Readonly<{ projectId: string; workspaceSlug?: string }>) {
	const [Section, setSection] = useState<typeof ProjectAccessSection | null>(null);
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		let cancelled = false;
		import("./ProjectAccess")
			.then((m) => {
				if (!cancelled) setSection(() => m.default);
			})
			.catch(() => {
				if (!cancelled) setFailed(true);
			});
		return () => {
			cancelled = true;
		};
	}, []);

	if (Section) return <Section {...props} />;
	return failed ? (
		<FormError class="m-0 mt-6">{t("projects.access.loadFailed")}</FormError>
	) : (
		<Loading text={t("projects.access.loading")} class="m-0 mt-6 text-sm text-text-muted" />
	);
}

/**
 * Project settings modal: the colour picker (the one place a project's colour
 * is set), the project's tags and its direct access grants. Same dialog shell
 * as the New issue modal
 * (backdrop click + Escape to close, focus trapped while open).
 */
function ProjectSettingsModal({
	project,
	workspaceSlug,
	colorSaving,
	colorSaveError,
	saveColor,
	onClose,
}: {
	project: Project;
	workspaceSlug: string | undefined;
	colorSaving: boolean;
	colorSaveError: UiError | null;
	saveColor: (color: string | null) => void;
	onClose: () => void;
}) {
	return (
		<Dialog
			open
			onClose={onClose}
			ariaLabel={t("projects.settings.dialogLabel", { name: project.name })}
			panelClass="bg-bg border border-border rounded-lg w-full max-w-[480px] max-h-[80dvh] mx-4 flex flex-col overflow-hidden max-sm:h-[100dvh] max-sm:max-h-[100dvh] max-sm:rounded-none max-sm:mx-0"
		>
			<h2 class="section-title shrink-0 px-6 pt-6 pb-4">
				{t("projects.settings.heading", { name: project.name })}
			</h2>
			<div class="flex-1 min-h-0 overflow-y-auto overscroll-contain px-6 pb-6">
				<ProjectColorPicker
					color={project.color}
					saving={colorSaving}
					saveError={colorSaveError}
					onPick={saveColor}
				/>
				<ProjectTagSettings projectId={project.id} workspaceSlug={workspaceSlug} />
				<ProjectAccess projectId={project.id} workspaceSlug={workspaceSlug} />
			</div>
			<div class="shrink-0 sticky bottom-0 flex gap-2 border-t border-border bg-bg px-6 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
				<Button type="button" variant="outline" onClick={onClose}>
					{t("projects.settings.done")}
				</Button>
			</div>
		</Dialog>
	);
}

function DescriptionEditor({
	project,
	editingDesc,
	editDesc,
	setEditDesc,
	saving,
	saveError,
	textareaRef,
	onSave,
	onCancel,
	onStartEdit,
	canEdit,
}: {
	project: Project;
	editingDesc: boolean;
	editDesc: string;
	setEditDesc: (value: string) => void;
	saving: boolean;
	saveError: UiError | null;
	textareaRef: RefObject<HTMLTextAreaElement>;
	onSave: () => void;
	onCancel: () => void;
	onStartEdit: () => void;
	canEdit: boolean;
}) {
	if (editingDesc) {
		return (
			<DescriptionEditForm
				editDesc={editDesc}
				setEditDesc={setEditDesc}
				saving={saving}
				saveError={saveError}
				textareaRef={textareaRef}
				onSave={onSave}
				onCancel={onCancel}
			/>
		);
	}
	return <DescriptionView project={project} onStartEdit={canEdit ? onStartEdit : undefined} />;
}

function DescriptionEditForm({
	editDesc,
	setEditDesc,
	saving,
	saveError,
	textareaRef,
	onSave,
	onCancel,
}: {
	editDesc: string;
	setEditDesc: (value: string) => void;
	saving: boolean;
	saveError: UiError | null;
	textareaRef: RefObject<HTMLTextAreaElement>;
	onSave: () => void;
	onCancel: () => void;
}) {
	return (
		<div>
			<Textarea
				inputRef={textareaRef}
				value={editDesc}
				rows={3}
				onInput={(e) => setEditDesc((e.target as HTMLTextAreaElement).value)}
				class={TEXTAREA_CLASS}
				maxLength={500}
				aria-label={t("projects.description.label")}
			/>
			{saveError && <FormError class="my-1">{renderUiError(saveError)}</FormError>}
			<div class="flex gap-2 mt-2">
				<Button type="button" variant="primary" onClick={onSave} disabled={saving}>
					{saving ? t("common.saving") : t("common.save")}
				</Button>
				<Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
					{t("common.cancel")}
				</Button>
			</div>
		</div>
	);
}

function DescriptionView({
	project,
	onStartEdit,
}: {
	project: Project;
	onStartEdit: (() => void) | undefined;
}) {
	if (!onStartEdit) {
		return project.description ? (
			<p class="m-0 text-text-base text-sm leading-[1.6] py-[0.375rem]">{project.description}</p>
		) : (
			<p class="m-0 text-text-muted text-sm italic py-[0.375rem]">
				{t("projects.description.empty")}
			</p>
		);
	}
	return (
		// biome-ignore lint/a11y/useSemanticElements: div wraps block-level <p>; button can't nest <p>
		<div
			role="button"
			tabIndex={0}
			class={DESC_VIEW_CLASS}
			onClick={onStartEdit}
			onKeyDown={(e) => {
				if (e.key === "Enter" || e.key === " ") onStartEdit();
			}}
			title={t("projects.description.editTitle")}
			aria-label={t("projects.description.editLabel")}
		>
			{project.description ? (
				<p class="m-0 text-text-base text-sm leading-[1.6]">{project.description}</p>
			) : (
				<p class="m-0 text-text-muted text-sm italic">{t("projects.description.add")}</p>
			)}
		</div>
	);
}

/** "Jan 15, 2026" — the same style the issue detail page uses (issue-detail-helpers'
 * formatDate), done inline so this island doesn't pull that module into its chunk. */
function shortDate(unixSeconds: number): string {
	return formatDate(unixSeconds, {
		month: "short",
		day: "numeric",
		year: "numeric",
	});
}

function issueRef(issue: RecentIssue) {
	return issue.project_key ? `${issue.project_key}-${issue.number}` : `#${issue.number}`;
}

function RecentIssuesSection({ issues }: { issues: RecentIssue[] }) {
	return (
		<section class="mb-8" aria-labelledby="recent-issues-heading">
			<h2 id="recent-issues-heading" class={SECTION_HEADING_CLASS}>
				{t("projects.recent.issues")}
			</h2>
			{issues.length === 0 ? (
				<EmptyState compact title={t("projects.recent.emptyIssues")} />
			) : (
				<div>
					{issues.map((issue) => {
						const ref = issueRef(issue);
						const color = CATEGORY_COLORS[issue.status_category ?? ""] ?? "var(--text-muted)";
						return (
							<div
								key={issue.id}
								class="flex items-baseline gap-2 py-2 border-b border-border last:border-b-0"
							>
								<span class="font-mono text-xs text-text-muted shrink-0">{ref}</span>
								<span class="text-ui font-medium shrink-0 min-w-[4rem]" style={{ color }}>
									{statusDisplayName(issue.status_name, issue.status_key)}
								</span>
								<a href={`/issues/view?id=${issue.id}`} class={ISSUE_LINK_CLASS}>
									{issue.title}
								</a>
								<span class="text-xs text-text-muted shrink-0">{shortDate(issue.updated_at)}</span>
							</div>
						);
					})}
				</div>
			)}
		</section>
	);
}

function RecentWikiSection({ pages }: { pages: RecentWikiPage[] }) {
	return (
		<section class="mb-8" aria-labelledby="recent-wiki-heading">
			<h2 id="recent-wiki-heading" class={SECTION_HEADING_CLASS}>
				{t("projects.recent.wiki")}
			</h2>
			{pages.length === 0 ? (
				<EmptyState compact title={t("projects.recent.emptyWiki")} />
			) : (
				<div>
					{pages.map((page) => (
						<div key={page.id} class="py-2 border-b border-border last:border-b-0">
							<div class="flex justify-between items-baseline gap-2">
								<a
									href={`/wiki/${encodeURIComponent(page.slug)}`}
									class="text-text-base no-underline text-sm leading-6 hover:underline focus:underline"
								>
									{page.title}
								</a>
								<span class="text-xs text-text-muted shrink-0">{shortDate(page.updated_at)}</span>
							</div>
						</div>
					))}
				</div>
			)}
		</section>
	);
}

const matchesHint = (p: ProjectSummary, h: string) => p.id === h || p.key === h || p.slug === h;

export default function ProjectLanding({ workspaceSlug }: Props) {
	const hint =
		typeof window === "undefined"
			? null
			: (() => {
					const params = new URLSearchParams(window.location.search);
					const slugMatch = window.location.pathname.match(/^\/projects\/view\/([^/]+)\/?$/);
					return (
						params.get("id") || params.get("projectId") || slugMatch?.[1] || params.get("project")
					);
				})();

	useEffect(() => {
		ensureProjectResolved(workspaceSlug, hint || null, matchesHint);
	}, [workspaceSlug, hint]);

	const projectId = resolvedProjectId(hint || null);
	const redirecting = useProjectPickerRedirect(projectId);
	const resolveError = resolvedProjectError(hint || null);
	const viewer = useViewerGate(workspaceSlug);
	const isPublicViewer = viewer.isPublicViewer;

	const [project, setProject] = useState<Project | null>(null);
	const [recentIssues, setRecentIssues] = useState<RecentIssue[]>([]);
	const [recentWiki, setRecentWiki] = useState<RecentWikiPage[]>([]);
	const [loading, setLoading] = useState(true);
	const [fetchError, setFetchError] = useState<string | null>(null);
	const error = resolveError ?? fetchError;

	const {
		editingDesc,
		editDesc,
		setEditDesc,
		saving,
		saveError,
		textareaRef,
		startEditDesc,
		cancelEditDesc,
		saveDesc,
	} = useDescriptionEditing(project, workspaceSlug, (description) =>
		setProject((prev) => (prev ? { ...prev, description } : prev))
	);

	const {
		saving: colorSaving,
		saveError: colorSaveError,
		saveColor,
	} = useProjectColor(project, workspaceSlug, (color) => {
		setProject((prev) => (prev ? { ...prev, color } : prev));
		// The header badge (ProjectNav) reads the shared signals, not this
		// island's local state — sync them so the badge retints immediately.
		if (project && currentProject.value?.id === project.id) {
			currentProject.value = { ...currentProject.value, color };
		}
		if (project) {
			projectsList.value = projectsList.value.map((p) =>
				p.id === project.id ? { ...p, color } : p
			);
		}
	});

	const [showSettings, setShowSettings] = useState(false);

	const [archiving, setArchiving] = useState(false);
	const toggleArchived = useCallback(async () => {
		if (!project || archiving) return;
		setArchiving(true);
		try {
			const archived = project.archivedAt == null;
			await apiFetch(`/api/projects/${project.id}`, {
				method: "PATCH",
				workspaceSlug,
				body: { archived },
			});
			setProject((prev) =>
				prev ? { ...prev, archivedAt: archived ? Math.floor(Date.now() / 1000) : null } : prev
			);
		} finally {
			setArchiving(false);
		}
	}, [project, archiving, workspaceSlug]);

	const fetchData = useCallback(
		async (id: string) => {
			setLoading(true);
			setFetchError(null);
			try {
				await loadProjectData(id, workspaceSlug, { setProject, setRecentIssues, setRecentWiki });
			} catch (e) {
				setFetchError(String(e));
			} finally {
				setLoading(false);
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
		fetchData(projectId);
	}, [projectId, fetchData]);

	// Live view (RFC #613): issue activity in this project refreshes the recent-issues
	// list and the flow counters. The landing page makes no issue writes, so there is no
	// own echo to ignore here.
	const liveProjectId = project?.id ?? null;
	const recentRefreshSeq = useRef(0);
	const refreshRecentIssues = useCallback(async () => {
		if (!liveProjectId) return;
		const seq = ++recentRefreshSeq.current;
		try {
			const issuesData = await apiFetch<{ items: RecentIssue[] }>(
				`/api/issues?project=${encodeURIComponent(liveProjectId)}`,
				{ workspaceSlug }
			);
			// A burst/overlap can leave an older read in flight; only the newest may win.
			if (seq !== recentRefreshSeq.current) return;
			setRecentIssues(sortByRecency<RecentIssue>(issuesData?.items, 5));
		} catch {
			// Keep the last rendered list; the next hint or reconnect tries again.
		}
	}, [liveProjectId, workspaceSlug]);
	const [flowRevision, setFlowRevision] = useState(0);
	const scheduleLiveRefresh = useLiveBurst(() => {
		void refreshRecentIssues();
		// The flow charts own their fetch; remounting them rereads the counters after
		// issue activity without duplicating their query parameters here.
		setFlowRevision((n) => n + 1);
	}, 120);
	useLive({
		workspaceSlug,
		enabled: Boolean(liveProjectId) && viewer.ready && !viewer.isPublicViewer,
		projects: liveProjectId ? [liveProjectId] : undefined,
		eventTypes: ["issue.*"],
		onEvent: () => scheduleLiveRefresh(),
		onResync: () => scheduleLiveRefresh(),
	});

	if (redirecting) return null;
	if (loading) return <Loading />;
	if (error) return <FormError>{renderUiError(error)}</FormError>;
	if (!project) return null;

	return (
		<div>
			{/* Header */}
			<div class="mb-6">
				<PageHeader
					title={project.name}
					breadcrumb={[{ label: t("pages.home.heading"), href: "/" }, { label: project.name }]}
					keyBadge={
						<>
							<Badge class={KEY_BADGE_CLASS} style={projectBadgeStyle(project.color)}>
								{project.key}
							</Badge>
							{project.archivedAt != null && (
								<Badge class={KEY_BADGE_CLASS}>{t("projects.archived")}</Badge>
							)}
						</>
					}
					actions={
						isPublicViewer ? undefined : (
							<>
								<Button type="button" variant="outline" onClick={() => setShowSettings(true)}>
									{t("projects.settings.open")}
								</Button>
								<Button
									type="button"
									variant="outline"
									onClick={toggleArchived}
									disabled={archiving}
								>
									{project.archivedAt != null ? t("projects.unarchive") : t("projects.archive")}
								</Button>
							</>
						)
					}
				/>

				<div class="max-w-[640px]">
					<DescriptionEditor
						project={project}
						editingDesc={editingDesc}
						editDesc={editDesc}
						setEditDesc={setEditDesc}
						saving={saving}
						saveError={saveError}
						textareaRef={textareaRef}
						onSave={saveDesc}
						onCancel={cancelEditDesc}
						onStartEdit={startEditDesc}
						canEdit={!isPublicViewer}
					/>
				</div>
			</div>

			<ProjectFlowCharts key={flowRevision} workspaceSlug={workspaceSlug} projectId={project.id} />
			<RecentIssuesSection issues={recentIssues} />
			<RecentWikiSection pages={recentWiki} />

			{showSettings && (
				<ProjectSettingsModal
					project={project}
					workspaceSlug={workspaceSlug}
					colorSaving={colorSaving}
					colorSaveError={colorSaveError}
					saveColor={saveColor}
					onClose={() => setShowSettings(false)}
				/>
			)}
		</div>
	);
}
