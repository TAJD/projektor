import { useEffect, useState } from "preact/hooks";
import { redirectToProjectPicker } from "../lib/project-context";
import { useAccessGate } from "../utils/access-gate";
import { apiFetch } from "../utils/api-client";
import AccessPending from "./AccessPending";
import { sortIssues } from "./board-utils";
import { deriveProjectDescription } from "./issue-list/derive";
import IssueListLayout from "./issue-list/IssueListLayout";
import type { ViewMode } from "./issue-list/types-view";
import { useCreateIssueModal } from "./issue-list/useCreateIssueModal";
import { useIssueFilters } from "./issue-list/useIssueFilters";
import { useIssueListData } from "./issue-list/useIssueListData";
import { useIssueSearch } from "./issue-list/useIssueSearch";
import { useSavedViews } from "./issue-list/useSavedViews";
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

type IssueListScope = "pending" | "ready" | "sprint-not-found";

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

function useIssueListScope(workspaceSlug: string | undefined): IssueListScope {
	const [scope, setScope] = useState<IssueListScope>("pending");

	useEffect(() => {
		const params = new URLSearchParams(window.location.search);
		if (params.get("project")) {
			setScope("ready");
			return;
		}
		const sprintId = params.get("sprintId");
		if (!sprintId) {
			redirectToProjectPicker();
			return;
		}
		let cancelled = false;
		sprintProjectKey(sprintId, workspaceSlug).then((key) => {
			if (cancelled) return;
			if (!key) {
				setScope("sprint-not-found");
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
	if (scope === "ready") return <ProjectIssueList workspaceSlug={workspaceSlug} />;
	if (scope === "sprint-not-found") {
		return (
			<FormError>
				Couldn't open this sprint's board. <a href="/">Choose a project</a>
			</FormError>
		);
	}
	return <Loading text="Loading issues…" />;
}

function ProjectIssueList({ workspaceSlug }: Props) {
	// safe-ls: cosmetic view preference (list/board/backlog). No API dependency — a stale
	// or missing value falls back to the "list" default. PROJ-862: read synchronously so
	// the first request uses the right page size for the stored view.
	const [view, setView] = useState<ViewMode>(readStoredView);

	// safe-ls: cosmetic view preference — no API dependency (see getItem above).
	useEffect(() => {
		localStorage.setItem("issues-view", view);
	}, [view]);

	const gate = useAccessGate(workspaceSlug);
	const filters = useIssueFilters();
	const data = useIssueListData(workspaceSlug, view, {
		filterStatuses: filters.filterStatuses,
		filterPriorities: filters.filterPriorities,
		filterProject: filters.filterProject,
		filterType: filters.filterType,
		filterEpicId: filters.filterEpicId,
		filterSprintId: filters.filterSprintId,
		hideEpics: filters.hideEpics,
		filterDateField: filters.filterDateField,
		filterDateFrom: filters.filterDateFrom,
		filterDateTo: filters.filterDateTo,
		filterTags: filters.filterTags,
		filterTagsMode: filters.filterTagsMode,
		orderBy: filters.sortBy === "rank" ? "rank" : "created",
	});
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

	if (gate.pending) return <AccessPending />;
	if (data.loading && !data.hasLoadedOnce.current && !data.error) {
		return <Loading text="Loading issues…" />;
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
			saved={saved}
			createModal={createModal}
		/>
	);
}
