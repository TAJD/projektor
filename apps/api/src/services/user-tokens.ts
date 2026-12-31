import { PUBLIC_VIEWER_EMAIL } from "../auth/public-viewer";
import { parseScopes } from "../auth/scopes";
import { CreateUserTokenSchema, ListAllUserTokensSchema } from "../schemas/user-tokens";
import { type Actor, tokenActivityStatement } from "./activity";
import { resolveTokenExpiry, tokenExpirySql, userTokenLifetimeDays } from "./credential-limits";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { revalidateRealtimeAccess } from "./realtime";
import type { ServiceCtx } from "./types";

// These handlers run pre-workspace-context (login/token minting are user-scoped,
// not workspace-scoped), so they take a narrower ctx than ServiceCtx.
export interface UserCtx {
	db: D1Database;
	userId: string;
	authKind?: ServiceCtx["authKind"];
	isDeploymentAdmin?: () => Promise<boolean>;
}

type RevokeCtx = UserCtx & Pick<ServiceCtx, "workspaceHub" | "waitUntil">;

function actor(ctx: UserCtx): Actor {
	return { userId: ctx.userId, authorKind: ctx.authKind ?? null, agentName: null };
}

async function hashToken(token: string): Promise<string> {
	const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
	return Array.from(new Uint8Array(buf))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

export async function getUserWorkspaces(ctx: UserCtx, onlyWorkspaceId?: string) {
	const { results } = await ctx.db
		.prepare(
			`SELECT w.id, w.name, w.slug,
            CASE WHEN u.email = ?3 THEN 'viewer' ELSE wm.role END AS role
     FROM workspaces w
     JOIN workspace_members wm ON wm.workspace_id = w.id
     JOIN users u ON u.id = wm.user_id
     WHERE wm.user_id = ?1 AND (?2 IS NULL OR w.id = ?2)`
		)
		.bind(ctx.userId, onlyWorkspaceId ?? null, PUBLIC_VIEWER_EMAIL)
		.all();
	return results;
}

export async function createUserToken(ctx: UserCtx, raw: unknown) {
	const result = CreateUserTokenSchema.safeParse(raw);
	if (!result.success) throw new ValidationError(result.error.flatten());

	const { name, workspaceId, scopes, expiresAt } = result.data;

	// PROJ-17: when minting a workspace-scoped token, the caller must be a member
	// of that workspace. Omitting workspaceId mints a user-scoped token (NULL in DB),
	// which is valid across all workspaces the user is a member of.
	let maxDays: number;
	if (workspaceId !== undefined) {
		const member = await ctx.db
			.prepare(
				`SELECT w.max_token_lifetime_days AS days FROM workspace_members m
				 JOIN workspaces w ON w.id = m.workspace_id
				 WHERE m.workspace_id = ? AND m.user_id = ?`
			)
			.bind(workspaceId, ctx.userId)
			.first<{ days: number }>();
		if (!member) throw new ForbiddenError();
		maxDays = member.days;
	} else {
		maxDays = await userTokenLifetimeDays(ctx.db, ctx.userId);
	}
	const expiry = resolveTokenExpiry(expiresAt, maxDays, "expiresAt");

	const rawToken = crypto.randomUUID() + crypto.randomUUID();
	const hash = await hashToken(rawToken);

	const id = crypto.randomUUID();
	const insert = ctx.db
		.prepare(
			`INSERT INTO api_tokens (id, workspace_id, user_id, name, token_hash, scopes, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.bind(
			id,
			workspaceId ?? null,
			ctx.userId,
			name,
			hash,
			JSON.stringify(scopes),
			expiry,
			Math.floor(Date.now() / 1000)
		);
	await ctx.db.batch([
		insert,
		tokenActivityStatement(ctx.db, actor(ctx), "created", ["id = ?", id]),
	]);

	return { token: rawToken, expiresAt: expiry };
}

// Never token_hash: these rows go to the browser as they are.
const LISTED_TOKEN_SQL = `t.id, t.name, t.scopes, t.created_at AS createdAt,
	t.last_used_at AS lastUsedAt, ${tokenExpirySql("t")} AS expiresAt`;

interface ListedToken {
	id: string;
	name: string;
	scopes: string;
	createdAt: number;
	lastUsedAt: number | null;
	expiresAt: number;
}

function withScopes<T extends ListedToken>(row: T) {
	return { ...row, scopes: parseScopes(row.scopes) };
}

/** The caller's own tokens for all workspaces. */
export async function listUserTokens(ctx: UserCtx) {
	const { results } = await ctx.db
		.prepare(
			`SELECT ${LISTED_TOKEN_SQL} FROM api_tokens t
			 WHERE t.user_id = ? AND t.workspace_id IS NULL
			 ORDER BY t.created_at DESC, t.id DESC`
		)
		.bind(ctx.userId)
		.all<ListedToken>();
	return results.map(withScopes);
}

async function requireDeploymentAdmin(ctx: UserCtx) {
	if (!(await ctx.isDeploymentAdmin?.())) {
		throw new ForbiddenError(
			"Only deployment administrators can see or revoke other people's tokens"
		);
	}
}

export async function listAllUserTokens(ctx: UserCtx, input: unknown) {
	await requireDeploymentAdmin(ctx);
	const parsed = ListAllUserTokensSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { cursor, limit } = parsed.data;

	const sep = cursor?.indexOf(":") ?? -1;
	const after = cursor ? [Number(cursor.slice(0, sep)), cursor.slice(sep + 1)] : [];
	const { results } = await ctx.db
		.prepare(
			`SELECT ${LISTED_TOKEN_SQL}, u.name AS ownerName, u.email AS ownerEmail
			 FROM api_tokens t JOIN users u ON u.id = t.user_id
			 WHERE t.workspace_id IS NULL ${cursor ? "AND (t.created_at, t.id) < (?, ?)" : ""}
			 ORDER BY t.created_at DESC, t.id DESC LIMIT ?`
		)
		.bind(...after, limit + 1)
		.all<ListedToken & { ownerName: string; ownerEmail: string }>();
	const items = results.slice(0, limit).map(withScopes);
	const last = items.at(-1);
	return {
		items,
		nextCursor: results.length > limit && last ? `${last.createdAt}:${last.id}` : null,
	};
}

async function revokeTokens(ctx: RevokeCtx, where: [string, ...unknown[]]) {
	const [whereSql, ...params] = where;
	// PROJ-923: null agent_sessions.token_id explicitly (ON DELETE SET NULL isn't
	// guaranteed on D1, PROJ-407), in the same batch as the delete.
	await ctx.db.batch([
		tokenActivityStatement(ctx.db, actor(ctx), "deleted", where),
		ctx.db
			.prepare(
				`UPDATE agent_sessions SET token_id = NULL WHERE token_id IN (SELECT id FROM api_tokens WHERE ${whereSql})`
			)
			.bind(...params),
		ctx.db.prepare(`DELETE FROM api_tokens WHERE ${whereSql}`).bind(...params),
	]);
}

async function revalidateTokenOwner(
	ctx: RevokeCtx,
	token: Readonly<{ user_id: string; workspace_id: string | null }>
) {
	// A token for all workspaces may hold sockets in any of its owner's workspaces.
	const workspaceIds = token.workspace_id
		? [token.workspace_id]
		: (await getUserWorkspaces({ db: ctx.db, userId: token.user_id })).map((w) => w.id as string);
	await Promise.all(
		workspaceIds.map((workspaceId) => revalidateRealtimeAccess({ ...ctx, workspaceId }))
	);
}

export async function deleteUserToken(ctx: RevokeCtx, id: string) {
	const token = await ctx.db
		.prepare("SELECT user_id, workspace_id FROM api_tokens WHERE id = ? AND user_id = ?")
		.bind(id, ctx.userId)
		.first<{ user_id: string; workspace_id: string | null }>();
	await revokeTokens(ctx, ["id = ? AND user_id = ?", id, ctx.userId]);
	if (token) await revalidateTokenOwner(ctx, token);
	return { ok: true };
}

/** A deployment admin revoking anyone's token for all workspaces. */
export async function revokeAnyUserToken(ctx: RevokeCtx, id: string) {
	await requireDeploymentAdmin(ctx);
	const token = await ctx.db
		.prepare("SELECT user_id, workspace_id FROM api_tokens WHERE id = ? AND workspace_id IS NULL")
		.bind(id)
		.first<{ user_id: string; workspace_id: null }>();
	if (!token) throw new NotFoundError("Token not found");
	await revokeTokens(ctx, ["id = ? AND workspace_id IS NULL", id]);
	await revalidateTokenOwner(ctx, token);
	return { ok: true };
}
