export const accessRequests = {
	"accessRequests.errors.alreadyMember": "You're already a member of this workspace.",
	"accessRequests.errors.alreadyPending": "You already have a pending request for this workspace.",
	"accessRequests.errors.conflict": "That request conflicts with the workspace's current state.",
	"accessRequests.errors.forbiddenRequester":
		"You can't request access to this workspace from this session.",
	"accessRequests.errors.notFound":
		'No workspace found for "{workspaceSlug}". Check the slug and try again.',
	"accessRequests.errors.rejectedCooldown":
		"This workspace recently rejected your request. You can request access again after {date}.",
	"accessRequests.errors.reviewFailed": "The action failed.",
	"accessRequests.errors.reviewFailedStatus": "The action failed ({status}).",
	"accessRequests.errors.reviewForbidden":
		"Only workspace owners and admins can review access requests.",
	"accessRequests.errors.reviewNotFound": "That access request no longer exists.",
	"accessRequests.errors.sendFailed": "Could not send the request.",
	"accessRequests.errors.sendFailedStatus": "Could not send the request ({status}).",
	"accessRequests.form.description":
		"Enter the workspace slug (the short name in its URL) and an optional note for the owner or admin. Submitting a request does not grant access; an owner or admin has to approve it.",
	"accessRequests.form.heading": "Ask to join a workspace",
	"accessRequests.form.messageHelp": "Optional — a short reason helps the owner or admin decide.",
	"accessRequests.form.messageLabel": "Note for the owner or admin (optional)",
	"accessRequests.form.messagePlaceholder": "Tell the owner or admin why you need access",
	"accessRequests.form.slugHelp": "The short name from the workspace URL, for example projektor.",
	"accessRequests.form.slugInvalid": "Use 2–50 lowercase letters, numbers or dashes.",
	"accessRequests.form.slugLabel": "Workspace slug",
	"accessRequests.form.slugPlaceholder": "projektor",
	"accessRequests.form.slugRequired": "Enter the workspace slug.",
	"accessRequests.form.submit": "Request access",
	"accessRequests.form.submitting": "Sending request…",
	"accessRequests.home.loadError": "Failed to load your workspaces: {error}",
	"accessRequests.home.loading": "Loading your workspaces…",
	"accessRequests.home.requestDescription":
		"You’re signed in but not a member of this workspace yet. Ask an owner or admin to add you.",
	"accessRequests.home.requestTitle": "Request workspace access",
	"accessRequests.home.tryAgain": "Try again",
	"accessRequests.nav.label":
		"{count, plural, one {# pending access request — review} other {# pending access requests — review}}",
	"accessRequests.notice.alreadyHandled":
		"That request was already handled. The list has been refreshed.",
	"accessRequests.notice.approved": "Approved {name} as {role}.",
	"accessRequests.notice.approvedWithGroups":
		"Approved {name} as {role} and added to {count, plural, one {# group} other {# groups}}.",
	"accessRequests.notice.rejected": "Rejected the request from {name}.",
	"accessRequests.panel.addToGroup": "Add {name} to group {group}",
	"accessRequests.panel.approve": "Approve",
	"accessRequests.panel.approveFor": "Approve {name}",
	"accessRequests.panel.approving": "Approving…",
	"accessRequests.panel.description":
		"People who asked to join this workspace. Approving adds them to the workspace; rejecting starts a 24-hour wait before they can ask again.",
	"accessRequests.panel.emptyDescription":
		"When someone asks to join this workspace, their request will appear here.",
	"accessRequests.panel.emptyTitle": "No pending access requests.",
	"accessRequests.panel.groupsOptional": "Groups (optional)",
	"accessRequests.panel.heading": "Pending access requests",
	"accessRequests.panel.loadMore": "Load more requests",
	"accessRequests.panel.loadingMore": "Loading…",
	"accessRequests.panel.noGroupHint":
		"Selecting no group is allowed: the person will join the workspace but won't see any projects until they're added to a group or given direct access.",
	"accessRequests.panel.noGroups": "No groups in this workspace yet.",
	"accessRequests.panel.noteHeading": "Note from requester",
	"accessRequests.panel.pending": "{count} pending",
	"accessRequests.panel.previouslyRemoved": "Previously removed",
	"accessRequests.panel.reject": "Reject",
	"accessRequests.panel.rejectConfirm": "Reject request",
	"accessRequests.panel.rejectFor": "Reject {name}",
	"accessRequests.panel.rejecting": "Rejecting…",
	"accessRequests.panel.rejectMessage":
		"{name} will not be added to the workspace and will need to wait 24 hours before requesting access again.",
	"accessRequests.panel.rejectTitle": "Reject this access request?",
	"accessRequests.panel.removedOn": "Removed from this workspace on",
	"accessRequests.panel.requested": "Requested",
	"accessRequests.panel.role": "Role",
	"accessRequests.panel.roleFor": "Role for {name}",
	"accessRequests.pending.already":
		"You already asked to join {workspace}. A workspace owner or admin needs to approve it before you can access it.",
	"accessRequests.pending.alreadyTitle": "Access request already pending",
	"accessRequests.pending.note": "Your note: {message}",
	"accessRequests.pending.pending":
		"Your request to join {workspace} is pending. A workspace owner or admin needs to approve it before you can access it.",
	"accessRequests.pending.requestAnother": "Request a different workspace",
	"accessRequests.pending.sentAt": "Sent {date}.",
	"accessRequests.pending.sentTitle": "Access request sent",
} as const;

export type AccessRequestsKey = keyof typeof accessRequests;
