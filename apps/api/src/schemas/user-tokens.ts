import { z } from "zod";
import { ScopeSchema } from "../auth/scopes";

export const CreateUserTokenSchema = z.object({
	name: z.string().min(1).max(100),
	// Optional: omit for a user-scoped token (works across all the user's workspaces)
	workspaceId: z.string().uuid().optional(),
	scopes: z.array(ScopeSchema).min(1),
	expiresAt: z.number().int().positive().optional(),
});

export const ListAllUserTokensSchema = z.object({
	cursor: z
		.string()
		.regex(/^\d+:[\w-]+$/, "Not a cursor from a previous page")
		.optional(),
	limit: z.coerce.number().int().min(1).max(100).default(50),
});
