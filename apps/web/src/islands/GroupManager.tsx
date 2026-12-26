import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { messageRef, renderUiError, t, type UiError } from "../i18n";
import {
	ACCESS_REQUEST_ADMIN_ROLES,
	ACCESS_REQUEST_ROLES,
	type AccessRequestPage,
	type AccessRequestRole,
	type AccessRequestRow,
	announceAccessRequestsChanged,
	describeOwnerError,
	listAccessRequestsPath,
	requestDisplayName,
} from "../utils/access-requests";
import { ApiError, apiFetch } from "../utils/api-client";
import { resolveWorkspaceSlug } from "../utils/workspace";
import AccessRequestsPanel, { type AccessRequestBusy } from "./AccessRequestsPanel";
import type { ProjectLookup as ProjectLite } from "./board-utils";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { Field } from "./ui/Field";
import { FormError } from "./ui/FormError";
import { Input } from "./ui/Input";
import { Loading } from "./ui/Loading";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "./ui/Table";

type GrantRole = "viewer" | "member" | "admin";

interface GroupSummary {
	id: string;
	name: string;
	description: string | null;
	memberCount: number;
	grantCount: number;
}

interface GroupMemberRow {
	userId: string;
	email: string;
	name: string;
}

interface GroupGrantRow {
	projectId: string;
	projectName: string;
	projectKey: string;
	role: GrantRole;
}

interface GroupDetail extends GroupSummary {
	members: GroupMemberRow[];
	grants: GroupGrantRow[];
}

interface WsMember {
	id: string;
	email: string;
	name: string;
	role: string;
	canCreateProjects?: boolean;
}

interface MemberGroupsRow {
	userId: string;
	groups: Array<{ id: string; name: string }>;
}

interface Props {
	workspaceSlug?: string;
}

const GRANT_ROLES: GrantRole[] = ["viewer", "member", "admin"];

const SELECT = "select-native";
const CARD = "border border-border rounded-lg bg-surface p-4 mb-4";
const INFO =
	"flex items-center gap-2 border border-border rounded-lg bg-bg px-4 py-3 mb-4 text-ui text-text-base";
const ROLE_TAG = "badge-pill font-semibold bg-accent text-on-accent uppercase tracking-wide";
const CHIP = "mr-1 mb-1 badge-pill bg-bg border border-border text-text-base";
const H2 = "section-title m-0 mb-3";
const TAB_LIST = "flex gap-1 border-b border-border mb-4";
const tabBtnClass = (active: boolean) =>
	"px-4 py-2 text-ui font-semibold border-b-2 -mb-px bg-transparent cursor-pointer " +
	(active
		? "border-accent text-text-base"
		: "border-transparent text-text-muted hover:text-text-base");

type TabId = "members" | "groups" | "requests";

function tabLabel(id: TabId): string {
	switch (id) {
		case "members":
			return t("settings.groups.tab.members");
		case "groups":
			return t("settings.groups.tab.groups");
		case "requests":
			return t("settings.groups.tab.requests");
	}
}

function isForbidden(e: unknown): boolean {
	return String(e).includes(": 403");
}

// ---------------------------------------------------------------------------
// data loading
// ---------------------------------------------------------------------------

interface Loaded {
	groups: GroupSummary[];
	members: WsMember[];
	memberGroups: MemberGroupsRow[];
	projects: ProjectLite[];
	role: string;
	isAdmin: boolean;
	isOwner: boolean;
	accessRequests: AccessRequestRow[];
	accessRequestsNextCursor: string | null;
	accessRequestsError: UiError | null;
}

interface ReviewAccessRequests {
	items: AccessRequestRow[];
	nextCursor: string | null;
	error: UiError | null;
}

async function loadReviewAccessRequests(slug: string): Promise<ReviewAccessRequests> {
	try {
		const page = await apiFetch<AccessRequestPage>(listAccessRequestsPath(slug), {
			workspaceSlug: slug,
		});
		return {
			items: Array.isArray(page.items) ? page.items : [],
			nextCursor: page.nextCursor ?? null,
			error: null,
		};
	} catch (e) {
		return { items: [], nextCursor: null, error: describeOwnerError(e) };
	}
}

async function loadAll(slug: string): Promise<Loaded> {
	const [groups, ws, projects] = await Promise.all([
		apiFetch<GroupSummary[]>(`/api/workspaces/${slug}/groups`, { workspaceSlug: slug }),
		apiFetch<{ members: WsMember[]; currentUserRole: string }>(`/api/workspaces/${slug}`, {
			workspaceSlug: slug,
		}),
		apiFetch<ProjectLite[]>("/api/projects", { workspaceSlug: slug }),
	]);
	const role = ws.currentUserRole;
	const isAdmin = role === "owner" || role === "admin";
	const isOwner = role === "owner";
	// member-groups is admin-only; skip it for non-admins so they get a read-only
	// view of their own groups instead of a 403.
	// Access requests are reviewer-only (owners and admins); skip the request for
	// members and viewers instead of issuing one that 403s.
	const [memberGroups, access] = await Promise.all([
		isAdmin
			? apiFetch<MemberGroupsRow[]>(`/api/workspaces/${slug}/member-groups`, {
					workspaceSlug: slug,
				})
			: Promise.resolve([]),
		isAdmin
			? loadReviewAccessRequests(slug)
			: Promise.resolve({ items: [], nextCursor: null, error: null }),
	]);
	return {
		groups,
		members: ws.members ?? [],
		memberGroups,
		projects,
		role,
		isAdmin,
		isOwner,
		accessRequests: access.items,
		accessRequestsNextCursor: access.nextCursor,
		accessRequestsError: access.error,
	};
}

// ---------------------------------------------------------------------------
// Root data + actions + tab-navigation hooks
// ---------------------------------------------------------------------------

