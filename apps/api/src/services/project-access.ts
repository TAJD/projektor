import { drizzle, schema } from "@projektor/db";
import { and, asc, eq, ne } from "drizzle-orm";
import { PUBLIC_VIEWER_EMAIL, refusePublicCaller } from "../auth/public-viewer";
import {
	ListProjectAccessSchema,
	RemoveProjectAccessSchema,
	SetProjectAccessSchema,
} from "../schemas/projects";
import { assertProjectAccess, requireWorkspaceMember } from "./access";
import { recordActivity } from "./activity";
import { ForbiddenError, ValidationError } from "./errors";
import { resolveProjectIdParam } from "./projects";
import { revalidateRealtimeAccess } from "./realtime";
import type { ServiceCtx } from "./types";

// Direct project-level access grants (project_access_grants). Workspace owner/admin
// or a project admin may manage them for one project; workspace-wide group grants
// stay owner/admin-only in the groups domain.

async function requireProjectAccessManager(ctx: ServiceCtx, projectParam: string): Promise<string> {
	refusePublicCaller(ctx);
	const projectId = await resolveProjectIdParam(ctx, projectParam);
	const role = await assertProjectAccess(ctx, projectId, "read", {
		notFoundMessage: "Project not found",
	});
	if (role !== "owner" && role !== "admin") {
		throw new ForbiddenError("Managing project access needs admin on the project");
	}
	return projectId;
}

export async function listProjectAccess(ctx: ServiceCtx, raw: unknown) {
	const parsed = ListProjectAccessSchema.safeParse(raw);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const projectId = await requireProjectAccessManager(ctx, parsed.data.projectId);

	const orm = drizzle(ctx.db, { schema });
	const grants = await orm
		.select({
			userId: schema.projectAccessGrants.userId,
			email: schema.users.email,
			name: schema.users.name,
			role: schema.projectAccessGrants.role,
		})
		.from(schema.projectAccessGrants)
		.innerJoin(schema.users, eq(schema.users.id, schema.projectAccessGrants.userId))
		.where(eq(schema.projectAccessGrants.projectId, projectId))
		.orderBy(asc(schema.users.name), asc(schema.users.email));
	return { grants };
}

export async function setProjectAccess(ctx: ServiceCtx, raw: unknown) {
	refusePublicCaller(ctx);
	const parsed = SetProjectAccessSchema.safeParse(raw);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { userId, role } = parsed.data;
	const projectId = await requireProjectAccessManager(ctx, parsed.data.projectId);
	await requireWorkspaceMember(ctx, userId, "userId");

	const orm = drizzle(ctx.db, { schema });
	const target = await orm
		.select({ email: schema.users.email })
		.from(schema.users)
		.where(eq(schema.users.id, userId))
		.get();
	// Publishing to anonymous visitors is a grant to the "Public viewers" group, not a
	// direct grant to the shared public-viewer account. A project admin must not be able
	// to make a project public by granting that account directly.
	if (target?.email === PUBLIC_VIEWER_EMAIL) {
		throw new ForbiddenError(
			"Grant the project to the Public viewers group instead of the public viewer account"
		);
	}
	const granted = await orm
		.insert(schema.projectAccessGrants)
		.values({ projectId, userId, role })
		.onConflictDoUpdate({
			target: [schema.projectAccessGrants.projectId, schema.projectAccessGrants.userId],
			set: { role },
			setWhere: ne(schema.projectAccessGrants.role, role),
		});
	if (granted.meta.changes === 0) return { ok: true };
	await revalidateRealtimeAccess(ctx);
	await recordActivity(ctx, {
		entityType: "project",
		entityId: projectId,
		action: "updated",
		diff: { grant: { userId, role } },
	});
	return { ok: true };
}

export async function removeProjectAccess(ctx: ServiceCtx, raw: unknown) {
	refusePublicCaller(ctx);
	const parsed = RemoveProjectAccessSchema.safeParse(raw);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const projectId = await requireProjectAccessManager(ctx, parsed.data.projectId);

	const orm = drizzle(ctx.db, { schema });
	const removed = await orm
		.delete(schema.projectAccessGrants)
		.where(
			and(
				eq(schema.projectAccessGrants.projectId, projectId),
				eq(schema.projectAccessGrants.userId, parsed.data.userId)
			)
		);
	if (removed.meta.changes === 0) return { ok: true };
	await revalidateRealtimeAccess(ctx);
	await recordActivity(ctx, {
		entityType: "project",
		entityId: projectId,
		action: "updated",
		diff: { revokedGrant: parsed.data.userId },
	});
	return { ok: true };
}
