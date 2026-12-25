import { useEffect, useState } from "preact/hooks";
import { apiFetch } from "../utils/api-client";
import { resolveWorkspaceSlug } from "../utils/workspace";
import ProjectList from "./ProjectList";
import RequestAccessPanel from "./RequestAccessPanel";
import { Button } from "./ui/Button";
import { FormError } from "./ui/FormError";
import { Loading } from "./ui/Loading";
import { PageHeader } from "./ui/PageHeader";

interface MeResponse {
	user: { id: string; email: string; name: string };
	workspaces: Array<{ id: string; name: string; slug: string; role: string }>;
	currentWorkspace?: {
		id: string;
		name: string;
		slug: string;
		role: string | null;
	} | null;
}

export default function WorkspaceHome({ workspaceSlug }: { workspaceSlug?: string }) {
	const [me, setMe] = useState<MeResponse | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setError(null);
		apiFetch<MeResponse>("/auth/me", {
			workspaceSlug: resolveWorkspaceSlug(workspaceSlug),
			on401: "throw",
		})
			.then((data) => {
				if (cancelled) return;
				setMe({ ...data, workspaces: data.workspaces ?? [] });
			})
			.catch((e) => {
				if (!cancelled) setError(String(e));
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [workspaceSlug, attempt]);

	if (loading && me === null) {
		return (
			<>
				<PageHeader title="Projects" />
				<Loading text="Loading your workspaces…" />
			</>
		);
	}

	if (error) {
		return (
			<>
				<PageHeader title="Projects" />
				<FormError class="mb-3">Failed to load your workspaces: {error}</FormError>
				<Button variant="outline" onClick={() => setAttempt((n) => n + 1)}>
					Try again
				</Button>
			</>
		);
	}

	const workspaces = me?.workspaces ?? [];
	const currentWorkspace = me?.currentWorkspace ?? null;
	const notMemberOfCurrentWorkspace = currentWorkspace !== null && currentWorkspace.role == null;
	if (workspaces.length === 0 || notMemberOfCurrentWorkspace) {
		return (
			<>
				<PageHeader
					title="Request workspace access"
					description="You’re signed in but not a member of this workspace yet. Ask an owner to add you."
				/>
				<RequestAccessPanel workspaceSlug={currentWorkspace?.slug ?? workspaceSlug} />
			</>
		);
	}

	return (
		<>
			<PageHeader title="Projects" />
			<ProjectList workspaceSlug={workspaceSlug} />
		</>
	);
}
