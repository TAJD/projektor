import { useCallback, useEffect, useState } from "preact/hooks";
import { apiFetch } from "../utils/api-client";

export interface ProjectTag {
	id: string;
	name: string;
	color: string;
	usageCount: number;
}

export function useProjectTags(projectId: string | null | undefined, workspaceSlug?: string) {
	const [tags, setTags] = useState<ProjectTag[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [version, setVersion] = useState(0);

	useEffect(() => {
		setTags(null);
		setError(null);
		if (!projectId) return;
		let cancelled = false;
		apiFetch<{ items: ProjectTag[] }>(`/api/projects/${encodeURIComponent(projectId)}/tags`, {
			workspaceSlug,
		})
			.then((res) => {
				if (!cancelled) setTags(Array.isArray(res?.items) ? res.items : []);
			})
			.catch((e: unknown) => {
				if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load tags");
			});
		return () => {
			cancelled = true;
		};
	}, [projectId, workspaceSlug, version]);

	const reload = useCallback(() => setVersion((v) => v + 1), []);
	return { tags, error, reload };
}
