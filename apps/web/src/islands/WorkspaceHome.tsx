import { useEffect, useState } from "preact/hooks";
import { t } from "../i18n";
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
				<PageHeader titleKey="pages.home.heading" />
				<Loading text={t("accessRequests.home.loading")} />
			</>
		);
	}

	if (error) {
		return (
			<>
				<PageHeader titleKey="pages.home.heading" />
				<FormError class="mb-3">{t("accessRequests.home.loadError", { error })}</FormError>
				<Button variant="outline" onClick={() => setAttempt((n) => n + 1)}>
					{t("accessRequests.home.tryAgain")}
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
				{/*
				 * The loading state's h1 hydrates with the "Projects" data-i18n key, and
				 * Preact skips prop diffing while hydrating, so the static translator would
				 * overwrite the new title from that stale key. A distinct key remounts the
				 * header once the request state is known.
				 */}
				<PageHeader
					key="access-request"
					titleKey="accessRequests.home.requestTitle"
					descriptionKey="accessRequests.home.requestDescription"
				/>
				<RequestAccessPanel workspaceSlug={currentWorkspace?.slug ?? workspaceSlug} />
			</>
		);
	}

	return (
		<>
			<PageHeader titleKey="pages.home.heading" />
			<ProjectList workspaceSlug={workspaceSlug} />
		</>
	);
}
