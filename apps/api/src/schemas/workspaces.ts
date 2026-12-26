import { z } from "zod";
import { ScopeSchema } from "../auth/scopes";
import { RoleEnum } from "./common";

export const CreateWorkspaceSchema = z.object({
	name: z
		.string()
		.min(1)
		.max(100)
		.meta({ description: "Human-readable display name for the workspace" }),
	slug: z
		.string()
		.min(2)
		.max(50)
		.regex(/^[a-z0-9-]+$/)
		.meta({ description: 'URL-safe identifier for the workspace (e.g. "my-team")' }),
});

export const UpdateWorkspaceSchema = z.object({
	name: z.string().min(1).max(100).meta({ description: "New display name for the workspace" }),
});

export const InviteMemberSchema = z.object({
	email: z.string().email().meta({ description: "Email address of the user to invite" }),
	role: RoleEnum.default("member").meta({ description: "Role to assign to the invited user" }),
});

export const UpdateRoleSchema = z.object({
	role: RoleEnum.meta({ description: "New role to assign" }),
});

export const UpdateMemberPermissionsSchema = z.object({
	canCreateProjects: z.boolean().meta({
		description: "Allow this member to create projects in the workspace",
	}),
});

export const CreateTokenSchema = z.object({
	name: z.string().min(1).max(100),
	scopes: z.array(ScopeSchema).min(1).default(["read", "write"]),
	expiresInDays: z.number().int().min(1).max(365).optional(),
});

export const UpdateCredentialLimitsSchema = z
	.object({
		maxTokenLifetimeDays: z.number().int().min(1).max(365).optional(),
		credentialLapseDays: z.number().int().min(1).max(90).optional(),
	})
	.refine((v) => v.maxTokenLifetimeDays !== undefined || v.credentialLapseDays !== undefined, {
		message: "Give at least one setting",
	});

export const DeleteWorkspaceInput = z.object({
	workspaceSlug: z.string().meta({ description: "Slug of the workspace to delete" }),
});

export const AccessRequestStatusEnum = z.enum(["pending", "approved", "rejected"]);

export const RequestWorkspaceAccessSchema = z.object({
	workspaceSlug: z
		.string()
		.min(2)
		.max(50)
		.regex(/^[a-z0-9-]+$/)
		.meta({ description: "Slug of the workspace to request access to" }),
	message: z
		.string()
		.trim()
		.max(500)
		.optional()
		.meta({ description: "Optional note for the workspace owner" }),
});

export const GetMyAccessRequestSchema = z.object({
	workspaceSlug: z
		.string()
		.min(2)
		.max(50)
		.regex(/^[a-z0-9-]+$/)
		.meta({ description: "Slug of the workspace to read your own pending request for" }),
});

export const ListAccessRequestsSchema = z.object({
	status: AccessRequestStatusEnum.default("pending").meta({
		description: "Filter requests by status (defaults to pending)",
	}),
	cursor: z
		.string()
		.regex(/^\d+:[A-Za-z0-9-]+$/)
		.optional()
		.meta({
			description:
				"Pagination cursor: pass the previous page's `nextCursor` (REST) or `next` (MCP) unchanged",
		}),
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(100)
		.default(50)
		.meta({ description: "Max requests to return (1–100, default 50)" }),
});

export const ApproveAccessRequestSchema = z.object({
	id: z.string().min(1).meta({ description: "ID of the pending access request to approve" }),
	role: RoleEnum.default("member").meta({
		description: "Workspace role to assign when approving the request",
	}),
	groupIds: z.array(z.string().min(1)).max(200).optional().meta({
		description:
			"Optional group IDs in this workspace to add the approved user to. Pass none to let the person join the workspace without any group access.",
	}),
});

export const RejectAccessRequestSchema = z.object({
	id: z.string().min(1).meta({ description: "ID of the pending access request to reject" }),
});

export const GetAccessRequestCountSchema = z.object({
	status: AccessRequestStatusEnum.default("pending").meta({
		description: "Count requests with this status (defaults to pending)",
	}),
});

const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const UpdateWorkspaceBrandSchema = z
	.object({
		displayName: z
			.string()
			.min(1)
			.max(100)
			.nullable()
			.optional()
			.meta({ description: "Workspace display name override" }),
		accent: HexColor.nullable()
			.optional()
			.meta({ description: "Accent color as a hex string, e.g. #ff8800" }),
		onAccent: HexColor.nullable().optional().meta({
			description: "Text/icon color to use on top of the accent color, as a hex string",
		}),
		fontFamily: z
			.string()
			.min(1)
			.max(100)
			.nullable()
			.optional()
			.meta({ description: "CSS font-family override" }),
		fontUrl: z
			.string()
			.url()
			.refine((v) => v.startsWith("https://"), "fontUrl must be an https:// URL")
			.nullable()
			.optional()
			.meta({ description: "URL of a stylesheet defining fontFamily" }),
	})
	.strict();
