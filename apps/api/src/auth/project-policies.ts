import { canCreateProjects, effectiveProjectRole, isWorkspaceAdmin } from "../services/access";
import { ForbiddenError } from "../services/errors";
import type { ServiceCtx } from "../services/types";
import { refusePublicCaller } from "./public-viewer";

// Pre-validation authorization for project creation and update. The service
// functions repeat these checks as the authoritative gate; the operation layer calls
// these before input validation so an unauthorized caller keeps getting a 403 instead
// of schema feedback (PROJ-895) now that project creation/update is not workspace-admin
// only at the operation level.

export async function authorizeProjectCreate(ctx: ServiceCtx): Promise<void> {
	refusePublicCaller(ctx);
	if (!(await canCreateProjects(ctx))) throw new ForbiddenError();
}

export async function authorizeProjectUpdate(ctx: ServiceCtx, raw: unknown): Promise<void> {
	refusePublicCaller(ctx);
	if (isWorkspaceAdmin(ctx.role)) return;
	const id = typeof raw === "object" && raw !== null ? (raw as { id?: unknown }).id : undefined;
	if (typeof id !== "string" || (await effectiveProjectRole(ctx, id)) !== "admin") {
		throw new ForbiddenError();
	}
}
