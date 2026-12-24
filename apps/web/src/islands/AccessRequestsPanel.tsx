import { formatDateTime } from "../lib/date";
import {
	ACCESS_REQUEST_ROLE_LABELS,
	ACCESS_REQUEST_ROLES,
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
	roleFor: (requestId: string) => AccessRequestRole;
	onRoleChange: (requestId: string, role: AccessRequestRole) => void;
	onApprove: (request: AccessRequestRow) => void;
	onReject: (request: AccessRequestRow) => void;
	error?: string | null;
	notice?: string | null;
	nextCursor?: string | null;
	onLoadMore?: () => void;
	loadingMore?: boolean;
}

function RequestItem({
	request,
	groups,
	selectedGroupIds,
	role,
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
						Requested{" "}
						<time dateTime={new Date(request.createdAt * 1000).toISOString()}>
							{formatDateTime(request.createdAt)}
						</time>
					</div>
					{request.previouslyRemovedAt ? (
						<p class="m-0 mt-1 flex flex-wrap items-center gap-1 text-xs text-text-muted">
							<Badge class={REMOVED_BADGE}>Previously removed</Badge>
							<span>
								Removed from this workspace on{" "}
								<time dateTime={new Date(request.previouslyRemovedAt * 1000).toISOString()}>
									{formatDateTime(request.previouslyRemovedAt)}
								</time>
							</span>
						</p>
					) : null}
					{request.message ? (
						<div class="mt-2">
							<div class="text-xs font-semibold text-text-muted">Note from requester</div>
							<p class="m-0 mt-1 text-sm text-text-base whitespace-pre-wrap break-words">
								{request.message}
							</p>
						</div>
					) : null}
				</div>

				<div class="flex shrink-0 flex-wrap items-end gap-2 sm:justify-end">
					<Field label="Role" htmlFor={roleId} flush class="w-auto">
						<select
							id={roleId}
							class="select-native"
							aria-label={`Role for ${name}`}
							value={role}
							disabled={rowBusy}
							onChange={(e) =>
								onRoleChange(request.id, (e.target as HTMLSelectElement).value as AccessRequestRole)
							}
						>
							{ACCESS_REQUEST_ROLES.map((value) => (
								<option key={value} value={value}>
									{ACCESS_REQUEST_ROLE_LABELS[value]}
								</option>
							))}
						</select>
					</Field>
					<Button
						variant="primary"
						size="sm"
						disabled={rowBusy}
						aria-label={`Approve ${name}`}
						onClick={() => onApprove(request)}
					>
						{busyAction === "approve" ? "Approving…" : "Approve"}
					</Button>
					<Button
						variant="outline"
						size="sm"
						disabled={rowBusy}
						aria-label={`Reject ${name}`}
						onClick={() => onReject(request)}
					>
						{busyAction === "reject" ? "Rejecting…" : "Reject"}
					</Button>
				</div>
			</div>
			<fieldset class="mt-3">
				<legend class="mb-1 text-xs font-semibold text-text-muted">Groups (optional)</legend>
				{groups.length === 0 ? (
					<p class="m-0 text-xs text-text-muted">No groups in this workspace yet.</p>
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
										aria-label={`Add ${name} to group ${group.name}`}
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
				<p class="m-0 mt-1 text-xs text-text-muted">
					Selecting no group is allowed: the person will join the workspace but won't see any
					projects until they're added to a group or given direct access.
				</p>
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
			title: "Reject this access request?",
			confirmLabel: "Reject request",
			tone: "danger",
			message: (
				<>
					<strong>{name}</strong> will not be added to the workspace and will need to wait 24 hours
					before requesting access again.
				</>
			),
		});
		if (ok) props.onReject(request);
	}

	return (
		<section class={CARD} aria-labelledby="access-requests-heading">
			<div class="mb-1 flex flex-wrap items-center gap-2">
				<h2 id="access-requests-heading" class="section-title m-0">
					Pending access requests
				</h2>
				{count > 0 && <Badge class={COUNT_BADGE}>{count} pending</Badge>}
			</div>
			<p class="m-0 mb-3 text-xs text-text-muted">
				People who asked to join this workspace. Approving adds them to the workspace; rejecting
				starts a 24-hour wait before they can ask again.
			</p>

			{props.error && <FormError class="mb-2">{props.error}</FormError>}
			{props.notice && (
				<p role="status" class="mb-2 text-sm text-text-base">
					{props.notice}
				</p>
			)}

			{props.requests.length === 0 ? (
				<EmptyState
					title="No pending access requests."
					description="When someone asks to join this workspace, their request will appear here."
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
						{props.loadingMore ? "Loading…" : "Load more requests"}
					</Button>
				</div>
			)}

			{dialog}
		</section>
	);
}
