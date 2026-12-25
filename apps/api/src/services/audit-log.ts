import { drizzle, schema } from "@projektor/db";
import { and, eq, inArray } from "drizzle-orm";
import { refusePublicCaller } from "../auth/public-viewer";
import { DEFAULT_ACTIVITY_RETENTION_DAYS } from "../lib/retention";
import { ListAuditLogSchema } from "../schemas/audit-log";
import { isWorkspaceAdmin } from "./access";
import { ForbiddenError, ValidationError } from "./errors";
import { inChunks } from "./sql";
import type { ServiceCtx } from "./types";

// The WHERE of activity_audit_idx (migration 0098). SQLite only uses a partial index when the
// query repeats its condition, so change both together.
const IN_AUDIT_LOG = `(entity_type IN ('member', 'credential', 'group', 'workspace') OR (entity_type = 'project' AND (json_extract(diff, '$.grant') IS NOT NULL OR json_extract(diff, '$.revokedGrant') IS NOT NULL)))`;

export function auditLogQuery(
	workspaceId: string,
	{ entityType, cursor, limit }: { entityType?: string; cursor?: string; limit: number }
): { sql: string; params: unknown[] } {
	const where = ["workspace_id = ?", IN_AUDIT_LOG];
	const params: unknown[] = [workspaceId];
	if (entityType) {
		where.push("entity_type = ?");
		params.push(entityType);
	}
	if (cursor) {
		const sep = cursor.indexOf(":");
		where.push("(created_at, id) < (?, ?)");
		params.push(Number(cursor.slice(0, sep)), cursor.slice(sep + 1));
	}
	return {
		sql: `SELECT id, created_at AS createdAt, entity_type AS entityType, entity_id AS entityId,
		             action, actor_id AS actorId, author_kind AS authorKind, agent_name AS agentName, diff
		      FROM activity INDEXED BY activity_audit_idx
		      WHERE ${where.join(" AND ")}
		      ORDER BY created_at DESC, id DESC LIMIT ?`,
		params: [...params, limit + 1],
	};
}

interface Row {
	id: string;
	createdAt: number;
	entityType: "member" | "credential" | "group" | "workspace" | "project";
	entityId: string;
	action: string;
	actorId: string | null;
	authorKind: "human" | "agent" | null;
	agentName: string | null;
	diff: string | null;
}

interface Diff {
	name?: string;
	email?: string;
	userId?: string;
	addedMember?: string;
	removedMember?: string;
	grant?: { userId?: string; projectId?: string };
	revokedGrant?: string;
	removedGrant?: string;
}

function referencedUsers(row: Row, diff: Diff) {
	return [
		row.actorId,
		row.entityType === "member" ? row.entityId : null,
		diff.userId,
		diff.addedMember,
		diff.removedMember,
		diff.grant?.userId,
		diff.revokedGrant,
	].filter((id): id is string => !!id);
}

function referencedProjects(row: Row, diff: Diff) {
	return [
		row.entityType === "project" ? row.entityId : null,
		diff.grant?.projectId,
		diff.removedGrant,
	].filter((id): id is string => !!id);
}

async function lookUp(
	ctx: ServiceCtx,
	rows: ReadonlyArray<{ row: Row; diff: Diff }>
): Promise<{ names: Map<string, string>; emails: Map<string, string> }> {
	const orm = drizzle(ctx.db, { schema });
	const unique = (ids: string[]) => [...new Set(ids)];
	const [users, projects, groups] = await Promise.all([
		inChunks(unique(rows.flatMap((r) => referencedUsers(r.row, r.diff))), (chunk) =>
			orm
				.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email })
				.from(schema.users)
				.where(inArray(schema.users.id, chunk))
		),
		inChunks(unique(rows.flatMap((r) => referencedProjects(r.row, r.diff))), (chunk) =>
			orm
				.select({ id: schema.projects.id, name: schema.projects.name })
				.from(schema.projects)
				.where(
					and(inArray(schema.projects.id, chunk), eq(schema.projects.workspaceId, ctx.workspaceId))
				)
		),
		inChunks(
			unique(rows.filter((r) => r.row.entityType === "group").map((r) => r.row.entityId)),
			(chunk) =>
				orm
					.select({ id: schema.userGroups.id, name: schema.userGroups.name })
					.from(schema.userGroups)
					.where(
						and(
							inArray(schema.userGroups.id, chunk),
							eq(schema.userGroups.workspaceId, ctx.workspaceId)
						)
					)
		),
	]);
	return {
		names: new Map([...users, ...projects, ...groups].map((n) => [n.id, n.name])),
		emails: new Map(users.map((u) => [u.id, u.email])),
	};
}

// Members, tokens and groups can be gone by now; their rows kept what identifies them.
function subjectName(ctx: ServiceCtx, row: Row, diff: Diff, names: Map<string, string>) {
	if (row.entityType === "workspace") return ctx.workspaceName ?? null;
	if (row.entityType === "credential") return diff.name ?? null;
	return names.get(row.entityId) ?? diff.email ?? diff.name ?? null;
}

export async function listAuditLog(ctx: ServiceCtx, input: unknown) {
	refusePublicCaller(ctx);
	if (!isWorkspaceAdmin(ctx.role)) throw new ForbiddenError();
	const parsed = ListAuditLogSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { limit } = parsed.data;

	const query = auditLogQuery(ctx.workspaceId, parsed.data);
	const { results } = await ctx.db
		.prepare(query.sql)
		.bind(...query.params)
		.all<Row>();
	const page = results
		.slice(0, limit)
		.map((row) => ({ row, diff: (row.diff ? JSON.parse(row.diff) : {}) as Diff }));
	const { names, emails } = await lookUp(ctx, page);
	const pick = (ids: string[], from: Map<string, string>) =>
		Object.fromEntries(
			ids.flatMap((id) => {
				const value = from.get(id);
				return value === undefined ? [] : [[id, value]];
			})
		);

	const items = page.map(({ row, diff }) => {
		const referenced = [...referencedUsers(row, diff), ...referencedProjects(row, diff)];
		return {
			...row,
			diff: row.diff ? diff : null,
			entityName: subjectName(ctx, row, diff, names),
			actorName: row.actorId ? (names.get(row.actorId) ?? null) : null,
			names: pick(referenced, names),
			emails: pick(referencedUsers(row, diff), emails),
		};
	});
	const last = page.at(-1)?.row;
	return {
		items,
		retentionDays: ctx.config?.activityRetentionDays ?? DEFAULT_ACTIVITY_RETENTION_DAYS,
		nextCursor: results.length > limit && last ? `${last.createdAt}:${last.id}` : null,
	};
}
