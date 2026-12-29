import { useEffect, useState } from "preact/hooks";
import { setDocumentTitleText, t } from "../i18n";
import { redirectToProjectPicker } from "../lib/project-context";
import { useLive, useLiveBurst, useViewerGate } from "../lib/use-live";
import { useAccessGate } from "../utils/access-gate";
import { apiFetch } from "../utils/api-client";
import { parseSprintBoardPath } from "../utils/issue-url";
import AccessPending from "./AccessPending";
import { sortIssues } from "./board-utils";
import { deriveProjectDescription } from "./issue-list/derive";
import IssueListLayout from "./issue-list/IssueListLayout";
import type { ViewMode } from "./issue-list/types-view";
import { useCreateIssueModal } from "./issue-list/useCreateIssueModal";
import { type RouteSprint, useIssueFilters } from "./issue-list/useIssueFilters";
import { useIssueListData } from "./issue-list/useIssueListData";
import { useIssueSearch } from "./issue-list/useIssueSearch";
import { useSavedViews } from "./issue-list/useSavedViews";
import { useSprintSwitcher } from "./issue-list/useSprintSwitcher";
import { FormError } from "./ui/FormError";
import { Loading } from "./ui/Loading";

function readStoredView(): ViewMode {
	try {
		const stored = localStorage.getItem("issues-view");
		if (stored === "list" || stored === "board" || stored === "backlog") return stored;
	} catch {
		// storage unavailable — default below
	}
	return "list";
}

interface Props {
	workspaceSlug?: string;
}

type IssueListScope =
	| { kind: "pending" }
	| { kind: "ready"; routeSprint: RouteSprint | null }
	| { kind: "sprint-not-found" };

async function sprintProjectKey(
	sprintId: string,
	workspaceSlug: string | undefined
): Promise<string | null> {
	try {
		const sprint = await apiFetch<{ projectId: string }>(
			`/api/sprints/${encodeURIComponent(sprintId)}`,
			{ workspaceSlug }
		);
		const project = await apiFetch<{ key: string }>(
			`/api/projects/${encodeURIComponent(sprint.projectId)}`,
			{ workspaceSlug }
		);
		return project.key || null;
	} catch {
		return null;
	}
}

/** PROJ-1187: /projects/KEY/sprints/N/… — the sprint, by its ref, or null if it can't be read. */
async function resolveRouteSprint(
	pathname: string,
	workspaceSlug: string | undefined
): Promise<RouteSprint | null> {
	const route = parseSprintBoardPath(pathname);
	if (!route) return null;
	try {
		const sprint = await apiFetch<{ id: string; name: string }>(
			`/api/sprints/${encodeURIComponent(`${route.projectKey}/sprint/${route.number}`)}`,
			{ workspaceSlug }
		);
		return { projectKey: route.projectKey, sprintId: sprint.id, path: pathname, name: sprint.name };
	} catch {
		return null;
	}
}

function useIssueListScope(workspaceSlug: string | undefined): IssueListScope {
	const [scope, setScope] = useState<IssueListScope>({ kind: "pending" });

	useEffect(() => {
		let cancelled = false;
		if (parseSprintBoardPath(window.location.pathname)) {
			resolveRouteSprint(window.location.pathname, workspaceSlug).then((routeSprint) => {
				if (cancelled) return;
				if (!routeSprint) {
					setScope({ kind: "sprint-not-found" });
					return;
				}
				setDocumentTitleText(`${routeSprint.name} — ${routeSprint.projectKey}`);
				setScope({ kind: "ready", routeSprint });
			});
			return () => {
				cancelled = true;
			};
		}
		const params = new URLSearchParams(window.location.search);
		if (params.get("project")) {
			setScope({ kind: "ready", routeSprint: null });
			return;
		}
		const sprintId = params.get("sprintId");
		if (!sprintId) {
			redirectToProjectPicker();
			return;
		}
		sprintProjectKey(sprintId, workspaceSlug).then((key) => {
			if (cancelled) return;
			if (!key) {
				setScope({ kind: "sprint-not-found" });
				return;
			}
			const next = new URLSearchParams({ project: key });
			for (const [k, v] of params) next.append(k, v);
			window.location.replace(`${window.location.pathname}?${next.toString()}`);
		});
		return () => {
			cancelled = true;
		};
	}, [workspaceSlug]);

	return scope;
}

