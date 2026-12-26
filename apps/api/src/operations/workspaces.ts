import { z } from "zod";
import { refusePublicCaller } from "../auth/public-viewer";
import { DESTRUCTIVE, PLAIN_WRITE } from "../mcp/annotations";
import { capPage, toPage } from "../mcp/serialize";
import { ListAuditLogSchema } from "../schemas/audit-log";
import {
	ApproveAccessRequestSchema,
	CreateWorkspaceSchema,
	DeleteWorkspaceInput,
	GetAccessRequestCountSchema,
	GetMyAccessRequestSchema,
	InviteMemberSchema,
	ListAccessRequestsSchema,
	RejectAccessRequestSchema,
	RequestWorkspaceAccessSchema,
	UpdateMemberPermissionsSchema,
	UpdateRoleSchema,
	UpdateWorkspaceBrandSchema,
	UpdateWorkspaceSchema,
} from "../schemas/workspaces";
import {
	approveAccessRequest,
	getAccessRequestCount,
	getMyAccessRequest,
	listAccessRequests,
	rejectAccessRequest,
	requestWorkspaceAccess,
} from "../services/access-requests";
import { listAuditLog } from "../services/audit-log";
import { ForbiddenError } from "../services/errors";
import type { ServiceCtx } from "../services/types";
import {
	createWorkspace,
	deleteWorkspace,
	getWorkspaceBrand,
	getWorkspaceWithMembers,
	inviteMember,
	listWorkspaces,
	removeMember,
	requireMayCreateWorkspace,
	updateMemberPermissions,
	updateMemberRole,
	updateWorkspace,
	updateWorkspaceBrand,
} from "../services/workspaces";
import { defineOperation } from "./define";

const base = {
	domain: "workspaces",
	keywords: ["workspace", "organisation", "tenant", "member", "invite", "team", "brand"],
};

const WS = "/api/workspaces/:slug";

function current(ctx: ServiceCtx) {
	const { workspaceId: id, workspaceSlug: slug, workspaceName: name } = ctx;
	if (slug === undefined || name === undefined) throw new Error("workspace context missing");
	return { id, slug, name };
}