function useGroupManagerData(slug: string) {
	const [data, setData] = useState<Loaded | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<UiError | null>(null);
	const [forbidden, setForbidden] = useState(false);
	const [loadingMore, setLoadingMore] = useState(false);
	const dataRef = useRef<Loaded | null>(null);

	useEffect(() => {
		dataRef.current = data;
	}, [data]);

	const refetch = useCallback(async () => {
		if (!slug) return;
		setLoading(true);
		setError(null);
		setForbidden(false);
		try {
			setData(await loadAll(slug));
		} catch (e) {
			if (isForbidden(e)) setForbidden(true);
			else setError(String(e));
		} finally {
			setLoading(false);
		}
	}, [slug]);

	useEffect(() => {
		void refetch();
	}, [refetch]);

	// Refresh only the review data (pending requests + members) so an
	// approve/reject updates both lists in place without flashing the page or
	// reloading groups/projects.
	const refreshOwnerData = useCallback(async () => {
		if (!slug || !dataRef.current?.isAdmin) return;
		try {
			const [ws, page] = await Promise.all([
				apiFetch<{ members: WsMember[]; currentUserRole: string }>(`/api/workspaces/${slug}`, {
					workspaceSlug: slug,
				}),
				apiFetch<AccessRequestPage>(listAccessRequestsPath(slug), { workspaceSlug: slug }),
			]);
			setData((prev) => {
				if (!prev?.isAdmin) return prev;
				return {
					...prev,
					members: ws.members ?? prev.members,
					accessRequests: Array.isArray(page.items) ? page.items : [],
					accessRequestsNextCursor: page.nextCursor ?? null,
					accessRequestsError: null,
				};
			});
		} catch (e) {
			setData((prev) => {
				if (!prev?.isAdmin) return prev;
				return { ...prev, accessRequestsError: describeOwnerError(e) };
			});
		}
	}, [slug]);

	const loadMoreAccessRequests = useCallback(async () => {
		const cursor = dataRef.current?.accessRequestsNextCursor;
		if (!slug || !dataRef.current?.isAdmin || !cursor) return;
		setLoadingMore(true);
		try {
			const page = await apiFetch<AccessRequestPage>(listAccessRequestsPath(slug, cursor), {
				workspaceSlug: slug,
			});
			setData((prev) => {
				if (!prev?.isAdmin) return prev;
				return {
					...prev,
					accessRequests: [
						...prev.accessRequests,
						...(Array.isArray(page.items) ? page.items : []),
					],
					accessRequestsNextCursor: page.nextCursor ?? null,
					accessRequestsError: null,
				};
			});
		} catch (e) {
			setData((prev) => {
				if (!prev?.isAdmin) return prev;
				return { ...prev, accessRequestsError: describeOwnerError(e) };
			});
		} finally {
			setLoadingMore(false);
		}
	}, [slug]);

	// While a reviewer is on this screen, pick up new requests and requests resolved
	// elsewhere (e.g. an invite) when the page regains focus/visibility, without
	// polling the full list continuously.
	useEffect(() => {
		if (!data?.isAdmin) return;
		const refresh = () => {
			if (document.visibilityState !== "hidden") void refreshOwnerData();
		};
		window.addEventListener("focus", refresh);
		document.addEventListener("visibilitychange", refresh);
		return () => {
			window.removeEventListener("focus", refresh);
			document.removeEventListener("visibilitychange", refresh);
		};
	}, [data?.isAdmin, refreshOwnerData]);

	return {
		data,
		loading,
		error,
		setError,
		forbidden,
		refetch,
		refreshOwnerData,
		loadMoreAccessRequests,
		loadingMore,
	};
}

function useAccessRequestActions(slug: string, refreshOwnerData: () => Promise<void>) {
	const [busy, setBusy] = useState<AccessRequestBusy | null>(null);
	const [error, setError] = useState<UiError | null>(null);
	const [notice, setNotice] = useState<UiError | null>(null);
	const [roles, setRoles] = useState<Record<string, AccessRequestRole>>({});
	const [groupsByRequest, setGroupsByRequest] = useState<Record<string, string[]>>({});

	const roleFor = useCallback(
		(requestId: string): AccessRequestRole => roles[requestId] ?? "member",
		[roles]
	);
	const setRole = useCallback((requestId: string, role: AccessRequestRole) => {
		setRoles((prev) => ({ ...prev, [requestId]: role }));
	}, []);
	const selectedGroupsFor = useCallback(
		(requestId: string): readonly string[] => groupsByRequest[requestId] ?? [],
		[groupsByRequest]
	);
	const toggleGroup = useCallback((requestId: string, groupId: string, selected: boolean) => {
		setGroupsByRequest((prev) => {
			const current = prev[requestId] ?? [];
			const next = selected
				? [...new Set([...current, groupId])]
				: current.filter((id) => id !== groupId);
			return { ...prev, [requestId]: next };
		});
	}, []);

	function clearSelection(requestId: string) {
		setRoles((prev) => {
			if (!(requestId in prev)) return prev;
			const next = { ...prev };
			delete next[requestId];
			return next;
		});
		setGroupsByRequest((prev) => {
			if (!(requestId in prev)) return prev;
			const next = { ...prev };
			delete next[requestId];
			return next;
		});
	}

	async function approve(request: AccessRequestRow) {
		const role = roleFor(request.id);
		const groupIds = [...selectedGroupsFor(request.id)];
		setBusy({ id: request.id, action: "approve" });
		setError(null);
		setNotice(null);
		try {
			const result = await apiFetch<{ role?: string }>(
				`/api/workspaces/${slug}/access-requests/${request.id}/approve`,
				{ method: "POST", workspaceSlug: slug, body: { role, groupIds } }
			);
			announceAccessRequestsChanged();
			await refreshOwnerData();
			clearSelection(request.id);
			const approvedName = requestDisplayName(request);
			const approvedRole = result?.role ?? role;
			const noticeKey =
				groupIds.length > 0
					? "accessRequests.notice.approvedWithGroups"
					: "accessRequests.notice.approved";
			setNotice(
				messageRef(noticeKey, {
					name: approvedName,
					role: approvedRole,
					count: groupIds.length,
				})
			);
		} catch (e) {
			if (e instanceof ApiError && e.status === 409) {
				announceAccessRequestsChanged();
				await refreshOwnerData();
				setNotice(messageRef("accessRequests.notice.alreadyHandled"));
			} else {
				setError(describeOwnerError(e));
			}
		} finally {
			setBusy(null);
		}
	}

	async function reject(request: AccessRequestRow) {
		setBusy({ id: request.id, action: "reject" });
		setError(null);
		setNotice(null);
		try {
			await apiFetch(`/api/workspaces/${slug}/access-requests/${request.id}/reject`, {
				method: "POST",
				workspaceSlug: slug,
				body: {},
			});
			announceAccessRequestsChanged();
			await refreshOwnerData();
			clearSelection(request.id);
			setNotice(
				messageRef("accessRequests.notice.rejected", { name: requestDisplayName(request) })
			);
		} catch (e) {
			if (e instanceof ApiError && e.status === 409) {
				announceAccessRequestsChanged();
				await refreshOwnerData();
				setNotice(messageRef("accessRequests.notice.alreadyHandled"));
			} else {
				setError(describeOwnerError(e));
			}
		} finally {
			setBusy(null);
		}
	}

	return {
		busy,
		error,
		notice,
		roleFor,
		setRole,
		selectedGroupsFor,
		toggleGroup,
		approve,
		reject,
	};
}

