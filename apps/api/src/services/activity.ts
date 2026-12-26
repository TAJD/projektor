import { drizzle, schema } from "@projektor/db";
import { type ActionAttribution, resolveActionAttribution } from "./attribution";
import { tokenExpirySql } from "./credential-limits";
import type { ServiceCtx } from "./types";

export async function recordActivity(
	ctx: ServiceCtx,
	opts: Readonly<{
		entityType: "issue" | "wiki_page" | "project" | "group" | "workspace" | "member" | "credential";
		entityId: string;
		action: "created" | "updated" | "deleted";
		diff?: Record<string, unknown>;
		agentSessionId?: string;
		attribution?: ActionAttribution;
	}>
): Promise<void> {
	const attribution =
		opts.attribution ?? (await resolveActionAttribution(ctx, opts.agentSessionId));
	const orm = drizzle(ctx.db, { schema });
	await orm.insert(schema.activity).values({
		id: crypto.randomUUID(),
		workspaceId: ctx.workspaceId,
		entityType: opts.entityType,
		entityId: opts.entityId,
		actorId: ctx.userId,
		authorKind: attribution.authorKind,
		agentName: attribution.agentName,
		action: opts.action,
		diff: opts.diff ?? null,
		createdAt: Math.floor(Date.now() / 1000),
	});
}

// PROJ-1203: audit rows are built as statements so they can share a D1 batch with the change
// they record. Selecting them FROM the affected row (before an update or delete, after an
// insert) is what makes a change that matched nothing write no row.

export type Sql = readonly [sql: string, ...params: unknown[]];

export interface Actor {
	userId: string | null;
	authorKind: ActionAttribution["authorKind"];
	agentName: string | null;
}

export const SYSTEM_ACTOR: Actor = { userId: null, authorKind: null, agentName: null };

export async function actorOf(ctx: ServiceCtx): Promise<Actor> {
	const { authorKind, agentName } = await resolveActionAttribution(ctx);
	return { userId: ctx.userId, authorKind, agentName };
}

export function activityStatement(
	db: D1Database,
	actor: Actor,
	row: Readonly<{
		workspaceId: Sql;
		entityType: "member" | "credential" | "workspace";
		entityId: Sql;
		action: "created" | "updated" | "deleted";
		diff: Sql;
		from?: Sql;
	}>
): D1PreparedStatement {
	const [workspaceSql, ...workspaceParams] = row.workspaceId;
	const [entitySql, ...entityParams] = row.entityId;
	const [diffSql, ...diffParams] = row.diff;
	const [fromSql, ...fromParams] = row.from ?? [""];
	return db
		.prepare(
			`INSERT INTO activity (id, workspace_id, entity_type, entity_id, actor_id, author_kind, agent_name, action, diff, created_at)
			 SELECT lower(hex(randomblob(16))), ${workspaceSql}, ?, ${entitySql}, ?, ?, ?, ?, ${diffSql}, ? ${fromSql}`
		)
		.bind(
			...workspaceParams,
			row.entityType,
			...entityParams,
			actor.userId,
			actor.authorKind,
			actor.agentName,
			row.action,
			...diffParams,
			Math.floor(Date.now() / 1000),
			...fromParams
		);
}

export function memberActivityStatement(
	db: D1Database,
	actor: Actor,
	row: Readonly<{
		workspaceId: string;
		userId: string;
		action: "created" | "updated" | "deleted";
		role: Sql;
		reason?: "admin_list" | "auto_join" | "domain_map" | "public_viewer" | "bootstrap";
		/** Extra JSON object fields patched into a created-member diff (SQL + params). */
		extraDiff?: Sql;
		from?: Sql;
	}>
): D1PreparedStatement {
	const [roleSql, ...roleParams] = row.role;
	const diffSql = `json_object('email', (SELECT email FROM users WHERE id = ?), 'role', ${roleSql}${row.reason ? ", 'reason', ?" : ""})`;
	// A join brings the person's tokens for all workspaces with it. json_patch drops a null
	// key, so a count of zero leaves nothing behind.
	const joined = row.action === "created";
	const [extraSql, ...extraParams] = row.extraDiff ?? [""];
	const baseDiff = joined && row.extraDiff ? `json_patch(${diffSql}, ${extraSql})` : diffSql;
	const patched = `json_patch(${baseDiff}, json_object('allWorkspaceTokens', NULLIF((
		SELECT COUNT(*) FROM api_tokens t
		WHERE t.user_id = ? AND t.workspace_id IS NULL AND ${tokenExpirySql("t")} >= unixepoch()), 0)))`;
	return activityStatement(db, actor, {
		workspaceId: ["?", row.workspaceId],
		entityType: "member",
		entityId: ["?", row.userId],
		action: row.action,
		diff: [
			joined ? patched : diffSql,
			row.userId,
			...roleParams,
			...(row.reason ? [row.reason] : []),
			...(joined && row.extraDiff ? extraParams : []),
			...(joined ? [row.userId] : []),
		],
		from: row.from,
	});
}

export function whenNotMember(workspaceId: string, userId: string): Sql {
	return [
		"WHERE NOT EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?)",
		workspaceId,
		userId,
	];
}

// `where` picks api_tokens rows. A token with no workspace is recorded in the log of every
// workspace its owner belongs to, by one statement, so nothing is bound per workspace.
// Only these columns are copied: never token_hash.
export function tokenActivityStatement(
	db: D1Database,
	actor: Actor,
	action: "created" | "deleted",
	where: Sql
): D1PreparedStatement {
	const [whereSql, ...whereParams] = where;
	return activityStatement(db, actor, {
		workspaceId: ["COALESCE(t.workspace_id, wm.workspace_id)"],
		entityType: "credential",
		entityId: ["t.id"],
		action,
		diff: [
			`json_patch(json_object('type', 'token', 'name', t.name,
			  'scopes', json(CASE WHEN json_valid(t.scopes) THEN t.scopes ELSE json_quote(t.scopes) END),
			  'expiresAt', t.expires_at, 'userId', t.user_id,
			  'email', (SELECT email FROM users WHERE users.id = t.user_id)),
			  CASE WHEN t.workspace_id IS NULL THEN '{"allWorkspaces":true}' ELSE '{}' END)`,
		],
		from: [
			`FROM (SELECT * FROM api_tokens WHERE ${whereSql}) t
			 LEFT JOIN workspace_members wm ON t.workspace_id IS NULL AND wm.user_id = t.user_id
			 WHERE COALESCE(t.workspace_id, wm.workspace_id) IS NOT NULL`,
			...whereParams,
		],
	});
}