export const workspaceOperations = [
	defineOperation({
		...base,
		id: "list_workspaces",
		method: "GET",
		path: "/api/workspaces",
		tier: "read",
		workspace: false,
		summary:
			"List all workspaces the authenticated user belongs to, with their role in each. A token " +
			"or connected app confined to one workspace sees only that one",
		input: z.object({}),
		run: (ctx) => listWorkspaces(ctx.db, ctx.userId, ctx.tokenWorkspaceId),
	}),
	defineOperation({
		...base,
		id: "create_workspace",
		method: "POST",
		path: "/api/workspaces",
		tier: "write",
		workspace: false,
		status: 201,
		summary:
			"Create a new workspace and add the caller as owner. Seeds default task types, statuses, and custom fields. " +
			"Refused for a token or connected app confined to one workspace, and for a caller who " +
			"belongs to no workspace and is not a deployment admin (ADMIN_EMAILS).",
		input: CreateWorkspaceSchema,
		run: async (ctx, input) => {
			refusePublicCaller(ctx);
			if (ctx.tokenWorkspaceId) {
				throw new ForbiddenError("This credential is confined to one workspace");
			}
			await requireMayCreateWorkspace(ctx);
			const authorKind = ctx.authKind ?? ctx.auth?.kind ?? null;
			return createWorkspace(ctx.db, ctx.userId, input, {
				actor: { userId: ctx.userId, authorKind, agentName: null },
			});
		},
	}),
	defineOperation({
		...base,
		id: "delete_workspace",
		method: "DELETE",
		path: "/api/workspaces/:workspaceSlug",
		tier: "destructive",
		minRole: "owner",
		summary:
			"Permanently delete a workspace. Owner-only. The default workspace cannot be deleted. " +
			"All projects must be removed first.",
		input: DeleteWorkspaceInput,
		run: (ctx, { workspaceSlug }) =>
			deleteWorkspace(ctx, workspaceSlug, ctx.config?.defaultWorkspaceSlug ?? "projektor"),
	}),
	defineOperation({
		...base,
		id: "update_workspace",
		method: "PATCH",
		path: WS,
		tier: "write",
		minRole: "admin",
		summary: "Rename the current workspace. Admin+ only.",
		input: UpdateWorkspaceSchema,
		run: (ctx, input) => updateWorkspace(ctx, input),
	}),
	defineOperation({
		...base,
		id: "list_members",
		method: "GET",
		path: WS,
		tier: "read",
		summary: "List all members of the current workspace with their roles",
		input: z.object({}),
		run: (ctx) => getWorkspaceWithMembers(ctx, current(ctx)),
		mcpResult: (result) => (result as { members: unknown }).members,
	}),
	defineOperation({
		...base,
		id: "invite_member",
		method: "POST",
		path: `${WS}/members`,
		tier: "write",
		annotations: PLAIN_WRITE,
		minRole: "admin",
		status: 201,
		summary:
			"Invite a user to the workspace by email. Admin+ only: an admin can invite only a member or viewer, an owner any role. Only an owner can re-invite someone who was removed. Creates the user record if they do not exist yet.",
		input: InviteMemberSchema,
		run: (ctx, input) => inviteMember(ctx, input),
	}),
	defineOperation({
		...base,
		id: "remove_member",
		method: "DELETE",
		path: `${WS}/members/:userId`,
		tier: "destructive",
		minRole: "owner",
		summary:
			"Remove a member from the workspace. Owner only. Cannot remove yourself or the last owner.",
		input: z.object({
			userId: z.string().min(1).meta({ description: "ID of the user to remove" }),
		}),
		run: (ctx, { userId }) => removeMember(ctx, userId),
	}),
	defineOperation({
		...base,
		id: "update_member_role",
		method: "PATCH",
		path: `${WS}/members/:userId`,
		tier: "write",
		annotations: DESTRUCTIVE,
		minRole: "owner",
		summary: "Change a workspace member's role. Owner only. The last owner can't be demoted.",
		input: UpdateRoleSchema.extend({
			userId: z.string().min(1).meta({ description: "ID of the user whose role to change" }),
		}),
		run: (ctx, { userId, ...fields }) => updateMemberRole(ctx, userId, fields),
	}),
	defineOperation({
		...base,
		id: "update_member_permissions",
		method: "PATCH",
		path: `${WS}/members/:userId/permissions`,
		tier: "write",
		minRole: "admin",
		summary:
			"Grant or revoke a workspace member's ability to create projects (owner/admin only). " +
			"Does not change their role, groups, or existing project access; off by default.",
		input: UpdateMemberPermissionsSchema.extend({
			userId: z.string().min(1).meta({ description: "ID of the member whose permissions change" }),
		}),
		run: (ctx, { userId, ...fields }) => updateMemberPermissions(ctx, userId, fields),
	}),
	defineOperation({
		...base,
		keywords: [...base.keywords, "audit", "history", "access", "token", "security"],
		id: "list_audit_log",
		method: "GET",
		path: `${WS}/audit-log`,
		tier: "read",
		minRole: "admin",
		summary:
			"Who changed access to this workspace, newest first: members, API tokens and connected apps, " +
			"groups, and project grants. Owner/admin only. Returns {items, next?, retentionDays}; pass next " +
			"back as cursor. retentionDays is how long rows are kept. " +
			"names and emails resolve the user ids in actorId and diff. actorId is null for automatic joins (diff.reason says why).",
		input: ListAuditLogSchema,
		run: (ctx, input) => listAuditLog(ctx, input),
		mcpResult: (result) => {
			const page = result as Awaited<ReturnType<typeof listAuditLog>>;
			return toPage(page.items, page.nextCursor, { retentionDays: page.retentionDays });
		},
	}),
	defineOperation({
		...base,
		id: "get_workspace_brand",
		method: "GET",
		path: `${WS}/brand`,
		tier: "read",
		summary:
			"Get the current workspace's white-label branding overrides (display name, accent colors, logo, font). Unset fields are null.",
		input: z.object({}),
		run: (ctx) => getWorkspaceBrand(ctx, current(ctx).slug),
	}),
	defineOperation({
		...base,
		id: "update_workspace_brand",
		method: "PATCH",
		path: `${WS}/brand`,
		tier: "write",
		minRole: "admin",
		summary:
			"Update the current workspace's white-label branding overrides. Admin+ only. Pass a field as null to clear it back to the deploy-level default; omit a field to leave it unchanged.",
		input: UpdateWorkspaceBrandSchema,
		run: (ctx, input) => updateWorkspaceBrand(ctx, current(ctx).slug, input),
	}),
	defineOperation({
		...base,
		id: "request_workspace_access",
		method: "POST",
		path: "/api/access-requests",
		tier: "write",
		workspace: false,
		status: 201,
		summary:
			"Submit an explicit access request for a workspace by slug. Does not grant membership. " +
			"Users who do not yet belong to any workspace must use REST (POST /api/access-requests), because MCP endpoints (/mcp/:workspaceId) require membership in that endpoint's workspace; an existing workspace member using a user-scoped credential can also call this tool over MCP to request access to another workspace. " +
			"Refused for anonymous visitors, workspace-confined credentials, existing members, duplicate pending requests, or a request made within 24 hours of the latest rejection for this workspace (the refusal carries retryAt/retryAfterSeconds).",
		input: RequestWorkspaceAccessSchema,
		run: (ctx, input) => requestWorkspaceAccess(ctx, input),
	}),
	defineOperation({
		...base,
		id: "get_my_access_request",
		method: "GET",
		path: "/api/access-requests/mine",
		tier: "read",
		workspace: false,
		summary:
			"Read the caller's own pending access request for a workspace. Returns {request: null} when none exists. " +
			"Never returns another user's request and needs no membership in the target workspace. " +
			"Users who do not yet belong to any workspace must use REST (GET /api/access-requests/mine?workspaceSlug=...), because MCP endpoints (/mcp/:workspaceId) require membership in that endpoint's workspace. " +
			"A token or connected app confined to one workspace is refused, matching request_workspace_access. " +
			"An invalid slug is a validation error; an unknown workspace is a 404.",
		input: GetMyAccessRequestSchema,
		run: (ctx, input) => getMyAccessRequest(ctx, input),
	}),
	defineOperation({
		...base,
		id: "list_access_requests",
		method: "GET",
		path: `${WS}/access-requests`,
		tier: "read",
		minRole: "admin",
		summary:
			"List access requests for the current workspace (defaults to pending), oldest first and paged with limit/cursor (default 50, max 100). Each row includes previouslyRemovedAt when an owner removed the requester from this workspace before. Owners and admins only; never exposes users who have not requested access to this workspace. Returns {items, nextCursor} on REST and {items, next} over MCP.",
		input: ListAccessRequestsSchema,
		run: (ctx, input) => listAccessRequests(ctx, input),
		mcpResult: (result) => {
			const page = result as {
				items: Array<{ createdAt: number; id: string }>;
				nextCursor: string | null;
			};
			return capPage(toPage(page.items, page.nextCursor), {
				cursorOf: (i) => {
					const item = page.items[i];
					return item ? `${item.createdAt}:${item.id}` : undefined;
				},
			});
		},
	}),
	defineOperation({
		...base,
		id: "get_access_request_count",
		method: "GET",
		path: `${WS}/access-requests/count`,
		tier: "read",
		minRole: "admin",
		summary:
			"Count access requests for the current workspace (defaults to pending) without returning the rows. Owners and admins only. Returns {count}.",
		input: GetAccessRequestCountSchema,
		run: (ctx, input) => getAccessRequestCount(ctx, input),
	}),
	defineOperation({
		...base,
		id: "approve_access_request",
		method: "POST",
		path: `${WS}/access-requests/:id/approve`,
		tier: "write",
		annotations: PLAIN_WRITE,
		minRole: "admin",
		summary:
			"Approve a pending access request for the current workspace and add the requester as a member with the chosen role and optional groupIds (groups in this workspace; none is allowed, and a member with no group or direct grant sees no projects). Owners and admins can approve; admins may only assign member or viewer. Clears stale direct project grants before the membership insert, plus stale group rows and the removal tombstone. Writes the approval as a member join in the audit log, recording the assigned role, selected groups, request provenance and any prior removal of the requester.",
		input: ApproveAccessRequestSchema,
		run: (ctx, input) => approveAccessRequest(ctx, input),
	}),
	defineOperation({
		...base,
		id: "reject_access_request",
		method: "POST",
		path: `${WS}/access-requests/:id/reject`,
		tier: "write",
		annotations: PLAIN_WRITE,
		minRole: "admin",
		summary:
			"Reject a pending access request for the current workspace without granting membership. The requester must wait 24 hours after a rejection before requesting this workspace again. Owners and admins only.",
		input: RejectAccessRequestSchema,
		run: (ctx, input) => rejectAccessRequest(ctx, input),
	}),
];
