import { drizzle, schema } from "@projektor/db";
import type { Role } from "@projektor/types";
import { and, asc, eq, ne } from "drizzle-orm";
import { PUBLIC_VIEWER_EMAIL, refusePublicCaller } from "../auth/public-viewer";
import {
	ListProjectAccessSchema,
	RemoveProjectAccessSchema,
	SetProjectAccessSchema,
} from "../schemas/projects";
import {
	assertProjectAccess,
	isWorkspaceAdmin,
	requireWorkspaceMember,
	strongestGrant,
} from "./access";
import { recordActivity } from "./activity";
import { ForbiddenError, ValidationError } from "./errors";
import { resolveProjectIdParam } from "./projects";
import { revalidateRealtimeAccess } from "./realtime";
import type { ServiceCtx } from "./types";

// Direct project-level access grants (project_access_grants). Workspace owner/admin
// or a project admin may manage them for one project; workspace-wide group grants
// stay owner/admin-only in the groups domain.

type GrantRole = "viewer" | "member" | "admin";

export type AccessSource =
	| { kind: "group"; groupId: string; groupName: string; role: GrantRole }
	| { kind: "direct"; role: GrantRole };

interface GrantRow {
	userId: string;
	projectId: string;
	projectKey: string;
	projectName: string;
	role: GrantRole;
	groupId: string | null;
	groupName: string | null;
}

/** Every grant in the workspace, or on one of its projects, grouped by user then project. */
async function grantsByUser(ctx: ServiceCtx, projectId?: string) {
	const only = (column: string) => (projectId ? `AND ${column} = ?2` : "");
	const { results } = await ctx.db
		.prepare(
			`SELECT * FROM (
			 SELECT ugm.user_id AS userId, p.id AS projectId, p.key AS projectKey,
			        p.name AS projectName, gpg.role AS role, ug.id AS groupId, ug.name AS groupName
			   FROM group_project_grants gpg
			   JOIN user_groups ug ON ug.id = gpg.group_id AND ug.workspace_id = ?1
			   JOIN user_group_members ugm ON ugm.group_id = gpg.group_id
			   JOIN projects p ON p.id = gpg.project_id AND p.workspace_id = ?1
			  WHERE 1 ${only("gpg.project_id")}
			 UNION ALL
			 SELECT pag.user_id, p.id, p.key, p.name, pag.role, NULL, NULL
			   FROM project_access_grants pag
			   JOIN projects p ON p.id = pag.project_id AND p.workspace_id = ?1
			  WHERE 1 ${only("pag.project_id")}
			 ) ORDER BY projectKey, groupName IS NULL, groupName`
		)
		.bind(ctx.workspaceId, ...(projectId ? [projectId] : []))
		.all<GrantRow>();

	const byUser = new Map<string, Map<string, { row: GrantRow; sources: AccessSource[] }>>();
	for (const row of results) {
		const projects = byUser.get(row.userId) ?? new Map();
		byUser.set(row.userId, projects);
		const entry = projects.get(row.projectId) ?? { row, sources: [] };
		projects.set(row.projectId, entry);
		entry.sources.push(
			row.groupId && row.groupName
				? { kind: "group", groupId: row.groupId, groupName: row.groupName, role: row.role }
				: { kind: "direct", role: row.role }
		);
	}
	return byUser;
}

function listMembers(ctx: ServiceCtx) {
	return drizzle(ctx.db, { schema })
		.select({
			userId: schema.users.id,
			email: schema.users.email,
			name: schema.users.name,
			workspaceRole: schema.workspaceMembers.role,
		})
		.from(schema.workspaceMembers)
		.innerJoin(schema.users, eq(schema.users.id, schema.workspaceMembers.userId))
		.where(eq(schema.workspaceMembers.workspaceId, ctx.workspaceId))
		.orderBy(asc(schema.users.name), asc(schema.users.email));
}

/** Mirrors effectiveProjectRole for someone other than the caller. */
function roleInProject(
	member: { email: string; workspaceRole: Role },
	sources: readonly AccessSource[]
): Role {
	if (member.email === PUBLIC_VIEWER_EMAIL) return "viewer";
	if (isWorkspaceAdmin(member.workspaceRole)) return member.workspaceRole;
	return strongestGrant(sources.map((s) => s.role));
}

/** Each member's granted projects. The caller must have checked for workspace admin. */
export async function memberProjectAccess(ctx: ServiceCtx) {
	const [members, grants] = await Promise.all([listMembers(ctx), grantsByUser(ctx)]);
	return members.map((member) => ({
		userId: member.userId,
		everyProject: isWorkspaceAdmin(member.workspaceRole),
		projects: [...(grants.get(member.userId)?.values() ?? [])].map(({ row, sources }) => ({
			projectId: row.projectId,
			key: row.projectKey,
			name: row.projectName,
			role: roleInProject(member, sources),
			sources,
		})),
	}));
}

async function peopleWithAccess(ctx: ServiceCtx, projectId: string) {
	const [members, grants] = await Promise.all([listMembers(ctx), grantsByUser(ctx, projectId)]);
	return members.flatMap((member) => {
		const sources = grants.get(member.userId)?.get(projectId)?.sources ?? [];
		const everyProject = isWorkspaceAdmin(member.workspaceRole);
		if (!everyProject && sources.length === 0) return [];
		return [{ ...member, everyProject, role: roleInProject(member, sources), sources }];
	});
}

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
	return { grants, people: await peopleWithAccess(ctx, projectId) };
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
