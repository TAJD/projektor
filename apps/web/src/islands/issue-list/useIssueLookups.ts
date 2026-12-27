import { useCallback, useEffect, useState } from "preact/hooks";
import { ApiError, apiFetch } from "../../utils/api-client";
import { fetchAllIssues } from "../../utils/paginate";
import { fetchProjects } from "../../utils/resolve-project-id";
import type { BacklogSprint, Issue, TaskStatus } from "../board-utils";
import type { SprintDetail } from "./SprintBannerSection";
import type { ProjectMeta } from "./types";

/**
 * Owns the active project's sprints and the active sprint's detail (for the
 * sprint banner + selector), separated from the other lookups so each hook
 * stays a manageable size.
 */
function useSprintLookups(
	workspaceSlug: string | undefined,
	filterProject: string,
	filterSprintId: string
) {
	const [sprints, setSprints] = useState<BacklogSprint[]>([]);
	const [sprintDetail, setSprintDetail] = useState<SprintDetail | null>(null);
	const [sprintsFetched, setSprintsFetched] = useState(false);
	const [missingSprintId, setMissingSprintId] = useState<string | null>(null);

	// Fetch project's sprints when project filter is active, or when a sprintId is set
	// (so the sprint selector appears even when navigating directly to a ?sprintId= URL).
	const fallbackProjectId = !filterProject && sprintDetail ? sprintDetail.projectId : null;
	useEffect(() => {
		setSprints([]);
		setSprintsFetched(false);
		if (!filterProject && !fallbackProjectId) return;
		let cancelled = false;
		(async () => {
			try {
				let projectId: string;
				if (fallbackProjectId) {
					projectId = fallbackProjectId;
				} else {
					const allProjects = await fetchProjects<ProjectMeta>(workspaceSlug);
					const proj = allProjects.find((p) => p.key === filterProject);
					if (!proj) return;
					projectId = proj.id;
				}
				const data = await apiFetch<{ items: BacklogSprint[] }>(
					`/api/sprints?projectId=${encodeURIComponent(projectId)}`,
					{ workspaceSlug }
				);
				if (!cancelled) {
					setSprints(Array.isArray(data?.items) ? data.items : []);
					setSprintsFetched(true);
				}
			} catch {
				// non-fatal
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [filterProject, fallbackProjectId, workspaceSlug]);

	// Fetch sprint details when a sprintId filter is active, for the sprint banner.
	useEffect(() => {
		setSprintDetail(null);
		if (!filterSprintId) return;
		let cancelled = false;
		(async () => {
			try {
				const data = await apiFetch<SprintDetail>(`/api/sprints/${filterSprintId}`, {
					workspaceSlug,
				});
				if (!cancelled) setSprintDetail(data);
			} catch (e) {
				// A deleted or made-up sprint in the address; other failures are non-fatal.
				const gone = e instanceof ApiError && (e.status === 404 || e.status === 400);
				if (!cancelled && gone) setMissingSprintId(filterSprintId);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [filterSprintId, workspaceSlug]);

	/** Re-reads one sprint after an edit, without blanking the banner while it loads. */
	const reloadSprint = useCallback(
		async (sprintId: string) => {
			try {
				const data = await apiFetch<SprintDetail>(`/api/sprints/${sprintId}`, { workspaceSlug });
				setSprintDetail((prev) => (prev?.id === sprintId ? data : prev));
				setSprints((prev) => prev.map((s) => (s.id === sprintId ? { ...s, ...data } : s)));
			} catch {
				// non-fatal: the save itself worked
			}
		},
		[workspaceSlug]
	);

	return {
		sprints,
		sprintsFetched,
		missingSprintId,
		reloadSprint,
		sprintsScoped: !!filterProject || !!fallbackProjectId,
		setSprints,
		sprintDetail,
		setSprintDetail,
	};
}

/**
 * Owns the lookup lists behind the issue list: statuses, projects, task types,
 * the epic dropdown, the active project's sprints, and the active sprint's detail.
 */
export function useIssueLookups(
	workspaceSlug: string | undefined,
	filterProject: string,
	filterSprintId: string
) {
	const [statuses, setStatuses] = useState<TaskStatus[]>([]);
	const [projects, setProjects] = useState<ProjectMeta[]>([]);
	const [taskTypes, setTaskTypes] = useState<Array<{ id: string; key: string; name: string }>>([]);
	// PROJ-862: whether each lookup has settled (success or failure), so the issue fetch
	// can wait for exactly the lookups its filters need instead of firing unfiltered.
	const [projectsLoaded, setProjectsLoaded] = useState(false);
	const [taskTypesLoaded, setTaskTypesLoaded] = useState(false);
	// Epics for the epic filter dropdown — fetched independently of the paginated
	// list (PROJ-211) so the dropdown is complete and survives "Hide epics", which
	// now excludes epic-typed issues from the list server-side.
	const [epics, setEpics] = useState<Issue[]>([]);
	const sprintLookups = useSprintLookups(workspaceSlug, filterProject, filterSprintId);

	useEffect(() => {
		(async () => {
			try {
				const data = await apiFetch<TaskStatus[]>("/api/task-statuses", { workspaceSlug });
				if (Array.isArray(data)) setStatuses(data);
			} catch {
				// non-fatal — status filter will derive from issue data
			}
		})();
	}, [workspaceSlug]);

	// Fetch task types for the create modal type selector (PROJ-157)
	useEffect(() => {
		(async () => {
			try {
				const data = await apiFetch<Array<{ id: string; key: string; name: string }>>(
					"/api/task-types",
					{
						workspaceSlug,
					}
				);
				if (Array.isArray(data)) setTaskTypes(data);
			} catch {
				// non-fatal
			} finally {
				setTaskTypesLoaded(true);
			}
		})();
	}, [workspaceSlug]);

	// Fetch project list for create modal + description lookup
	useEffect(() => {
		(async () => {
			try {
				setProjects(await fetchProjects<ProjectMeta>(workspaceSlug));
			} catch {
				// non-fatal
			} finally {
				setProjectsLoaded(true);
			}
		})();
	}, [workspaceSlug]);

	// Fetch epics for the epic filter dropdown, independent of the paginated list
	// (PROJ-211). Scoped to the active project filter when set. Keyed on the
	// derived ids, not the lookup-array identities — a fresh projects/taskTypes
	// array that resolves to the same ids must not refire this fetch.
	const epicTypeId = taskTypes.find((t) => t.key === "epic")?.id;
	const epicProjectId = filterProject
		? projects.find((p) => p.key === filterProject)?.id
		: undefined;
	// PROJ-862: with a project in the URL, wait for it to resolve — otherwise this
	// fetches every epic in the workspace first and then again for the project.
	const epicsReady = !filterProject || projectsLoaded;
	useEffect(() => {
		if (!epicTypeId) {
			setEpics([]);
			return;
		}
		if (!epicsReady) return;
		(async () => {
			try {
				setEpics(
					await fetchAllIssues<Issue>(
						epicProjectId ? { typeId: epicTypeId, project: epicProjectId } : { typeId: epicTypeId },
						workspaceSlug
					)
				);
			} catch {
				// non-fatal — epic dropdown just won't populate
			}
		})();
	}, [workspaceSlug, epicTypeId, epicProjectId, epicsReady]);

	return {
		statuses,
		projects,
		projectsLoaded,
		taskTypes,
		taskTypesLoaded,
		epics,
		...sprintLookups,
	};
}
