import { useEffect, useState } from "preact/hooks";
import { t } from "../i18n";
import { ApiError, apiFetch } from "../utils/api-client";
import { Button } from "./ui/Button";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { FormError } from "./ui/FormError";
import { Input } from "./ui/Input";

const ROLES = ["viewer", "member", "admin", "owner"];
const DEFAULT_ROLE = "member";

export interface AdminMember {
	id: string;
	email: string;
	name: string;
	role: string;
}

interface Failure {
	message: string;
	/** Set when a removal failed, so it can be run again. */
	removal?: AdminMember;
}

const nameOf = (member: AdminMember) => member.name || member.email;

export function useMemberActions(slug: string, refetch: () => Promise<void>) {
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<Failure | null>(null);

	async function send(method: string, path: string, body?: unknown, removal?: AdminMember) {
		setBusy(true);
		setFailure(null);
		try {
			await apiFetch(`/api/workspaces/${slug}/members${path}`, {
				method,
				workspaceSlug: slug,
				body,
			});
		} catch (e) {
			setFailure({ message: e instanceof ApiError ? e.detail : String(e), removal });
			// A removal can fail after the member has gone, so the list must be read again.
			if (removal) await refetch();
			setBusy(false);
			return false;
		}
		await refetch();
		setBusy(false);
		return true;
	}

	return {
		busy,
		failure,
		invite: (email: string, role: string) => send("POST", "", { email, role }),
		changeRole: (member: AdminMember, role: string) => send("PATCH", `/${member.id}`, { role }),
		remove: (member: AdminMember) => send("DELETE", `/${member.id}`, undefined, member),
	};
}

export type MemberActions = ReturnType<typeof useMemberActions>;

function RoleOptions({ roles }: Readonly<{ roles: string[] }>) {
	return (
		<>
			{roles.map((role) => (
				<option key={role} value={role}>
					{role}
				</option>
			))}
		</>
	);
}

export function InviteForm({
	callerRole,
	busy,
	onInvite,
}: Readonly<{
	callerRole: string;
	busy: boolean;
	onInvite: MemberActions["invite"];
}>) {
	const [email, setEmail] = useState("");
	const [role, setRole] = useState(DEFAULT_ROLE);
	const roles = callerRole === "owner" ? ROLES : ["viewer", "member"];

	async function submit(event: Event) {
		event.preventDefault();
		if (await onInvite(email.trim(), role)) setEmail("");
	}

	return (
		<form class="mb-4 flex flex-col gap-2" onSubmit={submit}>
			<div class="flex flex-col gap-2 sm:flex-row sm:items-center">
				<Input
					type="email"
					required
					class="sm:flex-1"
					autoComplete="off"
					aria-label={t("settings.members.inviteEmail")}
					placeholder={t("settings.members.inviteEmail")}
					value={email}
					onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
				/>
				<select
					class="select-native"
					aria-label={t("settings.members.inviteRole")}
					value={role}
					onChange={(e) => setRole((e.target as HTMLSelectElement).value)}
				>
					<RoleOptions roles={roles} />
				</select>
				<Button type="submit" variant="primary" disabled={busy || !email.trim()}>
					{t("settings.members.invite")}
				</Button>
			</div>
			<p class="m-0 text-xs text-text-muted">{t("settings.members.inviteHint")}</p>
		</form>
	);
}

export function MemberFailure({
	actions,
	members,
}: Readonly<{ actions: MemberActions; members: AdminMember[] }>) {
	const { failure, busy, remove } = actions;
	if (!failure) return null;
	const { removal } = failure;
	const gone = removal && !members.some((m) => m.id === removal.id);
	return (
		<div class="mb-3 [overflow-wrap:anywhere]">
			<FormError class="mb-2">{failure.message}</FormError>
			{gone && (
				<Button variant="outline" size="sm" disabled={busy} onClick={() => remove(removal)}>
					{t("settings.members.retryRemoval", { name: nameOf(removal) })}
				</Button>
			)}
		</div>
	);
}

