import { useCallback, useEffect, useState } from "preact/hooks";
import { t } from "../i18n";
import { ApiError, apiFetch } from "../utils/api-client";
import { PUBLIC_VIEWER_EMAIL } from "../utils/public-viewer";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { type AccessSource, sourcesText } from "./AccessSources";
import { Button } from "./ui/Button";
import { ConfirmDialog } from "./ui/ConfirmDialog";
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

interface Person {
	userId: string;
	email: string;
	name: string;
	role: string;
	workspaceRole: string;
	everyProject: boolean;
	sources: AccessSource[];
}

interface AccessResponse {
	grants?: Grant[];
	people?: Person[];
}

interface Member {
	id: string;
	email: string;
	name: string;
}

const GRANT_ROLES: GrantRole[] = ["viewer", "member", "admin"];
const HEADING_CLASS = "subsection-title m-0 mb-2";
// Stacked on phones so a long name or email can never run under the role select
// and Remove button; the single-line layout returns from `sm` up.
const ROW_CLASS =
	"flex flex-col gap-2 py-2 sm:flex-row sm:items-start sm:justify-between sm:gap-2 sm:py-1";

function errorText(e: unknown): string {
	if (e instanceof ApiError && e.detail && e.detail !== String(e.status)) return e.detail;
	return e instanceof Error ? e.message : String(e);
}

type PendingAction =
	| { kind: "remove"; userId: string; label: string; self: boolean }
	| { kind: "role"; userId: string; label: string; role: GrantRole; self: boolean };

function pendingTitle(action: PendingAction): string {
	if (action.kind === "remove") {
		return action.self ? t("projects.access.removeSelfTitle") : t("projects.access.removeTitle");
	}
	return action.self
		? t("projects.access.changeSelfRoleTitle")
		: t("projects.access.changeRoleTitle");
}

function pendingConfirmLabel(action: PendingAction): string {
	return action.kind === "remove"
		? t("projects.access.confirmRemove")
		: t("projects.access.confirmChangeRole", { role: action.role });
}

