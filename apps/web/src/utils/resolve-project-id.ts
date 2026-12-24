import { messageRef, type UiError } from "../i18n";
import { apiFetch, PROJECTS_PATH } from "./api-client";
import { compareLocale } from "./locale-text";

export interface ProjectIdCandidate {
	id: string;
	name?: string;
}

export interface ResolveProjectIdResult<T extends ProjectIdCandidate> {
	project: T | null;
	projects: T[];
	error: UiError | null;
}

export function readUrlProjectId(): string | null {
	if (typeof window === "undefined") return null;
	const params = new URLSearchParams(window.location.search);
	return params.get("projectId") || params.get("id");
}

export function persistProjectId(id: string, updateUrl = true): void {
	if (!updateUrl) return;
	const params = new URLSearchParams(window.location.search);
	if (params.get("projectId") !== id) {
		params.set("projectId", id);
		history.replaceState(history.state, "", `?${params.toString()}`);
	}
}

/** The project list by name, for pickers and lookups. */
export async function fetchProjects<T extends ProjectIdCandidate>(
	workspaceSlug: string | undefined
): Promise<T[]> {
	const list = await apiFetch<T[]>(PROJECTS_PATH, { workspaceSlug });
	return Array.isArray(list)
		? [...list].sort((a, b) => compareLocale(a.name ?? "", b.name ?? ""))
		: [];
}

export function matchProjectId<T extends ProjectIdCandidate>(
	projects: readonly T[],
	urlHint: string | null,
	matches: (project: T, hint: string) => boolean = (p, hint) => p.id === hint,
	updateUrl = true
): { project: T | null; error: UiError | null } {
	if (urlHint) {
		const matched = projects.find((p) => matches(p, urlHint)) ?? null;
		if (matched) {
			persistProjectId(matched.id, updateUrl);
			return { project: matched, error: null };
		}
		return { project: null, error: messageRef("shared.projectNotFound") };
	}
	return { project: null, error: null };
}

export async function resolveProjectId<T extends ProjectIdCandidate>(
	workspaceSlug: string | undefined,
	urlHint: string | null = readUrlProjectId(),
	matches?: (project: T, hint: string) => boolean
): Promise<ResolveProjectIdResult<T>> {
	let projects: T[];
	try {
		projects = await fetchProjects<T>(workspaceSlug);
	} catch {
		return { project: null, projects: [], error: messageRef("shared.projectLoadFailed") };
	}

	const { project, error } = matchProjectId(projects, urlHint, matches);
	return { project, projects, error };
}
