import { renderUiError, t, type UiError } from "../i18n";
import { formatDateTime } from "../lib/date";
import {
	type AccessRequestRole,
	type AccessRequestRow,
	requestDisplayName,
} from "../utils/access-requests";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { Field } from "./ui/Field";
import { FormError } from "./ui/FormError";
import { useConfirm } from "./ui/useConfirm";

const CARD = "border border-border rounded-lg bg-surface p-4 mb-4";
const COUNT_BADGE = "badge-pill bg-accent text-on-accent";
const REMOVED_BADGE = "badge-pill bg-surface border border-border text-text-base";

export interface AccessRequestBusy {
	id: string;
	action: "approve" | "reject";
}

interface AccessRequestsPanelProps {
	requests: AccessRequestRow[];
	groups: ReadonlyArray<{ id: string; name: string }>;
	selectedGroupsFor: (requestId: string) => readonly string[];
	onGroupToggle: (requestId: string, groupId: string, selected: boolean) => void;
	busy: AccessRequestBusy | null;
	allowedRoles: readonly AccessRequestRole[];
	roleFor: (requestId: string) => AccessRequestRole;
	onRoleChange: (requestId: string, role: AccessRequestRole) => void;
	onApprove: (request: AccessRequestRow) => void;
	onReject: (request: AccessRequestRow) => void;
	error?: UiError | null;
	notice?: UiError | null;
	nextCursor?: string | null;
	onLoadMore?: () => void;
	loadingMore?: boolean;
}

function RequestItem({
	request,
	groups,
	selectedGroupIds,
	role,
	allowedRoles,
	busy,
	onGroupToggle,
	onRoleChange,
	onApprove,
	onReject,
}: Readonly<{
	request: AccessRequestRow;
	groups: ReadonlyArray<{ id: string; name: string }>;
	selectedGroupIds: readonly string[];
	role: AccessRequestRole;
	allowedRoles: readonly AccessRequestRole[];
	busy: AccessRequestBusy | null;
	onGroupToggle: (requestId: string, groupId: string, selected: boolean) => void;
	onRoleChange: (requestId: string, role: AccessRequestRole) => void;
	onApprove: (request: AccessRequestRow) => void;
	onReject: (request: AccessRequestRow) => void;
}>) {
	const name = requestDisplayName(request);
	const roleId = `access-request-role-${request.id}`;
	const rowBusy = busy?.id === request.id;
	const busyAction = rowBusy ? busy?.action : null;

	return (
		<li class="border border-border rounded-md bg-bg p-3">
			<div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
				<div class="min-w-0 flex-1">
					<div class="font-medium text-text-base break-words">{name}</div>
					<div class="text-xs text-text-muted break-all">{request.email}</div>
					<div class="mt-1 text-xs text-text-muted">
						{t("accessRequests.panel.requested")}{" "}
						<time dateTime={new Date(request.createdAt * 1000).toISOString()}>
							{formatDateTime(request.createdAt)}
						</time>
					</div>
					{request.previouslyRemovedAt ? (
						<p class="m-0 mt-1 flex flex-wrap items-center gap-1 text-xs text-text-muted">
							<Badge class={REMOVED_BADGE}>{t("accessRequests.panel.previouslyRemoved")}</Badge>
							<span>
								{t("accessRequests.panel.removedOn")}{" "}
								<time dateTime={new Date(request.previouslyRemovedAt * 1000).toISOString()}>
									{formatDateTime(request.previouslyRemovedAt)}
								</time>
							</span>
						</p>
					) : null}
					{request.message ? (
						<div class="mt-2">
							<div class="text-xs font-semibold text-text-muted">
								{t("accessRequests.panel.noteHeading")}
							</div>
							<p class="m-0 mt-1 text-sm text-text-base whitespace-pre-wrap break-words">
								{request.message}
							</p>
						</div>
					) : null}
				</div>

				<div class="flex shrink-0 flex-wrap items-end gap-2 sm:justify-end">
					<Field label={t("accessRequests.panel.role")} htmlFor={roleId} flush class="w-auto">
						<select
							id={roleId}
							class="select-native"
							aria-label={t("accessRequests.panel.roleFor", { name })}
							value={role}
							disabled={rowBusy}
							onChange={(e) =>
								onRoleChange(request.id, (e.target as HTMLSelectElement).value as AccessRequestRole)
							}
						>
							{allowedRoles.map((value) => (
								<option key={value} value={value}>
									{value}
								</option>
							))}
						</select>
					</Field>
					<Button
						variant="primary"
						size="sm"
						disabled={rowBusy}
						aria-label={t("accessRequests.panel.approveFor", { name })}
						onClick={() => onApprove(request)}
					>
						{busyAction === "approve"
							? t("accessRequests.panel.approving")
							: t("accessRequests.panel.approve")}
					</Button>
					<Button
						variant="outline"
						size="sm"
						disabled={rowBusy}
						aria-label={t("accessRequests.panel.rejectFor", { name })}
						onClick={() => onReject(request)}
					>
						{busyAction === "reject"
							? t("accessRequests.panel.rejecting")
							: t("accessRequests.panel.reject")}
					</Button>
				</div>
			</div>
			<fieldset class="mt-3">
				<legend class="mb-1 text-xs font-semibold text-text-muted">
					{t("accessRequests.panel.groupsOptional")}
				</legend>
				{groups.length === 0 ? (
					<p class="m-0 text-xs text-text-muted">{t("accessRequests.panel.noGroups")}</p>
				) : (
					<div class="flex flex-wrap gap-x-3 gap-y-1">
						{groups.map((group) => {
							const checkboxId = `access-request-group-${request.id}-${group.id}`;
							return (
								<label
									key={group.id}
									for={checkboxId}
									class="inline-flex cursor-pointer items-center gap-1.5 text-sm text-text-base"
								>
									<input
										id={checkboxId}
										type="checkbox"
										checked={selectedGroupIds.includes(group.id)}
										disabled={rowBusy}
										aria-label={t("accessRequests.panel.addToGroup", {
											name,
											group: group.name,
										})}
										onChange={(e) =>
											onGroupToggle(request.id, group.id, (e.target as HTMLInputElement).checked)
										}
									/>
									<span>{group.name}</span>
								</label>
							);
						})}
					</div>
				)}
				<p class="m-0 mt-1 text-xs text-text-muted">{t("accessRequests.panel.noGroupHint")}</p>
			</fieldset>
		</li>
	);
}

