import { CreateUserTokenSchema } from "../schemas/user-tokens";
import { type Actor, tokenActivityStatement } from "./activity";
import { resolveTokenExpiry, userTokenLifetimeDays } from "./credential-limits";
import { ForbiddenError, ValidationError } from "./errors";
import { revalidateRealtimeAccess } from "./realtime";
import type { ServiceCtx } from "./types";

// These handlers run pre-workspace-context (login/token minting are user-scoped,
// not workspace-scoped), so they take a narrower ctx than ServiceCtx.
export interface UserCtx {
	db: D1Database;
	userId: string;
	authKind?: ServiceCtx["authKind"];
}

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
			`SELECT w.id, w.name, w.slug, wm.role
     FROM workspaces w
     JOIN workspace_members wm ON wm.workspace_id = w.id
     WHERE wm.user_id = ?1 AND (?2 IS NULL OR w.id = ?2)`
		)
		.bind(ctx.userId, onlyWorkspaceId ?? null)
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

export async function deleteUserToken(
	ctx: UserCtx & Pick<ServiceCtx, "workspaceHub" | "waitUntil">,
	id: string
) {
	const token = await ctx.db
		.prepare("SELECT workspace_id FROM api_tokens WHERE id = ? AND user_id = ?")
		.bind(id, ctx.userId)
		.first<{ workspace_id: string | null }>();
	// PROJ-923: null agent_sessions.token_id explicitly (ON DELETE SET NULL isn't
	// guaranteed on D1, PROJ-407), in the same batch as the delete.
	await ctx.db.batch([
		tokenActivityStatement(ctx.db, actor(ctx), "deleted", [
			"id = ? AND user_id = ?",
			id,
			ctx.userId,
		]),
		ctx.db
			.prepare(
				"UPDATE agent_sessions SET token_id = NULL WHERE token_id IN (SELECT id FROM api_tokens WHERE id = ? AND user_id = ?)"
			)
			.bind(id, ctx.userId),
		ctx.db.prepare("DELETE FROM api_tokens WHERE id = ? AND user_id = ?").bind(id, ctx.userId),
	]);
	if (token) {
		// A user-scoped token may hold sockets in any of the user's workspaces.
		const workspaceIds = token.workspace_id
			? [token.workspace_id]
			: (await getUserWorkspaces(ctx)).map((w) => w.id as string);
		await Promise.all(
			workspaceIds.map((workspaceId) => revalidateRealtimeAccess({ ...ctx, workspaceId }))
		);
	}
	return { ok: true };
}
