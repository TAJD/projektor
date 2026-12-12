import { GetResourceLimitsSchema } from "../schemas/resource-limits";
import { getResourceLimits } from "../services/resource-limits";
import { defineOperation } from "./define";

const base = {
	domain: "resource-limits",
	keywords: ["cloudflare", "limits", "usage", "quota", "free plan", "d1", "kv", "r2"],
};

export const resourceLimitsOperations = [
	defineOperation({
		...base,
		id: "get_resource_limits",
		method: "GET",
		path: "/api/admin/resource-limits",
		tier: "read",
		minRole: "admin",
		summary:
			"Current usage and Free-plan limits for the Cloudflare resources this deployment uses (Workers, D1, KV, R2, Durable Objects, Access)",
		input: GetResourceLimitsSchema,
		run: (ctx) => getResourceLimits(ctx),
	}),
];