function Everyone({ people }: Readonly<{ people: Person[] }>) {
	return (
		<div class="mt-4">
			<h4 class="m-0 mb-1 text-xs font-semibold text-text-muted">
				{t("projects.access.everyoneHeading")}
			</h4>
			<ul class="list-none m-0 p-0" aria-label={t("projects.access.everyoneHeading")}>
				{people.map((p) => (
					<li key={p.userId} class="py-1 [overflow-wrap:anywhere]">
						<span class="block text-ui text-text-base">
							{p.name || p.email}: {p.role}
						</span>
						<span class="block text-xs text-text-muted">
							{p.everyProject
								? t("projects.access.workspaceRole", { role: p.workspaceRole })
								: sourcesText(p.sources)}
						</span>
					</li>
				))}
			</ul>
		</div>
	);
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
	const [people, setPeople] = useState<Person[]>([]);
	const [members, setMembers] = useState<Member[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [currentUserId, setCurrentUserId] = useState<string | null>(null);
	const [pending, setPending] = useState<PendingAction | null>(null);
	const [selectedUserId, setSelectedUserId] = useState("");
	const [selectedRole, setSelectedRole] = useState<GrantRole>("member");
	const [attempt, setAttempt] = useState(0);

	const accessPath = `/api/projects/${encodeURIComponent(projectId)}/access`;

	const applyAccess = useCallback((data: AccessResponse) => {
		setGrants(Array.isArray(data?.grants) ? data.grants : []);
		setPeople(Array.isArray(data?.people) ? data.people : []);
	}, []);

	const reloadGrants = useCallback(async () => {
		applyAccess(await apiFetch<AccessResponse>(accessPath, { workspaceSlug }));
	}, [accessPath, workspaceSlug, applyAccess]);

	useEffect(() => {
		let cancelled = false;
		setStatus("loading");
		setError(null);
		setActionError(null);
		apiFetch<AccessResponse>(accessPath, { workspaceSlug })
			.then(async (access) => {
				if (cancelled) return;
				applyAccess(access);
				const ws = encodeURIComponent(resolveWorkspaceSlug(workspaceSlug));
				const [workspace, me] = await Promise.all([
					apiFetch<{ members?: Member[] }>(`/api/workspaces/${ws}`, { workspaceSlug }),
					apiFetch<{ user?: { id?: string } }>("/auth/me", { workspaceSlug }).catch(() => null),
				]);
				if (cancelled) return;
				const list = Array.isArray(workspace?.members) ? workspace.members : [];
				setMembers(
					list
						// The shared anonymous identity can never hold a direct grant; publishing
						// happens through the Public viewers group on the Groups screen.
						.filter((m) => m.email !== PUBLIC_VIEWER_EMAIL)
						.map((m) => ({ id: m.id, email: m.email, name: m.name }))
						.sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email))
				);
				setCurrentUserId(typeof me?.user?.id === "string" ? me.user.id : null);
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
	}, [accessPath, workspaceSlug, attempt, applyAccess]);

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

	function requestRoleChange(grant: Grant, role: GrantRole) {
		if (grant.role === role) return;
		const label = grant.name || grant.email;
		const self = currentUserId === grant.userId;
		if (self || currentUserId === null) {
			setPending({ kind: "role", userId: grant.userId, label, role, self });
			return;
		}
		changeRole(grant.userId, role);
	}

	function requestRemoveAccess(grant: Grant) {
		const label = grant.name || grant.email;
		const self = currentUserId === grant.userId;
		if (self || currentUserId === null) {
			setPending({ kind: "remove", userId: grant.userId, label, self });
			return;
		}
		removeAccess(grant.userId);
	}

	function confirmPending() {
		if (!pending) return;
		const action = pending;
		setPending(null);
		if (action.kind === "remove") removeAccess(action.userId);
		else changeRole(action.userId, action.role);
	}

	return (
		<section class="mt-6" aria-labelledby="project-access-heading">
			<h3 id="project-access-heading" class={HEADING_CLASS}>
				{t("projects.access.heading")}
			</h3>
			{status === "loading" && (
				<Loading text={t("projects.access.loading")} class="m-0 text-sm text-text-muted" />
			)}
			{status === "forbidden" && (
				<p class="m-0 text-xs text-text-muted">{t("projects.access.forbidden")}</p>
			)}
			{status === "error" && (
				<div class="flex items-center gap-2 mb-2 flex-wrap">
					<FormError class="m-0">
						{error
							? t("projects.access.loadFailedDetail", { error })
							: t("projects.access.loadFailed")}
					</FormError>
					<Button type="button" variant="outline" onClick={() => setAttempt((a) => a + 1)}>
						{t("common.retry")}
					</Button>
				</div>
			)}
			{status === "admin" && (
				<>
					<p class="m-0 mb-2 text-xs text-text-muted">{t("projects.access.description")}</p>
					{grants.length === 0 ? (
						<EmptyState compact title={t("projects.access.empty")} />
					) : (
						<ul class="list-none m-0 p-0">
							{grants.map((grant) => {
								const label = grant.name || grant.email;
								return (
									<li key={grant.userId} class={ROW_CLASS}>
										<span class="min-w-0 [overflow-wrap:anywhere]">
											<span class="block text-ui text-text-base">{label}</span>
											<span class="block text-xs text-text-muted">{grant.email}</span>
										</span>
										<span class="flex items-center gap-2 shrink-0">
											<select
												class="select-native"
												aria-label={t("projects.access.roleFor", { name: label })}
												value={grant.role}
												disabled={busy}
												onChange={(e) =>
													requestRoleChange(
														grant,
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
												aria-label={t("projects.access.removeFor", { name: label })}
												onClick={() => requestRemoveAccess(grant)}
											>
												{t("common.remove")}
											</Button>
										</span>
									</li>
								);
							})}
						</ul>
					)}
					<div class="mt-4 flex flex-col gap-2">
						<span class="text-xs font-semibold text-text-muted">
							{t("projects.access.addHeading")}
						</span>
						<div class="flex items-center gap-2 flex-wrap">
							<select
								class="select-native flex-1 min-w-[12rem]"
								aria-label={t("projects.access.memberToAdd")}
								value={selectedValue}
								disabled={busy}
								onChange={(e) => setSelectedUserId((e.target as HTMLSelectElement).value)}
							>
								<option value="">{t("projects.access.chooseMember")}</option>
								{addable.map((member) => (
									<option key={member.id} value={member.id}>
										{member.name || member.email} ({member.email})
									</option>
								))}
							</select>
							<select
								class="select-native"
								aria-label={t("projects.access.roleForNewMember")}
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
								{t("projects.access.add")}
							</Button>
						</div>
						{addable.length === 0 && (
							<p class="m-0 text-xs text-text-muted">{t("projects.access.allGranted")}</p>
						)}
					</div>
					{actionError && <FormError class="m-0 mt-2">{actionError}</FormError>}
					<Everyone people={people} />
				</>
			)}
			{pending && (
				<ConfirmDialog
					open
					title={pendingTitle(pending)}
					confirmLabel={pendingConfirmLabel(pending)}
					busy={busy}
					onConfirm={confirmPending}
					onCancel={() => setPending(null)}
				>
					{pending.kind === "remove" ? (
						pending.self ? (
							<p class="m-0 text-sm text-text-base">{t("projects.access.removeSelfWarning")}</p>
						) : (
							<p class="m-0 text-sm text-text-base">
								{t("projects.access.removePrompt", { name: pending.label })}
							</p>
						)
					) : pending.self ? (
						<p class="m-0 text-sm text-text-base">
							{t("projects.access.roleSelfWarning", { role: pending.role })}
						</p>
					) : (
						<p class="m-0 text-sm text-text-base">
							{t("projects.access.rolePrompt", {
								name: pending.label,
								role: pending.role,
							})}
						</p>
					)}
				</ConfirmDialog>
			)}
		</section>
	);
}
