import type { AuthInfo, HonoEnv, PluginContext, Role } from "@projektor/types";
import type { Context } from "hono";
import { suppliedOAuthHelpers } from "../lib/oauth-helpers";
import { DEFAULT_ACTIVITY_RETENTION_DAYS, parseRetentionDays } from "../lib/retention";
import { mcpUsageQuery } from "../lib/usage";
import { parseFileClaimTtlSeconds } from "./file-claims";
import { revokeWorkspaceGrants } from "./oauth";
import { parseEmailSet } from "./provisioning";

// PROJ-889: one context type for REST and MCP — defined in @projektor/types as
// PluginContext (so MCPTool handlers receive it without casts) and aliased here.
export type ServiceCtx = PluginContext;

export function isDeploymentAdmin(env: HonoEnv["Bindings"], email: string | undefined): boolean {
	return email !== undefined && parseEmailSet(env.ADMIN_EMAILS).has(email.toLowerCase());
}

export function ctxFromHono(c: Context<HonoEnv>): ServiceCtx {
	const workspace = c.get("workspace") as { id: string; name: string; slug: string };
	const user = c.get("user") as { id: string; email?: string };
	const auth = c.get("auth") as AuthInfo | undefined;
	// PROJ-1210: services check ctx.role directly, so clamp it here as well as in access.ts.
	const role = auth?.method === "public" ? "viewer" : (c.get("role") as Role | undefined);
	const authKind = c.get("authKind") as "human" | "agent" | undefined;
	return {
		db: c.env.DB,
		kv: c.env.KV,
		r2: c.env.R2,
		workspaceId: workspace.id,
		workspaceSlug: workspace.slug,
		workspaceName: workspace.name,
		userId: user.id,
		role,
		authKind,
		auth,
		tokenWorkspaceId: c.get("tokenWorkspaceId") ?? undefined,
		workspaceHub: c.env.WORKSPACE_HUB,
		waitUntil: c.executionCtx?.waitUntil ? (p) => c.executionCtx.waitUntil(p) : undefined,
		revokeUserConnectors: async (userId, onRevoked) => {
			await revokeWorkspaceGrants(suppliedOAuthHelpers(c.env), userId, workspace.id, onRevoked);
		},
		// PROJ-928 fix-up: parsed once here (never the raw env — see PluginContext.config's
		// doc comment for why) so REST and MCP (both build their ctx via ctxFromHono) agree.
		config: {
			activityRetentionDays: parseRetentionDays(
				c.env.ACTIVITY_RETENTION_DAYS,
				DEFAULT_ACTIVITY_RETENTION_DAYS
			),
			fileClaimTtlSeconds: parseFileClaimTtlSeconds(c.env.FILE_CLAIM_TTL_SECONDS),
			mcpUsage: mcpUsageQuery(c.env, workspace.id),
			defaultWorkspaceSlug: c.env.DEFAULT_WORKSPACE_SLUG ?? "projektor",
			deploymentAdmin: isDeploymentAdmin(c.env, user.email),
		},
	};
}
