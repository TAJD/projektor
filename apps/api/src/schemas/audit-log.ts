import { z } from "zod";

export const ListAuditLogSchema = z.object({
	entityType: z
		.enum(["member", "credential", "group", "workspace", "project"])
		.optional()
		.meta({ description: "Only rows about this kind of thing (project = access grants only)" }),
	cursor: z
		.string()
		.regex(/^\d+:[\w-]+$/, "Not a cursor from a previous page")
		.optional()
		.meta({
			description:
				"Pagination cursor: pass the previous page's `next` (MCP) or `nextCursor` (REST) unchanged",
		}),
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(100)
		.default(50)
		.meta({ description: "Max rows to return (1–100)" }),
});