export default function IssueList({ workspaceSlug }: Props) {
	const scope = useIssueListScope(workspaceSlug);
	if (scope.kind === "ready") {
		return <ProjectIssueList workspaceSlug={workspaceSlug} routeSprint={scope.routeSprint} />;
	}
	if (scope.kind === "sprint-not-found") {
		return (
			<FormError>
				{t("issues.sprint.notFound")} <a href="/">{t("issues.chooseProject")}</a>
			</FormError>
		);
	}
	return <Loading text={t("issues.loading")} />;
}

function ProjectIssueList({
	workspaceSlug,
	routeSprint,
}: Props & { routeSprint: RouteSprint | null }) {
	// safe-ls: cosmetic view preference (list/board/backlog). No API dependency — a stale
	// or missing value falls back to the "list" default. PROJ-862: read synchronously so
	// the first request uses the right page size for the stored view.
	const [view, setView] = useState<ViewMode>(readStoredView);

	// safe-ls: cosmetic view preference — no API dependency (see getItem above).
	useEffect(() => {
		localStorage.setItem("issues-view", view);
	}, [view]);

	const gate = useAccessGate(workspaceSlug);
	const viewer = useViewerGate(workspaceSlug);
	const filters = useIssueFilters(routeSprint);
	const data = useIssueListData(workspaceSlug, view, {
		filterStatuses: filters.filterStatuses,
		filterPriorities: filters.filterPriorities,
		filterProject: filters.filterProject,
		filterType: filters.filterType,
		filterEpicId: filters.filterEpicId,
		filterSprintId: filters.filterSprintId,
		noSprintMatch: !filters.filterSprintId && Object.keys(filters.sprintChoices).length > 0,
		hideEpics: filters.hideEpics,
		filterDateField: filters.filterDateField,
		filterDateFrom: filters.filterDateFrom,
		filterDateTo: filters.filterDateTo,
		filterTags: filters.filterTags,
		filterTagsMode: filters.filterTagsMode,
		orderBy: filters.sortBy === "rank" ? "rank" : "created",
	});
	const sprintView = useSprintSwitcher(workspaceSlug, filters, data);
	const search = useIssueSearch(workspaceSlug, filters.filterTags, filters.filterTagsMode);
	const saved = useSavedViews(filters.filterProject, filters.filtersBundle, filters.applyFilters);
	const createModal = useCreateIssueModal({
		workspaceSlug,
		filterProject: filters.filterProject,
		activeSprint: data.sprintDetail,
		projects: data.projects,
		statuses: data.statuses,
		taskTypes: data.taskTypes,
		setIssues: data.setIssues,
	});

	// Filtering happens server-side (PROJ-211): `issues` is already the filtered,
	// paginated result set, so the client only sorts the loaded rows. (Sorting is
	// still page-local — tracked separately as a follow-up.)
	const filtered = sortIssues(data.issues, filters.sortBy, filters.sortDir);

	// Live view (RFC #613): hints are project-scoped and only trigger an authoritative
	// reread of the current query at the depth already loaded. Filters, sorting, loaded
	// pages and scroll position stay where they are; the server response decides what
	// cards moved, appeared or disappeared and what the totals are.
	const liveProjectId =
		data.projects.find((p) => p.key === filters.filterProject)?.id ??
		data.issues[0]?.project_id ??
		null;
	const scheduleLiveRefresh = useLiveBurst(() => {
		void data.refreshIssues();
	}, 80);
	useLive({
		workspaceSlug,
		enabled: Boolean(liveProjectId) && viewer.ready && !viewer.isPublicViewer,
		projects: liveProjectId ? [liveProjectId] : undefined,
		eventTypes: ["issue.*"],
		onEvent: () => scheduleLiveRefresh(),
		onResync: () => scheduleLiveRefresh(),
	});

	if (gate.pending) return <AccessPending />;
	if (data.loading && !data.hasLoadedOnce.current && !data.error) {
		return <Loading text={t("issues.loading")} />;
	}

	return (
		<IssueListLayout
			workspaceSlug={workspaceSlug}
			view={view}
			setView={setView}
			filtered={filtered}
			projectDescription={deriveProjectDescription(data.projects, filters.filterProject)}
			filters={filters}
			search={search}
			data={data}
			sprintView={sprintView}
			saved={saved}
			createModal={createModal}
		/>
	);
}
