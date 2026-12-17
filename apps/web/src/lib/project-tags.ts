import { useCallback, useEffect, useState } from "preact/hooks";
import { apiFetch } from "../utils/api-client";

export const TAG_NAME_MAX = 50;
export const MAX_LABELS = 20;

export function foldTagName(name: string): string {
	return name.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

export function trimTagName(name: string): string {
	return name.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
}

export interface ProjectTag {
	id: string;
	name: string;
	color: string;
	usageCount: number;
}

export function useProjectTags(projectId: string | null | undefined, workspaceSlug?: string) {
	const [loaded, setLoaded] = useState<{ projectId: string; tags: ProjectTag[] } | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [version, setVersion] = useState(0);

	useEffect(() => {
		setError(null);
		if (!projectId) return;
		let cancelled = false;
		apiFetch<{ items: ProjectTag[] }>(`/api/projects/${encodeURIComponent(projectId)}/tags`, {
			workspaceSlug,
		})
			.then((res) => {
				if (!cancelled) setLoaded({ projectId, tags: Array.isArray(res?.items) ? res.items : [] });
			})
			.catch((e: unknown) => {
				if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load tags");
			});
		return () => {
			cancelled = true;
		};
	}, [projectId, workspaceSlug, version]);

	const reload = useCallback(() => setVersion((v) => v + 1), []);
	const tags = projectId && loaded?.projectId === projectId ? loaded.tags : null;
	return { tags, error, reload };
}
