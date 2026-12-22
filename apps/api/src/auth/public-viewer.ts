import type { PluginContext } from "@projektor/types";
import { ForbiddenError } from "../services/errors";

export const PUBLIC_VIEWER_READ_ONLY = "Anonymous visitors have read-only access";

// PROJ-1210: every anonymous visitor shares one identity, so no row (an owner membership,
// a group grant) may ever let it write.
export function isPublicCaller(ctx: Pick<PluginContext, "auth">): boolean {
	return ctx.auth?.method === "public";
}

export function refusePublicCaller(ctx: Pick<PluginContext, "auth">): void {
	if (isPublicCaller(ctx)) throw new ForbiddenError(PUBLIC_VIEWER_READ_ONLY);
}
