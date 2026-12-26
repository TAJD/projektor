import { signal } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { messageRef, type UiError } from "../i18n";
import { apiFetch } from "../utils/api-client";
import {
	fetchProjects,
	matchProjectId,
	type ProjectIdCandidate,
	readUrlProjectId,
} from "../utils/resolve-project-id";

export interface ProjectSummary extends ProjectIdCandidate {
	key: string;
	name: string;
	slug: string | null;
	/** Optional display colour (hex or named); null = no colour. */
	color: string | null;
}

// Fired after a page rewrites its own URL, so the header can re-read it.
export const URL_CANONICALISED = "projektor:url-canonicalised";

export const currentProject = signal<ProjectSummary | null>(null);
export const projectsList = signal<ProjectSummary[]>([]);
export const projectError = signal<UiError | null>(null);
export const projectReady = signal(false);

let projectsPromise: Promise<ProjectSummary[]> | null = null;
const resolvedForHint = signal<string | null>(null);

function loadProjects(workspaceSlug: string | undefined): Promise<ProjectSummary[]> {
	if (projectsList.value.length > 0) return Promise.resolve(projectsList.value);
	if (!projectsPromise) {
		try {
			localStorage.removeItem("projektor-last-project-id");
		} catch {}
		projectsPromise = fetchProjects<ProjectSummary>(workspaceSlug).catch(() => {
			projectsPromise = null;
			throw new Error("Failed to load projects");
		});
	}
	return projectsPromise;
}

export async function ensureProjectResolved(
	workspaceSlug: string | undefined,
	urlHint: string | null = readUrlProjectId(),
	matches?: (project: ProjectSummary, hint: string) => boolean,
	updateUrl = true
): Promise<void> {
	if (!urlHint && currentProject.value) {
		projectReady.value = true;
		return;
	}

	try {
		const projects = await loadProjects(workspaceSlug);
		projectsList.value = projects;
		const { project, error } = matchProjectId(projects, urlHint, matches, updateUrl);
		currentProject.value = project;
		projectError.value = error;
	} catch {
		projectError.value = messageRef("shared.projectLoadFailed");
	}
	resolvedForHint.value = urlHint;
	projectReady.value = true;
}

const VIEW_REPEAT_MS = 5 * 60_000;
let lastView: { projectId: string; at: number } | null = null;

export function useRecordProjectView(
	workspaceSlug: string | undefined,
	projectId: string | null | undefined
): void {
	useEffect(() => {
		if (!projectId) return;
		if (lastView?.projectId === projectId && Date.now() - lastView.at < VIEW_REPEAT_MS) return;
		const view = { projectId, at: Date.now() };
		lastView = view;
		apiFetch(`/api/projects/${encodeURIComponent(projectId)}/view`, {
			method: "POST",
			workspaceSlug,
			on401: "throw",
		}).catch((e) => {
			if (lastView === view) lastView = null;
			console.warn("Couldn't record the project view", e);
		});
	}, [workspaceSlug, projectId]);
}

function projectMatchesHint(project: ProjectSummary, hint: string): boolean {
	return project.id === hint || project.key === hint || project.slug === hint;
}

export function resolvedProjectId(
	urlHint: string | null = readUrlProjectId()
): string | null | undefined {
	if (!projectReady.value) return undefined;
	const project = currentProject.value;
	if (project && urlHint && !projectMatchesHint(project, urlHint)) return undefined;
	if (!project && urlHint !== resolvedForHint.value) return undefined;
	return project?.id ?? null;
}

export function resolvedProjectError(urlHint: string | null = readUrlProjectId()): UiError | null {
	return urlHint === resolvedForHint.value ? projectError.value : null;
}

export function redirectToProjectPicker(): void {
	window.location.replace("/");
}

export function useProjectPickerRedirect(projectId: string | null | undefined): boolean {
	const redirecting = projectId === null && !projectError.value;
	useEffect(() => {
		if (redirecting) redirectToProjectPicker();
	}, [redirecting]);
	return redirecting;
}

export function __resetProjectStoreForTests(): void {
	currentProject.value = null;
	projectsList.value = [];
	projectError.value = null;
	projectReady.value = false;
	projectsPromise = null;
	resolvedForHint.value = null;
	lastView = null;
}

export function useCurrentProject(
	workspaceSlug: string | undefined,
	urlHint: string | null = readUrlProjectId(),
	matches?: (project: ProjectSummary, hint: string) => boolean
) {
	useEffect(() => {
		ensureProjectResolved(workspaceSlug, urlHint, matches);
	}, [workspaceSlug, urlHint]);

	return {
		project: currentProject.value,
		projects: projectsList.value,
		error: projectError.value,
		ready: projectReady.value,
	};
}
