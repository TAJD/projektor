import type { Dispatch, StateUpdater } from "preact/hooks";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../i18n";
import { suppressLiveEcho } from "../../lib/live";
import { foldTagName, useProjectTags } from "../../lib/project-tags";
import { ApiOfflineError, apiFetch } from "../../utils/api-client";
import { resolveWorkspaceSlug } from "../../utils/workspace";
import { type Issue, type TaskStatus, topRank } from "../board-utils";
import { buildCreateIssuePayload, buildOptimisticIssue } from "../IssueList-helpers";
import type { Member, SprintOption } from "../issue-detail-helpers";
import type { ProjectMeta } from "./types";

interface Params {
	workspaceSlug?: string;
	filterProject: string;
	activeSprint?: { id: string; projectId: string } | null;
	projects: ProjectMeta[];
	statuses: TaskStatus[];
	taskTypes: Array<{ id: string; key: string; name: string }>;
	setIssues: Dispatch<StateUpdater<Issue[]>>;
}

/** Owns the "New issue" modal's form state and submit flow, isolated from the parent list. */
export function useCreateIssueModal({
	workspaceSlug,
	filterProject,
	activeSprint = null,
	projects,
	statuses,
	taskTypes,
	setIssues,
}: Params) {
	const [showCreateModal, setShowCreateModal] = useState(false);
	const [createTitle, setCreateTitle] = useState("");
	const [createBody, setCreateBody] = useState("");
	const [createPriority, setCreatePriority] = useState("medium");
	const [createStatusId, setCreateStatusId] = useState("");
	const [createProjectId, setCreateProjectId] = useState("");
	const [createTypeId, setCreateTypeId] = useState("");
	const [createAssigneeIds, setCreateAssigneeIds] = useState<string[]>([]);
	const [createSprintId, setCreateSprintId] = useState("");
	const [createTags, setCreateTags] = useState<string[]>([]);
	const { tags: projectTags, error: projectTagsError } = useProjectTags(
		createProjectId,
		workspaceSlug
	);
	const carriedTags = useRef<string[] | null>(null);
	const [members, setMembers] = useState<Member[]>([]);
	const [sprints, setSprints] = useState<SprintOption[]>([]);
	const [submittingCreate, setSubmittingCreate] = useState(false);
	const [createError, setCreateError] = useState<string | null>(null);

	// Workspace members feed the Assignee field — same source as IssueDetail's
	// assignee dropdown (GET /api/workspaces/:slug). No slug, no fetch; a failed
	// fetch leaves the list empty and the field hidden, never an error.
	useEffect(() => {
		const slug = resolveWorkspaceSlug(workspaceSlug);
		if (!slug) return;
		(async () => {
			try {
				const data = await apiFetch<{ members: Member[] }>(`/api/workspaces/${slug}`, {
					workspaceSlug: slug,
				});
				if (Array.isArray(data?.members)) setMembers(data.members);
			} catch {
				// non-fatal — the Assignee field simply stays hidden
			}
		})();
	}, [workspaceSlug]);

	// The selected project's sprints feed the Sprint field — same source as
	// IssueDetail's sprint dropdown (GET /api/sprints?projectId=…). Reloads when
	// the project changes; a failed fetch leaves the field hidden, never an error.
	useEffect(() => {
		setSprints([]);
		if (!createProjectId) return;
		let cancelled = false;
		(async () => {
			try {
				const data = await apiFetch<{ items: SprintOption[] }>(
					`/api/sprints?projectId=${encodeURIComponent(createProjectId)}`,
					{ workspaceSlug }
				);
				if (!cancelled && Array.isArray(data?.items)) setSprints(data.items);
			} catch {
				// non-fatal — the Sprint field simply stays hidden
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [workspaceSlug, createProjectId]);

	useEffect(() => {
		const carried = carriedTags.current;
		if (!carried || !(projectTags || projectTagsError)) return;
		carriedTags.current = null;
		const kept = carried.flatMap((name) => {
			const tag = projectTags?.find((entry) => foldTagName(entry.name) === foldTagName(name));
			return tag ? [tag.name] : [];
		});
		if (kept.length === 0) return;
		setCreateTags((prev) => [
			...kept,
			...prev.filter((name) => !kept.some((k) => foldTagName(k) === foldTagName(name))),
		]);
	}, [projectTags, projectTagsError]);

	// Escape closes the create modal
	useEffect(() => {
		if (!showCreateModal) return;
		const handler = (e: KeyboardEvent) => {
			if (e.key === "Escape" && !e.defaultPrevented) setShowCreateModal(false);
		};
		window.addEventListener("keydown", handler);
		return () => window.removeEventListener("keydown", handler);
	}, [showCreateModal]);

	function changeCreateProject(projectId: string) {
		if (projectId !== createProjectId) {
			carriedTags.current = [...(carriedTags.current ?? []), ...createTags];
			setCreateTags([]);
		}
		setCreateProjectId(projectId);
		setCreateSprintId("");
	}

	function openCreateModal() {
		const filterProjectId = filterProject
			? projects.find((p) => p.key === filterProject)?.id
			: undefined;
		setCreateProjectId(activeSprint?.projectId ?? filterProjectId ?? projects[0]?.id ?? "");
		setCreateTitle("");
		setCreateBody("");
		setCreatePriority("medium");
		setCreateStatusId("");
		setCreateTypeId("");
		setCreateAssigneeIds([]);
		setCreateSprintId(activeSprint?.id ?? "");
		setCreateTags([]);
		carriedTags.current = null;
		setCreateError(null);
		setShowCreateModal(true);
	}

	async function submitCreate(e: Event) {
		e.preventDefault();
		if (!createTitle.trim() || !createProjectId) return;
		setSubmittingCreate(true);
		setCreateError(null);
		const createInput = {
			createProjectId,
			createTitle,
			createBody,
			createPriority,
			createStatusId,
			createTypeId,
			createAssigneeIds,
			createSprintId,
			createTags,
		};
		// The optimistic card below is this tab's own issue; ignore the hub's echo until
		// the response's id can identify it (a matching title/project covers the race
		// where the broadcast wins over the HTTP response).
		const expectedTitle = createTitle.trim();
		let createdId: string | null = null;
		const releaseEcho = suppressLiveEcho((event) => {
			if (event.type !== "issue.created" || event.projectId !== createProjectId) return false;
			const data = event.data as { id?: unknown; title?: unknown } | null;
			if (createdId && data?.id === createdId) return true;
			return data?.title === expectedTitle;
		});
		try {
			const created = await apiFetch<{ id: string; number: number; rank?: string }>("/api/issues", {
				method: "POST",
				workspaceSlug,
				body: buildCreateIssuePayload(createInput),
			});
			createdId = created.id;

			const newIssue = buildOptimisticIssue(created, createInput, {
				projects,
				statuses,
				taskTypes,
				members,
			});
			setIssues((prev) => [{ ...newIssue, rank: created.rank ?? topRank(prev) }, ...prev]);
			setShowCreateModal(false);
		} catch (err) {
			releaseEcho();
			setCreateError(
				err instanceof ApiOfflineError
					? t("issues.create.offline")
					: t("issues.create.failed", { error: String(err) })
			);
		} finally {
			setSubmittingCreate(false);
		}
	}

	return {
		showCreateModal,
		setShowCreateModal,
		createTitle,
		setCreateTitle,
		createBody,
		setCreateBody,
		createPriority,
		setCreatePriority,
		createStatusId,
		setCreateStatusId,
		createProjectId,
		setCreateProjectId: changeCreateProject,
		createTypeId,
		setCreateTypeId,
		createAssigneeIds,
		setCreateAssigneeIds,
		createSprintId,
		setCreateSprintId,
		createTags,
		setCreateTags,
		projectTags,
		members,
		sprints,
		submittingCreate,
		createError,
		openCreateModal,
		submitCreate,
	};
}