function useGroupActions(
	slug: string,
	refetch: () => Promise<void>,
	setError: (e: UiError | null) => void,
	onDeleted: (id: string) => void
) {
	const [newName, setNewName] = useState("");
	const [createErr, setCreateErr] = useState<UiError | null>(null);
	const [busy, setBusy] = useState(false);

	async function createGroup() {
		const name = newName.trim();
		if (!name) return;
		setBusy(true);
		setCreateErr(null);
		try {
			await apiFetch(`/api/workspaces/${slug}/groups`, {
				method: "POST",
				workspaceSlug: slug,
				body: { name },
			});
			setNewName("");
			await refetch();
		} catch (e) {
			setCreateErr(isForbidden(e) ? messageRef("settings.groups.createForbidden") : String(e));
		} finally {
			setBusy(false);
		}
	}

	async function deleteGroup(id: string) {
		setBusy(true);
		try {
			await apiFetch(`/api/workspaces/${slug}/groups/${id}`, {
				method: "DELETE",
				workspaceSlug: slug,
			});
			onDeleted(id);
			await refetch();
		} catch (e) {
			setError(String(e));
		} finally {
			setBusy(false);
		}
	}

	async function setProjectCreator(userId: string, canCreateProjects: boolean) {
		setBusy(true);
		setError(null);
		try {
			await apiFetch(`/api/workspaces/${slug}/members/${userId}/permissions`, {
				method: "PATCH",
				workspaceSlug: slug,
				body: { canCreateProjects },
			});
			await refetch();
		} catch (e) {
			setError(
				isForbidden(e) ? messageRef("settings.members.projectCreation.changeForbidden") : String(e)
			);
		} finally {
			setBusy(false);
		}
	}

	return {
		newName,
		setNewName,
		createErr,
		busy,
		createGroup,
		deleteGroup,
		setProjectCreator,
	};
}

// WAI-ARIA tabs pattern: arrow keys move focus AND activate (automatic
// activation), Home/End jump to the first/last tab.
function nextTabId(tabs: readonly TabId[], activeTab: TabId, key: string): TabId | null {
	const idx = tabs.indexOf(activeTab);
	if (key === "ArrowRight") return tabs[(idx + 1) % tabs.length];
	if (key === "ArrowLeft") return tabs[(idx - 1 + tabs.length) % tabs.length];
	if (key === "Home") return tabs[0];
	if (key === "End") return tabs[tabs.length - 1];
	return null;
}

function useTabRefs() {
	const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});
	const focusTab = useCallback((id: TabId) => {
		tabRefs.current[id]?.focus();
	}, []);
	return { tabRefs, focusTab };
}

// ---------------------------------------------------------------------------
// Role indicator — tells the caller what they can do here
// ---------------------------------------------------------------------------

