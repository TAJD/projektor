import { useEffect, useState } from "preact/hooks";
import { apiFetch } from "./api-client";
import { resolveWorkspaceSlug } from "./workspace";

/** False until the API confirms the caller can write to the project, so no dead controls show. */
export function useCanWriteProject(
	projectId: string | null | undefined,
	workspaceSlug: string | undefined
): boolean {
	const [writableId, setWritableId] = useState<string | null>(null);

	useEffect(() => {
		if (!projectId) return;
		let cancelled = false;
		const ws = encodeURIComponent(resolveWorkspaceSlug(workspaceSlug));
		apiFetch<Array<{ id: string }>>(
			`/api/workspaces/${ws}/projects?writable=true&includeArchived=true`,
			{ workspaceSlug }
		)
			.then((rows) => {
				if (cancelled) return;
				const found = Array.isArray(rows) && rows.some((p) => p.id === projectId);
				setWritableId(found ? projectId : null);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [projectId, workspaceSlug]);

	return !!projectId && writableId === projectId;
}
