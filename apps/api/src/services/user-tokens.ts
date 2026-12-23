import { CreateUserTokenSchema, UpdateUserTokenSchema } from "../schemas/user-tokens";
import { normalizeDisplayLabel } from "./attribution";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { revalidateRealtimeAccess } from "./realtime";
import type { ServiceCtx } from "./types";

// These handlers run pre-workspace-context (login/token minting are user-scoped,
// not workspace-scoped), so they take a narrower ctx than ServiceCtx.
export interface UserCtx {
	db: D1Database;
	userId: string;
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
	const displayName = normalizeDisplayLabel(result.data.displayName);

	// PROJ-17: when minting a workspace-scoped token, the caller must be a member
	// of that workspace. Omitting workspaceId mints a user-scoped token (NULL in DB),
	// which is valid across all workspaces the user is a member of.
	if (workspaceId !== undefined) {
		const member = await ctx.db
			.prepare("SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
			.bind(workspaceId, ctx.userId)
			.first();
		if (!member) throw new ForbiddenError();
	}

	const rawToken = crypto.randomUUID() + crypto.randomUUID();
	const hash = await hashToken(rawToken);

	await ctx.db
		.prepare(
			`INSERT INTO api_tokens (id, workspace_id, user_id, name, display_name, token_hash, scopes, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.bind(
			crypto.randomUUID(),
			workspaceId ?? null,
			ctx.userId,
			name,
			displayName,
			hash,
			JSON.stringify(scopes),
			expiresAt ?? null,
			Math.floor(Date.now() / 1000)
		)
		.run();

	return { token: rawToken };
}

export async function updateUserToken(ctx: UserCtx, id: string, raw: unknown) {
	const result = UpdateUserTokenSchema.safeParse(raw);
	if (!result.success) throw new ValidationError(result.error.flatten());

	const sets: string[] = [];
	const params: unknown[] = [];
	if (result.data.name !== undefined) {
		sets.push("name = ?");
		params.push(result.data.name);
	}
	if (result.data.displayName !== undefined) {
		sets.push("display_name = ?");
		params.push(normalizeDisplayLabel(result.data.displayName));
	}

	const updated = await ctx.db
		.prepare(
			`UPDATE api_tokens SET ${sets.join(", ")} WHERE id = ? AND user_id = ?
       RETURNING id, name, display_name AS displayName`
		)
		.bind(...params, id, ctx.userId)
		.first<{ id: string; name: string; displayName: string | null }>();
	if (!updated) throw new NotFoundError("Token not found");
	return updated;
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
