import { z } from "zod";
import { ScopeSchema } from "../auth/scopes";

export const CreateUserTokenSchema = z.object({
	name: z.string().min(1).max(100),
	displayName: z.string().max(100).nullable().optional(),
	// Optional: omit for a user-scoped token (works across all the user's workspaces)
	workspaceId: z.string().uuid().optional(),
	scopes: z.array(ScopeSchema).min(1),
	expiresAt: z.number().int().positive().optional(),
});

export const UpdateUserTokenSchema = z
	.object({
		name: z.string().trim().min(1).max(100).optional(),
		displayName: z.string().max(100).nullable().optional(),
	})
	.refine((v) => v.name !== undefined || v.displayName !== undefined, {
		message: "Provide name or displayName to update",
	});
