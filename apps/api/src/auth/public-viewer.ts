import type { ServiceContext } from "@projektor/types";
import { ForbiddenError } from "../services/errors";

export const PUBLIC_VIEWER_READ_ONLY = "Anonymous visitors have read-only access";

// PROJ-373: the shared identity anonymous requests are provisioned as when
// PUBLIC_READ_ONLY is on. Fixed and well-known — there's exactly one, since
// anonymous callers share no session to distinguish them by.
export const PUBLIC_VIEWER_EMAIL = "public-viewer@projektor.local";

// PROJ-1210: every anonymous visitor shares one identity, so no row (an owner membership,
// a group grant) may ever let it write.
export function isPublicCaller(ctx: Pick<ServiceContext, "auth">): boolean {
	return ctx.auth?.method === "public";
}

export function refusePublicCaller(ctx: Pick<ServiceContext, "auth">): void {
	if (isPublicCaller(ctx)) throw new ForbiddenError(PUBLIC_VIEWER_READ_ONLY);
}
