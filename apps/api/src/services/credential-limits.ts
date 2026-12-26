import type { Env } from "@projektor/types";
import { setBounded } from "../lib/bounded-map";
import { UpdateCredentialLimitsSchema } from "../schemas/workspaces";
import { activityStatement, actorOf } from "./activity";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { revalidateRealtimeAccess } from "./realtime";
import type { ServiceCtx } from "./types";

export const DAY_SECONDS = 86400;
export const DEFAULT_TOKEN_LIFETIME_DAYS = 90;
export const MAX_TOKEN_LIFETIME_DAYS = 365;
/** The longest lapse period a workspace can set, so also the ceiling where none is named. */
export const MAX_LAPSE_DAYS = 90;

// Both messages travel in a WWW-Authenticate quoted string: ASCII, no quotes.
export const TOKEN_EXPIRED_MESSAGE =
	"Token expired. A signed-in person can create a new one on the Connect Agent page of the web app.";
export const CREDENTIAL_LAPSED_MESSAGE =
	"Credential lapsed: its owner has not signed in to the web app recently enough. " +
	"The owner needs to sign in to the web app to renew it; a new token will not.";

// The previous version can still write a token with no expiry between the migration and
// its replacement going live.
export function tokenExpirySql(alias: string): string {
	return `COALESCE(${alias}.expires_at, ${alias}.created_at + ${DEFAULT_TOKEN_LIFETIME_DAYS * DAY_SECONDS})`;
}

export function signedInAtSql(alias: string): string {
	return `COALESCE(${alias}.last_sign_in_at, ${alias}.created_at)`;
}

// Without Access nobody could renew, so nothing lapses.
export function lapseEnforced(env: Pick<Env, "CF_ACCESS_TEAM_DOMAIN" | "CF_ACCESS_AUDIENCE">) {
	return Boolean(env.CF_ACCESS_TEAM_DOMAIN && env.CF_ACCESS_AUDIENCE);
}

export function hasLapsed(signedInAt: number, lapseDays: number): boolean {
	return Date.now() / 1000 - signedInAt > lapseDays * DAY_SECONDS;
}

const SIGN_IN_WRITE_INTERVAL_SECONDS = 3600;
// Only spares D1 a no-op statement on every browser request; the WHERE clause below is
// what limits the writes. Kept short so a skipped write leaves the stored time barely stale.
const SIGN_IN_RECHECK_SECONDS = 300;
const signInChecks = new Map<string, number>();

export function resetSignInChecksForTests(): void {
	signInChecks.clear();
}

/** Returns the pending write for waitUntil, or undefined when there is nothing to do. */
export function recordSignIn(db: D1Database, userId: string): Promise<void> | undefined {
	const now = Math.floor(Date.now() / 1000);
	const checked = signInChecks.get(userId);
	if (checked !== undefined && now - checked < SIGN_IN_RECHECK_SECONDS) return;
	setBounded(signInChecks, userId, now);
	return db
		.prepare(
			`UPDATE users SET last_sign_in_at = ?1
			 WHERE id = ?2 AND (last_sign_in_at IS NULL OR last_sign_in_at <= ?1 - ${SIGN_IN_WRITE_INTERVAL_SECONDS})`
		)
		.bind(now, userId)
		.run()
		.then(
			() => {},
			(err) => {
				signInChecks.delete(userId);
				console.error("[auth] failed to record sign-in", err);
			}
		);
}

/** The expiry to store: the limit when none was asked for, never a shortened one. */
export function resolveTokenExpiry(
	requested: number | undefined,
	maxDays: number,
	field: "expiresAt" | "expiresInDays"
): number {
	const latest = Math.floor(Date.now() / 1000) + maxDays * DAY_SECONDS;
	if (requested === undefined) return latest;
	if (requested > latest) {
		const message = `Expiry is above the limit of ${maxDays} days for this token`;
		throw new ValidationError({ formErrors: [message], fieldErrors: { [field]: [message] } });
	}
	return requested;
}

/** For a token tied to no workspace: the strictest limit among its owner's workspaces. */
export async function userTokenLifetimeDays(db: D1Database, userId: string): Promise<number> {
	const row = await db
		.prepare(
			`SELECT MIN(w.max_token_lifetime_days) AS days
			 FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
			 WHERE m.user_id = ?`
		)
		.bind(userId)
		.first<{ days: number | null }>();
	return row?.days ?? DEFAULT_TOKEN_LIFETIME_DAYS;
}

export interface CredentialLimits {
	maxTokenLifetimeDays: number;
	credentialLapseDays: number;
}

export async function readCredentialLimits(
	db: D1Database,
	workspaceId: string
): Promise<CredentialLimits> {
	const row = await db
		.prepare(
			`SELECT max_token_lifetime_days AS maxTokenLifetimeDays,
			        credential_lapse_days AS credentialLapseDays
			 FROM workspaces WHERE id = ?`
		)
		.bind(workspaceId)
		.first<CredentialLimits>();
	if (!row) throw new NotFoundError("Workspace not found");
	return row;
}

export async function getCredentialLimits(ctx: ServiceCtx, enforced: boolean) {
	if (ctx.role !== "owner" && ctx.role !== "admin") throw new ForbiddenError();
	return {
		...(await readCredentialLimits(ctx.db, ctx.workspaceId)),
		lapseEnforced: enforced,
		canEdit: ctx.role === "owner" && ctx.authKind === "human",
	};
}

const LIMIT_COLUMNS = {
	maxTokenLifetimeDays: "max_token_lifetime_days",
	credentialLapseDays: "credential_lapse_days",
} as const;

export async function updateCredentialLimits(ctx: ServiceCtx, input: unknown) {
	if (ctx.role !== "owner") throw new ForbiddenError("Only an owner can change these settings");
	const parsed = UpdateCredentialLimitsSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());

	const actor = await actorOf(ctx);
	const statements = (Object.keys(LIMIT_COLUMNS) as (keyof typeof LIMIT_COLUMNS)[]).flatMap(
		(key) => {
			const value = parsed.data[key];
			if (value === undefined) return [];
			const column = LIMIT_COLUMNS[key];
			return [
				activityStatement(ctx.db, actor, {
					workspaceId: ["?", ctx.workspaceId],
					entityType: "workspace",
					entityId: ["?", ctx.workspaceId],
					action: "updated",
					diff: [`json_object('${key}', json_object('from', ${column}, 'to', ?))`, value],
					from: [`FROM workspaces WHERE id = ? AND ${column} != ?`, ctx.workspaceId, value],
				}),
				ctx.db
					.prepare(`UPDATE workspaces SET ${column} = ? WHERE id = ?`)
					.bind(value, ctx.workspaceId),
			];
		}
	);
	await ctx.db.batch(statements);
	// A shorter lapse period ends open connections now instead of at the next refresh.
	await revalidateRealtimeAccess(ctx);
	return readCredentialLimits(ctx.db, ctx.workspaceId);
}
