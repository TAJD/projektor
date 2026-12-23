import { useCallback, useEffect, useState } from "preact/hooks";
import { ApiError, apiFetch } from "../utils/api-client";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { FormError } from "./ui/FormError";
import { Loading } from "./ui/Loading";

type GrantRole = "viewer" | "member" | "admin";

interface Grant {
	userId: string;
	email: string;
	name: string;
	role: GrantRole;
}

interface Member {
	id: string;
	email: string;
	name: string;
}

const GRANT_ROLES: GrantRole[] = ["viewer", "member", "admin"];
const HEADING_CLASS = "subsection-title m-0 mb-2";
const ROW_CLASS = "flex items-start gap-2 justify-between py-1";

function errorText(e: unknown): string {
	if (e instanceof ApiError && e.detail && e.detail !== String(e.status)) return e.detail;
	return e instanceof Error ? e.message : String(e);
}

/**
 * Direct project access grants, managed by a project admin (or a workspace
 * owner/admin). Workspace-wide group grants stay on the Groups settings screen.
 */
export default function ProjectAccess({
	projectId,
	workspaceSlug,
}: Readonly<{ projectId: string; workspaceSlug?: string }>) {
	const [status, setStatus] = useState<"loading" | "admin" | "forbidden" | "error">("loading");
	const [grants, setGrants] = useState<Grant[]>([]);
	const [members, setMembers] = useState<Member[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [selectedUserId, setSelectedUserId] = useState("");
	const [selectedRole, setSelectedRole] = useState<GrantRole>("member");
	const [attempt, setAttempt] = useState(0);

	const accessPath = `/api/projects/${encodeURIComponent(projectId)}/access`;

	const reloadGrants = useCallback(async () => {
		const data = await apiFetch<{ grants?: Grant[] }>(accessPath, { workspaceSlug });
		setGrants(Array.isArray(data?.grants) ? data.grants : []);
	}, [accessPath, workspaceSlug]);

	useEffect(() => {
		let cancelled = false;
		setStatus("loading");
		setError(null);
		setActionError(null);
		apiFetch<{ grants?: Grant[] }>(accessPath, { workspaceSlug })
			.then(async (access) => {
				if (cancelled) return;
				setGrants(Array.isArray(access?.grants) ? access.grants : []);
				const ws = encodeURIComponent(resolveWorkspaceSlug(workspaceSlug));
				const workspace = await apiFetch<{ members?: Member[] }>(`/api/workspaces/${ws}`, {
					workspaceSlug,
				});
				if (cancelled) return;
				const list = Array.isArray(workspace?.members) ? workspace.members : [];
				setMembers(
					list
						.map((m) => ({ id: m.id, email: m.email, name: m.name }))
						.sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email))
				);
				setStatus("admin");
			})
			.catch((e) => {
				if (cancelled) return;
				if (e instanceof ApiError && e.status === 403) {
					setStatus("forbidden");
					return;
				}
				setError(errorText(e));
				setStatus("error");
			});
		return () => {
			cancelled = true;
		};
	}, [accessPath, workspaceSlug, attempt]);

	const grantedIds = new Set(grants.map((g) => g.userId));
	const addable = members.filter((m) => !grantedIds.has(m.id));
	const selectedValue = addable.some((m) => m.id === selectedUserId) ? selectedUserId : "";

	async function mutate(fn: () => Promise<unknown>, onDone?: () => void) {
		if (busy) return;
		setBusy(true);
		setActionError(null);
		try {
			await fn();
			await reloadGrants();
			onDone?.();
		} catch (e) {
			if (e instanceof ApiError && e.status === 403) setStatus("forbidden");
			else setActionError(errorText(e));
		} finally {
			setBusy(false);
		}
	}

	function addAccess() {
		if (!selectedValue) return;
		void mutate(
			() =>
				apiFetch(`${accessPath}/${encodeURIComponent(selectedValue)}`, {
					method: "PUT",
					workspaceSlug,
					body: { role: selectedRole },
				}),
			() => setSelectedUserId("")
		);
	}

	function changeRole(userId: string, role: GrantRole) {
		void mutate(() =>
			apiFetch(`${accessPath}/${encodeURIComponent(userId)}`, {
				method: "PUT",
				workspaceSlug,
				body: { role },
			})
		);
	}

	function removeAccess(userId: string) {
		void mutate(() =>
			apiFetch(`${accessPath}/${encodeURIComponent(userId)}`, {
				method: "DELETE",
				workspaceSlug,
			})
		);
	}

	return (
		<section class="mt-6" aria-labelledby="project-access-heading">
			<h3 id="project-access-heading" class={HEADING_CLASS}>
				Access
			</h3>
			{status === "loading" && (
				<Loading text="Loading access…" class="m-0 text-sm text-text-muted" />
			)}
			{status === "forbidden" && (
				<p class="m-0 text-xs text-text-muted">Only project admins can manage access.</p>
			)}
			{status === "error" && (
				<div class="flex items-center gap-2 mb-2 flex-wrap">
					<FormError class="m-0">
						Couldn't load project access{error ? `: ${error}` : ""}.
					</FormError>
					<Button type="button" variant="outline" onClick={() => setAttempt((a) => a + 1)}>
						Retry
					</Button>
				</div>
			)}
			{status === "admin" && (
				<>
					<p class="m-0 mb-2 text-xs text-text-muted">
						Direct grants on this project. Group grants are managed by workspace admins.
					</p>
					{grants.length === 0 ? (
						<EmptyState compact title="No direct access grants yet." />
					) : (
						<ul class="list-none m-0 p-0">
							{grants.map((grant) => {
								const label = grant.name || grant.email;
								return (
									<li key={grant.userId} class={ROW_CLASS}>
										<span class="min-w-0">
											<span class="block text-ui text-text-base">{label}</span>
											<span class="block text-xs text-text-muted">{grant.email}</span>
										</span>
										<span class="flex items-center gap-2">
											<select
												class="select-native"
												aria-label={`Role for ${label}`}
												value={grant.role}
												disabled={busy}
												onChange={(e) =>
													changeRole(
														grant.userId,
														(e.target as HTMLSelectElement).value as GrantRole
													)
												}
											>
												{GRANT_ROLES.map((role) => (
													<option key={role} value={role}>
														{role}
													</option>
												))}
											</select>
											<Button
												type="button"
												variant="danger"
												size="sm"
												disabled={busy}
												aria-label={`Remove access for ${label}`}
												onClick={() => removeAccess(grant.userId)}
											>
												Remove
											</Button>
										</span>
									</li>
								);
							})}
						</ul>
					)}
					<div class="mt-4 flex flex-col gap-2">
						<span class="text-xs font-semibold text-text-muted">Add project access</span>
						<div class="flex items-center gap-2 flex-wrap">
							<select
								class="select-native flex-1 min-w-[12rem]"
								aria-label="Member to add"
								value={selectedValue}
								disabled={busy}
								onChange={(e) => setSelectedUserId((e.target as HTMLSelectElement).value)}
							>
								<option value="">Choose a workspace member…</option>
								{addable.map((member) => (
									<option key={member.id} value={member.id}>
										{member.name || member.email} ({member.email})
									</option>
								))}
							</select>
							<select
								class="select-native"
								aria-label="Role for new member"
								value={selectedRole}
								disabled={busy}
								onChange={(e) =>
									setSelectedRole((e.target as HTMLSelectElement).value as GrantRole)
								}
							>
								{GRANT_ROLES.map((role) => (
									<option key={role} value={role}>
										{role}
									</option>
								))}
							</select>
							<Button
								type="button"
								variant="primary"
								disabled={busy || !selectedValue}
								onClick={addAccess}
							>
								Add access
							</Button>
						</div>
						{addable.length === 0 && (
							<p class="m-0 text-xs text-text-muted">
								Every workspace member already has a direct grant.
							</p>
						)}
					</div>
					{actionError && <FormError class="m-0 mt-2">{actionError}</FormError>}
				</>
			)}
		</section>
	);
}
