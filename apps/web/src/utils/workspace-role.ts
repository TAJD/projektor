import { useEffect, useState } from "preact/hooks";
import { apiFetch } from "./api-client";
import { resolveWorkspaceSlug } from "./workspace";

export function useIsWorkspaceAdmin(workspaceSlug?: string): boolean | null {
	const [isAdmin, setIsAdmin] = useState<boolean | null>(null);

	useEffect(() => {
		const slug = resolveWorkspaceSlug(workspaceSlug);
		if (!slug) {
			setIsAdmin(false);
			return;
		}
		let cancelled = false;
		apiFetch<{ currentUserRole?: string }>(`/api/workspaces/${slug}`, { workspaceSlug: slug })
			.then((ws) => {
				const role = ws?.currentUserRole;
				if (!cancelled) setIsAdmin(role === "owner" || role === "admin");
			})
			.catch(() => {
				if (!cancelled) setIsAdmin(false);
			});
		return () => {
			cancelled = true;
		};
	}, [workspaceSlug]);

	return isAdmin;
}
