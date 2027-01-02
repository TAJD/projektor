import type { HonoEnv } from "@projektor/types";
import type { Context } from "hono";
import { signedInAtSql, tokenExpirySql } from "../services/credential-limits";
import { type WorkspaceTarget, workspaceTarget } from "./workspace";

const tokenHashes = new WeakMap<Request, Promise<string>>();

export function tokenHashFor(c: Context<HonoEnv>, token: string): Promise<string> {
	let hash = tokenHashes.get(c.req.raw);
	if (!hash) {
		hash = sha256Hex(token);
		tokenHashes.set(c.req.raw, hash);
	}
	return hash;
}

type TokenRow = {
	id: string;
	user_id: string;
	email: string;
	name: string;
	workspace_id: string | null;
	expires_at: number;
	signed_in_at: number | null;
	token_lapse_days: number | null;
	scopes: string | null;
	last_used_at: number | null;
	ws_id: string | null;
	ws_name: string | null;
	ws_slug: string | null;
	ws_role: string | null;
	ws_lapse_days: number | null;
};

type TokenLookup = { hash: string; target: WorkspaceTarget | undefined; row: TokenRow | null };

const lookups = new WeakMap<Request, Promise<TokenLookup>>();

/**
 * The token's row with the workspace the request names and its owner's membership there, in
 * one round trip (PROJ-1016, PROJ-1359). Reads only, and runs once per request, so the rate
 * limiter can start it before its own verdict is in.
 */
export function lookUpToken(c: Context<HonoEnv>, token: string): Promise<TokenLookup> {
	let lookup = lookups.get(c.req.raw);
	if (!lookup) {
		lookup = queryToken(c, token);
		lookups.set(c.req.raw, lookup);
	}
	return lookup;
}

async function queryToken(c: Context<HonoEnv>, token: string): Promise<TokenLookup> {
	const target = workspaceTarget(c);
	const hash = await tokenHashFor(c, token);
	const row = await c.env.DB.prepare(
		`SELECT at.id, at.workspace_id, ${tokenExpirySql("at")} AS expires_at, at.scopes, at.last_used_at,
		        u.id as user_id, u.email, u.name, ${signedInAtSql("u")} AS signed_in_at,
		        tw.credential_lapse_days AS token_lapse_days,
		        w.id as ws_id, w.name as ws_name, w.slug as ws_slug, m.role as ws_role,
		        w.credential_lapse_days AS ws_lapse_days
		 FROM api_tokens at
		 LEFT JOIN users u ON u.id = at.user_id
		 LEFT JOIN workspaces tw ON tw.id = at.workspace_id
		 LEFT JOIN workspaces w ON w.${target?.column ?? "id"} = ?
		 LEFT JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = at.user_id
		 WHERE at.token_hash = ?`
	)
		.bind(target?.value ?? null, hash)
		.first<TokenRow>();
	return { hash, target, row };
}

async function sha256Hex(input: string): Promise<string> {
	const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
	return Array.from(new Uint8Array(buf))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}