function RoleBanner(props: Readonly<{ role: string; isAdmin: boolean }>) {
	return (
		<div class={INFO}>
			<Badge class={ROLE_TAG}>{props.role}</Badge>
			<span>
				{props.isAdmin
					? t("settings.groups.roleBannerAdmin")
					: t("settings.groups.roleBannerMember")}
			</span>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Members overview — group chips + pending badge
// ---------------------------------------------------------------------------

function MemberGroupsCell(
	props: Readonly<{
		member: WsMember;
		groups: Array<{ id: string; name: string }>;
	}>
) {
	const isAdmin = props.member.role === "owner" || props.member.role === "admin";
	if (isAdmin) {
		return <span class="text-ui text-text-muted">{t("settings.groups.allProjectsBypass")}</span>;
	}
	if (props.groups.length === 0) return <Badge>{t("settings.groups.pending")}</Badge>;
	return (
		<>
			{props.groups.map((g) => (
				<Badge key={g.id} class={CHIP}>
					{g.name}
				</Badge>
			))}
		</>
	);
}

function CreatorToggle({
	member,
	busy,
	onToggle,
}: Readonly<{
	member: WsMember;
	busy: boolean;
	onToggle: (userId: string, next: boolean) => void;
}>) {
	const label = member.name || member.email;
	if (member.role === "owner" || member.role === "admin") {
		return (
			<span class="text-ui text-text-muted">{t("settings.members.projectCreation.always")}</span>
		);
	}
	const allowed = Boolean(member.canCreateProjects);
	return (
		<Button
			type="button"
			variant={allowed ? "primary" : "outline"}
			size="sm"
			disabled={busy}
			aria-pressed={allowed}
			aria-label={t(
				allowed
					? "settings.members.projectCreation.revoke"
					: "settings.members.projectCreation.grant",
				{ name: label }
			)}
			onClick={() => onToggle(member.id, !allowed)}
		>
			{allowed
				? t("settings.members.projectCreation.allowed")
				: t("settings.members.projectCreation.notAllowed")}
		</Button>
	);
}

function MembersMobileCards(
	props: Readonly<{
		members: WsMember[];
		groupsByUser: Map<string, Array<{ id: string; name: string }>>;
		busy: boolean;
		onToggleCreator: (userId: string, next: boolean) => void;
	}>
) {
	return (
		<div class="hidden max-sm:flex max-sm:flex-col max-sm:gap-3">
			{props.members.map((m) => (
				<div key={m.id} class="py-3 px-4 border border-border rounded-md bg-surface">
					<div class="font-medium text-text-base">{m.name || m.email}</div>
					<div class="text-xs text-text-muted mb-1">{m.email}</div>
					<div class="text-xs text-text-muted mb-2">
						{t("settings.members.roleLabel", { role: m.role })}
					</div>
					<div class="text-xs text-text-muted mb-2">
						{t("settings.members.projectCreation")}:{" "}
						<CreatorToggle member={m} busy={props.busy} onToggle={props.onToggleCreator} />
					</div>
					<div>
						<MemberGroupsCell member={m} groups={props.groupsByUser.get(m.id) ?? []} />
					</div>
				</div>
			))}
		</div>
	);
}

function MembersOverview(
	props: Readonly<{
		members: WsMember[];
		memberGroups: MemberGroupsRow[];
		busy: boolean;
		onToggleCreator: (userId: string, next: boolean) => void;
	}>
) {
	const groupsByUser = new Map(props.memberGroups.map((r) => [r.userId, r.groups]));
	return (
		<section class={CARD}>
			<h2 class={H2}>{t("settings.members.heading")}</h2>
			<p class="m-0 mb-3 text-xs text-text-muted">{t("settings.members.projectCreation.hint")}</p>
			<div class="overflow-x-auto max-sm:hidden">
				<Table class="text-ui">
					<TableHead>
						<TableRow>
							<TableHeaderCell>{t("settings.members.column")}</TableHeaderCell>
							<TableHeaderCell>{t("settings.members.workspaceRoleColumn")}</TableHeaderCell>
							<TableHeaderCell>{t("settings.members.projectCreation")}</TableHeaderCell>
							<TableHeaderCell>{t("settings.members.groupsColumn")}</TableHeaderCell>
						</TableRow>
					</TableHead>
					<TableBody>
						{props.members.map((m) => (
							<TableRow key={m.id}>
								<TableCell>
									<div class="font-medium text-text-base">{m.name || m.email}</div>
									<div class="text-xs text-text-muted">{m.email}</div>
								</TableCell>
								<TableCell>{m.role}</TableCell>
								<TableCell>
									<CreatorToggle member={m} busy={props.busy} onToggle={props.onToggleCreator} />
								</TableCell>
								<TableCell>
									<MemberGroupsCell member={m} groups={groupsByUser.get(m.id) ?? []} />
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</div>
			<MembersMobileCards
				members={props.members}
				groupsByUser={groupsByUser}
				busy={props.busy}
				onToggleCreator={props.onToggleCreator}
			/>
		</section>
	);
}

// ---------------------------------------------------------------------------
// Group detail editor — rename, members, grants
// ---------------------------------------------------------------------------

interface DetailProps {
	slug: string;
	groupId: string;
	members: WsMember[];
	projects: ProjectLite[];
	onChanged: () => Promise<void>;
	onClose: () => void;
}

function GroupMembersSection({
	slug,
	groupId,
	detail,
	busy,
	addUserId,
	setAddUserId,
	addable,
	run,
}: {
	slug: string;
	groupId: string;
	detail: GroupDetail;
	busy: boolean;
	addUserId: string;
	setAddUserId: (id: string) => void;
	addable: WsMember[];
	run: (fn: () => Promise<void>) => Promise<void>;
}) {
	return (
		<>
			<h3 class="subsection-title mb-2">{t("settings.groupDetail.membersHeading")}</h3>
			<div class="mb-2">
				{detail.members.length === 0 && (
					<EmptyState compact title={t("settings.members.noMembers")} />
				)}
				{detail.members.map((m) => (
					<div key={m.userId} class="flex items-center gap-2 mb-1">
						<Badge class={`${CHIP} m-0`}>{m.name || m.email}</Badge>
						<Button
							variant="danger"
							disabled={busy}
							onClick={() =>
								run(async () => {
									await apiFetch(`/api/workspaces/${slug}/groups/${groupId}/members/${m.userId}`, {
										method: "DELETE",
										workspaceSlug: slug,
									});
								})
							}
						>
							{t("common.remove")}
						</Button>
					</div>
				))}
			</div>
			<div class="flex items-center gap-2 mb-4">
				<select
					class={SELECT}
					value={addUserId}
					onChange={(e) => setAddUserId((e.target as HTMLSelectElement).value)}
				>
					<option value="">{t("settings.members.addPlaceholder")}</option>
					{addable.map((m) => (
						<option key={m.id} value={m.id}>
							{m.name || m.email}
						</option>
					))}
				</select>
				<Button
					variant="primary"
					disabled={busy || !addUserId}
					onClick={() =>
						run(async () => {
							await apiFetch(`/api/workspaces/${slug}/groups/${groupId}/members`, {
								method: "POST",
								workspaceSlug: slug,
								body: { userId: addUserId },
							});
							setAddUserId("");
						})
					}
				>
					{t("common.add")}
				</Button>
			</div>
		</>
	);
}

function GroupGrantListItem({
	slug,
	groupId,
	grant,
	busy,
	run,
}: {
	slug: string;
	groupId: string;
	grant: GroupGrantRow;
	busy: boolean;
	run: (fn: () => Promise<void>) => Promise<void>;
}) {
	return (
		<div class="flex items-center gap-2 mb-1">
			<span class="text-ui text-text-base min-w-[9rem]">
				{grant.projectName} <span class="text-text-muted">({grant.projectKey})</span>
			</span>
			<select
				class={SELECT}
				value={grant.role}
				disabled={busy}
				onChange={(e) =>
					run(async () => {
						await apiFetch(`/api/workspaces/${slug}/groups/${groupId}/grants`, {
							method: "PUT",
							workspaceSlug: slug,
							body: { projectId: grant.projectId, role: (e.target as HTMLSelectElement).value },
						});
					})
				}
			>
				{GRANT_ROLES.map((r) => (
					<option key={r} value={r}>
						{r}
					</option>
				))}
			</select>
			<Button
				variant="danger"
				disabled={busy}
				onClick={() =>
					run(async () => {
						await apiFetch(`/api/workspaces/${slug}/groups/${groupId}/grants/${grant.projectId}`, {
							method: "DELETE",
							workspaceSlug: slug,
						});
					})
				}
			>
				{t("common.remove")}
			</Button>
		</div>
	);
}

function GroupGrantForm({
	groupId,
	grantProjectId,
	setGrantProjectId,
	grantRole,
	setGrantRole,
	grantable,
	busy,
	onGrant,
}: {
	groupId: string;
	grantProjectId: string;
	setGrantProjectId: (id: string) => void;
	grantRole: GrantRole;
	setGrantRole: (role: GrantRole) => void;
	grantable: ProjectLite[];
	busy: boolean;
	onGrant: () => void;
}) {
	return (
		<div class="flex items-center gap-2">
			<select
				id={`group-grant-project-${groupId}`}
				class={SELECT}
				value={grantProjectId}
				onChange={(e) => setGrantProjectId((e.target as HTMLSelectElement).value)}
			>
				<option value="">{t("settings.groups.grantProject")}</option>
				{grantable.map((p) => (
					<option key={p.id} value={p.id}>
						{p.name} ({p.key})
					</option>
				))}
			</select>
			<select
				class={SELECT}
				value={grantRole}
				onChange={(e) => setGrantRole((e.target as HTMLSelectElement).value as GrantRole)}
			>
				{GRANT_ROLES.map((r) => (
					<option key={r} value={r}>
						{r}
					</option>
				))}
			</select>
			<Button variant="primary" disabled={busy || !grantProjectId} onClick={onGrant}>
				{t("settings.groups.grantButton")}
			</Button>
		</div>
	);
}

function GroupGrantsSection({
	slug,
	groupId,
	detail,
	busy,
	grantProjectId,
	setGrantProjectId,
	grantRole,
	setGrantRole,
	grantable,
	run,
}: {
	slug: string;
	groupId: string;
	detail: GroupDetail;
	busy: boolean;
	grantProjectId: string;
	setGrantProjectId: (id: string) => void;
	grantRole: GrantRole;
	setGrantRole: (role: GrantRole) => void;
	grantable: ProjectLite[];
	run: (fn: () => Promise<void>) => Promise<void>;
}) {
	return (
		<>
			<h3 class="subsection-title mb-2">{t("settings.groups.grantsHeading")}</h3>
			<div class="mb-2">
				{detail.grants.length === 0 && (
					<div class="text-ui text-text-muted mb-2">{t("settings.groups.grantsEmpty")}</div>
				)}
				{detail.grants.map((g) => (
					<GroupGrantListItem
						key={g.projectId}
						slug={slug}
						groupId={groupId}
						grant={g}
						busy={busy}
						run={run}
					/>
				))}
			</div>
			<GroupGrantForm
				groupId={groupId}
				grantProjectId={grantProjectId}
				setGrantProjectId={setGrantProjectId}
				grantRole={grantRole}
				setGrantRole={setGrantRole}
				grantable={grantable}
				busy={busy}
				onGrant={() =>
					run(async () => {
						await apiFetch(`/api/workspaces/${slug}/groups/${groupId}/grants`, {
							method: "PUT",
							workspaceSlug: slug,
							body: { projectId: grantProjectId, role: grantRole },
						});
						setGrantProjectId("");
						setGrantRole("member");
					})
				}
			/>
		</>
	);
}

function useGroupDetail(slug: string, groupId: string, onChanged: () => Promise<void>) {
	const [detail, setDetail] = useState<GroupDetail | null>(null);
	const [err, setErr] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [nameDraft, setNameDraft] = useState("");

	const refetch = useCallback(async () => {
		try {
			const d = await apiFetch<GroupDetail>(`/api/workspaces/${slug}/groups/${groupId}`, {
				workspaceSlug: slug,
			});
			setDetail(d);
			setNameDraft(d.name);
		} catch (e) {
			setErr(String(e));
		}
	}, [slug, groupId]);

	useEffect(() => {
		void refetch();
	}, [refetch]);

	async function run(fn: () => Promise<void>) {
		setBusy(true);
		setErr(null);
		try {
			await fn();
			await refetch();
			await onChanged();
		} catch (e) {
			setErr(String(e));
		} finally {
			setBusy(false);
		}
	}

	return { detail, err, busy, nameDraft, setNameDraft, run };
}

function GroupNameHeader({
	slug,
	groupId,
	detail,
	busy,
	nameDraft,
	setNameDraft,
	run,
	onClose,
}: {
	slug: string;
	groupId: string;
	detail: GroupDetail;
	busy: boolean;
	nameDraft: string;
	setNameDraft: (name: string) => void;
	run: (fn: () => Promise<void>) => Promise<void>;
	onClose: () => void;
}) {
	const trimmedName = nameDraft.trim();
	return (
		<div class="flex items-center gap-2 mb-3">
			<label class="sr-only" for="group-name">
				{t("settings.groupDetail.groupName")}
			</label>
			<Input
				id="group-name"
				class="flex-1 font-semibold"
				value={nameDraft}
				disabled={busy}
				onInput={(e) => setNameDraft((e.target as HTMLInputElement).value)}
			/>
			<Button
				variant="primary"
				disabled={busy || trimmedName === "" || trimmedName === detail.name}
				onClick={() =>
					run(async () => {
						await apiFetch(`/api/workspaces/${slug}/groups/${groupId}`, {
							method: "PATCH",
							workspaceSlug: slug,
							body: { name: trimmedName },
						});
					})
				}
			>
				{t("settings.groupDetail.rename")}
			</Button>
			<Button variant="outline" onClick={onClose}>
				{t("common.close")}
			</Button>
		</div>
	);
}

function GroupDetailEditor(props: DetailProps) {
	const { slug, groupId } = props;
	const { detail, err, busy, nameDraft, setNameDraft, run } = useGroupDetail(
		slug,
		groupId,
		props.onChanged
	);
	const [addUserId, setAddUserId] = useState("");
	const [grantProjectId, setGrantProjectId] = useState("");
	const [grantRole, setGrantRole] = useState<GrantRole>("member");

	if (!detail) {
		return <div class={CARD}>{err ? <FormError>{err}</FormError> : <Loading class="" />}</div>;
	}

	const memberIds = new Set(detail.members.map((m) => m.userId));
	const addable = props.members.filter(
		(m) => !memberIds.has(m.id) && m.role !== "owner" && m.role !== "admin"
	);
	const grantedIds = new Set(detail.grants.map((g) => g.projectId));
	const grantable = props.projects.filter((p) => !grantedIds.has(p.id));
	return (
		<section class={CARD}>
			<GroupNameHeader
				slug={slug}
				groupId={groupId}
				detail={detail}
				busy={busy}
				nameDraft={nameDraft}
				setNameDraft={setNameDraft}
				run={run}
				onClose={props.onClose}
			/>
			{err && <FormError class="mb-2">{err}</FormError>}

			<GroupMembersSection
				slug={slug}
				groupId={groupId}
				detail={detail}
				busy={busy}
				addUserId={addUserId}
				setAddUserId={setAddUserId}
				addable={addable}
				run={run}
			/>

			<GroupGrantsSection
				slug={slug}
				groupId={groupId}
				detail={detail}
				busy={busy}
				grantProjectId={grantProjectId}
				setGrantProjectId={setGrantProjectId}
				grantRole={grantRole}
				setGrantRole={setGrantRole}
				grantable={grantable}
				run={run}
			/>
		</section>
	);
}

// ---------------------------------------------------------------------------
// Groups tab — list + create form + detail editor
// ---------------------------------------------------------------------------

interface GroupsTableProps {
	groups: GroupSummary[];
	isAdmin: boolean;
	busy: boolean;
	onSelect: (id: string) => void;
	onDelete: (id: string) => void;
}

function GroupsTable({ groups, isAdmin, busy, onSelect, onDelete }: GroupsTableProps) {
	return (
		<div class="overflow-x-auto max-sm:hidden">
			<Table class="text-ui">
				<TableHead>
					<TableRow>
						<TableHeaderCell>{t("settings.groups.nameColumn")}</TableHeaderCell>
						<TableHeaderCell>{t("settings.groups.membersColumn")}</TableHeaderCell>
						<TableHeaderCell>{t("settings.groups.projectsColumn")}</TableHeaderCell>
						{isAdmin && <TableHeaderCell></TableHeaderCell>}
					</TableRow>
				</TableHead>
				<TableBody>
					{groups.map((g) => (
						<TableRow key={g.id}>
							<TableCell>
								{isAdmin ? (
									<button
										type="button"
										class="text-accent font-medium bg-transparent border-0 cursor-pointer p-0"
										onClick={() => onSelect(g.id)}
									>
										{g.name}
									</button>
								) : (
									<span class="font-medium text-text-base">{g.name}</span>
								)}
							</TableCell>
							<TableCell>{g.memberCount}</TableCell>
							<TableCell>{g.grantCount}</TableCell>
							{isAdmin && (
								<TableCell>
									<Button variant="danger" size="sm" disabled={busy} onClick={() => onDelete(g.id)}>
										{t("common.delete")}
									</Button>
								</TableCell>
							)}
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}

function GroupsMobileCards({ groups, isAdmin, busy, onSelect, onDelete }: GroupsTableProps) {
	return (
		<div class="hidden max-sm:flex max-sm:flex-col max-sm:gap-3">
			{groups.map((g) => (
				<div key={g.id} class="py-3 px-4 border border-border rounded-md bg-surface">
					<div class="flex justify-between items-center gap-2 mb-1">
						{isAdmin ? (
							<button
								type="button"
								class="text-accent font-medium bg-transparent border-0 cursor-pointer p-0"
								onClick={() => onSelect(g.id)}
							>
								{g.name}
							</button>
						) : (
							<span class="font-medium text-text-base">{g.name}</span>
						)}
						{isAdmin && (
							<Button variant="danger" size="sm" disabled={busy} onClick={() => onDelete(g.id)}>
								{t("common.delete")}
							</Button>
						)}
					</div>
					<div class="text-xs text-text-muted">
						{t("settings.groups.mobileCounts", {
							members: g.memberCount,
							projects: g.grantCount,
						})}
					</div>
				</div>
			))}
		</div>
	);
}

interface GroupsSectionProps {
	slug: string;
	isAdmin: boolean;
	data: Loaded;
	newName: string;
	setNewName: (v: string) => void;
	createErr: UiError | null;
	busy: boolean;
	createGroup: () => void;
	deleteGroup: (id: string) => void;
	selected: string | null;
	setSelected: (id: string | null) => void;
	refetch: () => Promise<void>;
}

function GroupsSection(props: GroupsSectionProps) {
	const { isAdmin, data } = props;
	return (
		<>
			<section class={CARD}>
				<h2 class={H2}>
					{isAdmin ? t("settings.groups.heading") : t("settings.groups.yourGroups")}
				</h2>
				{isAdmin && (
					<Field label={t("settings.groups.newGroupName")} htmlFor="new-group-name">
						<div class="flex items-center gap-2">
							<Input
								id="new-group-name"
								placeholder={t("settings.groups.newGroupName")}
								value={props.newName}
								onInput={(e) => props.setNewName((e.target as HTMLInputElement).value)}
								onKeyDown={(e) => {
									if (e.key === "Enter") void props.createGroup();
								}}
							/>
							<Button
								variant="primary"
								disabled={props.busy || !props.newName.trim()}
								onClick={props.createGroup}
							>
								{t("settings.groups.createGroup")}
							</Button>
						</div>
					</Field>
				)}
				{props.createErr && <FormError class="mb-2">{renderUiError(props.createErr)}</FormError>}

				{data.groups.length === 0 ? (
					<EmptyState
						title={isAdmin ? t("settings.groups.emptyAdmin") : t("settings.groups.emptyMember")}
					/>
				) : (
					<>
						<GroupsTable
							groups={data.groups}
							isAdmin={isAdmin}
							busy={props.busy}
							onSelect={props.setSelected}
							onDelete={props.deleteGroup}
						/>
						<GroupsMobileCards
							groups={data.groups}
							isAdmin={isAdmin}
							busy={props.busy}
							onSelect={props.setSelected}
							onDelete={props.deleteGroup}
						/>
					</>
				)}
			</section>

			{isAdmin && props.selected && (
				<GroupDetailEditor
					slug={props.slug}
					groupId={props.selected}
					members={data.members}
					projects={data.projects}
					onChanged={props.refetch}
					onClose={() => props.setSelected(null)}
				/>
			)}
		</>
	);
}

interface GroupTabsProps {
	tabs: TabId[];
	activeTab: TabId;
	tabRefs: { current: Partial<Record<TabId, HTMLButtonElement | null>> };
	requestsCount?: number;
	onTabKeyDown: (e: KeyboardEvent) => void;
	onSelect: (id: TabId) => void;
}

function GroupTabs(props: GroupTabsProps) {
	return (
		<div
			role="tablist"
			aria-label={t("settings.groups.tablist")}
			class={TAB_LIST}
			onKeyDown={props.onTabKeyDown}
		>
			{props.tabs.map((id) => (
				<button
					key={id}
					ref={(el) => {
						props.tabRefs.current[id] = el;
					}}
					type="button"
					role="tab"
					id={`group-tab-${id}`}
					aria-selected={props.activeTab === id}
					aria-controls={`group-tabpanel-${id}`}
					tabIndex={props.activeTab === id ? 0 : -1}
					class={tabBtnClass(props.activeTab === id)}
					aria-label={
						id === "requests" && props.requestsCount
							? t("settings.groups.tab.requestsPending", { count: props.requestsCount })
							: undefined
					}
					onClick={() => props.onSelect(id)}
				>
					{tabLabel(id)}
					{id === "requests" && props.requestsCount ? (
						<Badge class="ml-1 badge-pill bg-accent text-on-accent" aria-hidden="true">
							{props.requestsCount}
						</Badge>
					) : null}
				</button>
			))}
		</div>
	);
}

// ---------------------------------------------------------------------------
// Guard — resolves the loading/forbidden/error/no-workspace states so the
// body below only ever renders once `data` is present.
// ---------------------------------------------------------------------------

interface GuardProps {
	slug: string;
	loading: boolean;
	forbidden: boolean;
	error: UiError | null;
	data: Loaded | null;
	children: (data: Loaded) => preact.JSX.Element;
}

function GroupManagerGuard({ slug, loading, forbidden, error, data, children }: GuardProps) {
	if (!slug) return <div class={CARD}>{t("settings.noWorkspace")}</div>;
	if (loading) return <Loading class={CARD} />;
	if (forbidden) {
		return <div class={CARD}>{t("settings.groups.onlyAdmins")}</div>;
	}
	if (error)
		return (
			<div class={CARD}>
				<FormError>
					{t("settings.groups.loadError", { error: renderUiError(error) ?? "" })}
				</FormError>
			</div>
		);
	if (!data) return null;
	return children(data);
}

// ---------------------------------------------------------------------------
// Body — tab layout once `data` has loaded.
// ---------------------------------------------------------------------------

interface BodyProps {
	slug: string;
	data: Loaded;
	tab: TabId;
	setTab: (id: TabId) => void;
	tabRefs: { current: Partial<Record<TabId, HTMLButtonElement | null>> };
	focusTab: (id: TabId) => void;
	selected: string | null;
	setSelected: (id: string | null) => void;
	actions: ReturnType<typeof useGroupActions>;
	accessActions: ReturnType<typeof useAccessRequestActions>;
	loadMoreAccessRequests: () => Promise<void>;
	loadingMore: boolean;
	refetch: () => Promise<void>;
}

function GroupManagerBody(props: BodyProps) {
	const { data, setTab, focusTab } = props;
	const { isAdmin, isOwner } = data;
	const tabs: TabId[] = isAdmin ? ["members", "groups", "requests"] : ["groups"];
	const activeTab: TabId = tabs.includes(props.tab) ? props.tab : "groups";

	function onTabKeyDown(e: KeyboardEvent) {
		const nextId = nextTabId(tabs, activeTab, e.key);
		if (!nextId) return;
		e.preventDefault();
		setTab(nextId);
		focusTab(nextId);
	}

	const groupsSection = (
		<GroupsSection
			slug={props.slug}
			isAdmin={isAdmin}
			data={data}
			newName={props.actions.newName}
			setNewName={props.actions.setNewName}
			createErr={props.actions.createErr}
			busy={props.actions.busy}
			createGroup={props.actions.createGroup}
			deleteGroup={props.actions.deleteGroup}
			selected={props.selected}
			setSelected={props.setSelected}
			refetch={props.refetch}
		/>
	);

	return (
		<div>
			<RoleBanner role={data.role} isAdmin={isAdmin} />

			{isAdmin && <div id="access-requests" />}
			{tabs.length > 1 && (
				<GroupTabs
					tabs={tabs}
					activeTab={activeTab}
					tabRefs={props.tabRefs}
					requestsCount={isAdmin ? data.accessRequests.length : undefined}
					onTabKeyDown={onTabKeyDown}
					onSelect={setTab}
				/>
			)}

			{isAdmin && activeTab === "members" && (
				<div role="tabpanel" id="group-tabpanel-members" aria-labelledby="group-tab-members">
					<MembersOverview
						members={data.members}
						memberGroups={data.memberGroups}
						busy={props.actions.busy}
						onToggleCreator={props.actions.setProjectCreator}
					/>
				</div>
			)}

			{activeTab === "groups" &&
				(isAdmin ? (
					<div role="tabpanel" id="group-tabpanel-groups" aria-labelledby="group-tab-groups">
						{groupsSection}
					</div>
				) : (
					groupsSection
				))}

			{isAdmin && activeTab === "requests" && (
				<div role="tabpanel" id="group-tabpanel-requests" aria-labelledby="group-tab-requests">
					<AccessRequestsPanel
						requests={data.accessRequests}
						groups={data.groups}
						selectedGroupsFor={props.accessActions.selectedGroupsFor}
						onGroupToggle={props.accessActions.toggleGroup}
						busy={props.accessActions.busy}
						allowedRoles={isOwner ? ACCESS_REQUEST_ROLES : ACCESS_REQUEST_ADMIN_ROLES}
						roleFor={props.accessActions.roleFor}
						onRoleChange={props.accessActions.setRole}
						onApprove={(request) => void props.accessActions.approve(request)}
						onReject={(request) => void props.accessActions.reject(request)}
						error={data.accessRequestsError ?? props.accessActions.error}
						notice={props.accessActions.notice}
						nextCursor={data.accessRequestsNextCursor}
						onLoadMore={() => void props.loadMoreAccessRequests()}
						loadingMore={props.loadingMore}
					/>
				</div>
			)}
		</div>
	);
}

// ---------------------------------------------------------------------------
// Root
// ---------------------------------------------------------------------------

export default function GroupManager({ workspaceSlug }: Props) {
	const slug = resolveWorkspaceSlug(workspaceSlug);
	const {
		data,
		loading,
		error,
		setError,
		forbidden,
		refetch,
		refreshOwnerData,
		loadMoreAccessRequests,
		loadingMore,
	} = useGroupManagerData(slug);
	const [selected, setSelected] = useState<string | null>(null);
	// Default admins to the Groups tab so the existing create/rename/grant flows
	// (and their tests) stay reachable without an extra click; non-admins always
	// land on Groups anyway since they have no Members tab.
	const [tab, setTab] = useState<TabId>("groups");
	const { tabRefs, focusTab } = useTabRefs();
	const actions = useGroupActions(slug, refetch, setError, (id) => {
		if (selected === id) setSelected(null);
	});
	const accessActions = useAccessRequestActions(slug, refreshOwnerData);

	useEffect(() => {
		if (!data?.isAdmin) return;
		const sync = () => {
			if (window.location.hash === "#access-requests") setTab("requests");
		};
		sync();
		window.addEventListener("hashchange", sync);
		return () => window.removeEventListener("hashchange", sync);
	}, [data?.isAdmin]);

	function selectTab(id: TabId) {
		setTab(id);
		if (id !== "requests" && window.location.hash === "#access-requests") {
			window.history.replaceState(
				window.history.state,
				"",
				`${window.location.pathname}${window.location.search}`
			);
		}
	}

	return (
		<GroupManagerGuard
			slug={slug}
			loading={loading}
			forbidden={forbidden}
			error={error}
			data={data}
		>
			{(loadedData) => (
				<GroupManagerBody
					slug={slug}
					data={loadedData}
					tab={tab}
					setTab={selectTab}
					tabRefs={tabRefs}
					focusTab={focusTab}
					selected={selected}
					setSelected={setSelected}
					actions={actions}
					accessActions={accessActions}
					loadMoreAccessRequests={loadMoreAccessRequests}
					loadingMore={loadingMore}
					refetch={refetch}
				/>
			)}
		</GroupManagerGuard>
	);
}