export function RoleControls({
	member,
	currentUserId,
	busy,
	onPickRole,
	onPickRemove,
}: Readonly<{
	member: AdminMember;
	currentUserId: string | null;
	busy: boolean;
	onPickRole: (member: AdminMember, role: string) => void;
	onPickRemove: (member: AdminMember) => void;
}>) {
	const name = nameOf(member);
	return (
		<div class="inline-flex flex-wrap items-center gap-2">
			<select
				class="select-native"
				aria-label={t("settings.members.roleFor", { name })}
				value={member.role}
				disabled={busy}
				onChange={(e) => onPickRole(member, (e.target as HTMLSelectElement).value)}
			>
				<RoleOptions roles={ROLES} />
			</select>
			{member.id !== currentUserId && (
				<Button
					type="button"
					variant="danger"
					size="sm"
					disabled={busy}
					aria-label={t("settings.members.removeNamed", { name })}
					onClick={() => onPickRemove(member)}
				>
					{t("common.remove")}
				</Button>
			)}
		</div>
	);
}

export function RoleDialog({
	member,
	role,
	self,
	onConfirm,
	onCancel,
}: Readonly<{
	member: AdminMember;
	role: string;
	self: boolean;
	onConfirm: () => void;
	onCancel: () => void;
}>) {
	return (
		<ConfirmDialog
			open
			tone={self ? "danger" : "primary"}
			title={t("settings.members.changeRoleTitle")}
			confirmLabel={t("settings.members.changeRole")}
			onConfirm={onConfirm}
			onCancel={onCancel}
		>
			<p class="m-0 text-sm text-text-base [overflow-wrap:anywhere]">
				{t("settings.members.changeRolePrompt", {
					name: nameOf(member),
					from: member.role,
					to: role,
				})}
			</p>
			{self && <p class="m-0 mt-2 text-sm text-text-base">{t("settings.members.ownRole")}</p>}
		</ConfirmDialog>
	);
}

type OwnedTokens = string[] | "loading" | "unknown";

function useTokensOf(slug: string, userId: string): OwnedTokens {
	const [tokens, setTokens] = useState<OwnedTokens>("loading");
	useEffect(() => {
		apiFetch<Array<{ name: string; ownerId: string }>>(`/api/workspaces/${slug}/tokens`, {
			workspaceSlug: slug,
		})
			.then((all) => setTokens(all.filter((tk) => tk.ownerId === userId).map((tk) => tk.name)))
			.catch(() => setTokens("unknown"));
	}, [slug, userId]);
	return tokens;
}

function TokensThatStop({ tokens }: Readonly<{ tokens: OwnedTokens }>) {
	if (tokens === "loading") return <p class="m-0">{t("settings.members.tokensLoading")}</p>;
	if (tokens === "unknown") return <p class="m-0">{t("settings.members.tokensUnknown")}</p>;
	if (tokens.length === 0) return <p class="m-0">{t("settings.members.tokensNone")}</p>;
	return (
		<>
			<p class="m-0">{t("settings.members.tokensStop", { count: tokens.length })}</p>
			<ul class="m-0 mt-1 max-h-32 overflow-y-auto pl-5">
				{tokens.map((name, index) => (
					<li key={index}>{name}</li>
				))}
			</ul>
		</>
	);
}

export function RemoveDialog({
	slug,
	member,
	onConfirm,
	onCancel,
}: Readonly<{
	slug: string;
	member: AdminMember;
	onConfirm: () => void;
	onCancel: () => void;
}>) {
	const tokens = useTokensOf(slug, member.id);
	return (
		<ConfirmDialog
			open
			title={t("settings.members.removeTitle")}
			confirmLabel={t("settings.members.removeConfirm")}
			confirmDisabled={tokens === "loading"}
			onConfirm={onConfirm}
			onCancel={onCancel}
		>
			<div class="text-sm text-text-base flex flex-col gap-2 [overflow-wrap:anywhere]">
				<p class="m-0">{t("settings.members.removePrompt", { name: nameOf(member) })}</p>
				<div>
					<TokensThatStop tokens={tokens} />
				</div>
				<p class="m-0">{t("settings.members.removeAlsoEnds")}</p>
				<p class="m-0">{t("settings.members.removeKeeps")}</p>
			</div>
		</ConfirmDialog>
	);
}
