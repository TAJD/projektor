import { useEffect, useState } from "preact/hooks";
import { apiFetch } from "./api-client";
import { resolveWorkspaceSlug } from "./workspace";

/** Whether the signed-in person administers the deployment, whatever workspaces they're in. */
export function useIsDeploymentAdmin(workspaceSlug?: string): boolean {
	const [isAdmin, setIsAdmin] = useState(false);

	useEffect(() => {
		let cancelled = false;
		apiFetch<{ deploymentAdmin?: boolean }>("/auth/me", {
			workspaceSlug: resolveWorkspaceSlug(workspaceSlug) ?? undefined,
			on401: "throw",
		})
			.then((me) => {
				if (!cancelled) setIsAdmin(me?.deploymentAdmin === true);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [workspaceSlug]);

	return isAdmin;
}