export default function AccessRequestsPanel(props: AccessRequestsPanelProps) {
	const { ask, dialog } = useConfirm();
	const count = props.requests.length;

	async function confirmReject(request: AccessRequestRow) {
		const name = requestDisplayName(request);
		const ok = await ask({
			title: t("accessRequests.panel.rejectTitle"),
			confirmLabel: t("accessRequests.panel.rejectConfirm"),
			tone: "danger",
			message: t("accessRequests.panel.rejectMessage", { name }),
		});
		if (ok) props.onReject(request);
	}

	return (
		<section class={CARD} aria-labelledby="access-requests-heading">
			<div class="mb-1 flex flex-wrap items-center gap-2">
				<h2 id="access-requests-heading" class="section-title m-0">
					{t("accessRequests.panel.heading")}
				</h2>
				{count > 0 && (
					<Badge class={COUNT_BADGE}>{t("accessRequests.panel.pending", { count })}</Badge>
				)}
			</div>
			<p class="m-0 mb-3 text-xs text-text-muted">{t("accessRequests.panel.description")}</p>

			{props.error && <FormError class="mb-2">{renderUiError(props.error)}</FormError>}
			{props.notice && (
				<p role="status" class="mb-2 text-sm text-text-base">
					{renderUiError(props.notice)}
				</p>
			)}

			{props.requests.length === 0 ? (
				<EmptyState
					title={t("accessRequests.panel.emptyTitle")}
					description={t("accessRequests.panel.emptyDescription")}
					compact
				/>
			) : (
				<ul class="m-0 flex list-none flex-col gap-3 p-0">
					{props.requests.map((request) => (
						<RequestItem
							key={request.id}
							request={request}
							groups={props.groups}
							selectedGroupIds={props.selectedGroupsFor(request.id)}
							role={props.roleFor(request.id)}
							allowedRoles={props.allowedRoles}
							busy={props.busy}
							onGroupToggle={props.onGroupToggle}
							onRoleChange={props.onRoleChange}
							onApprove={props.onApprove}
							onReject={(req) => void confirmReject(req)}
						/>
					))}
				</ul>
			)}

			{props.nextCursor && props.onLoadMore && (
				<div class="mt-3">
					<Button variant="outline" disabled={props.loadingMore} onClick={props.onLoadMore}>
						{props.loadingMore
							? t("accessRequests.panel.loadingMore")
							: t("accessRequests.panel.loadMore")}
					</Button>
				</div>
			)}

			{dialog}
		</section>
	);
}
