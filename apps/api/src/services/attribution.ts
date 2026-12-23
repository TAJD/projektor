import { drizzle, schema } from "@projektor/db";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { SESSION_TTL_SECONDS } from "./agent-identity";
import type { ServiceCtx } from "./types";

export interface ActionAttribution {
	authorKind: "human" | "agent" | null;
	agentSessionId: string | null;
	agentName: string | null;
}

export function normalizeDisplayLabel(raw: string | null | undefined): string | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function isOwnedSessionForAttribution(
	ctx: ServiceCtx,
	session: Readonly<{ userId: string | null; credentialId: string | null }>
): boolean {
	if (session.userId !== null) {
		if (session.userId !== ctx.userId) return false;
		// When both the session and the current request carry a credential id, they must
		// match so one grant or token cannot attribute its actions to another's session.
		if (
			session.credentialId !== null &&
			ctx.auth?.credentialId &&
			session.credentialId !== ctx.auth.credentialId
		) {
			return false;
		}
		return true;
	}
	if (session.credentialId !== null) {
		return Boolean(ctx.auth?.credentialId && session.credentialId === ctx.auth.credentialId);
	}
	// Legacy sessions with neither user_id nor credential_id have no verifiable owner.
	return false;
}

async function resolveTokenDisplayName(ctx: ServiceCtx): Promise<string | null> {
	if (!ctx.auth || (ctx.auth.method !== "pk" && ctx.auth.method !== "pat")) {
		return null;
	}
	if (ctx.auth.displayName !== undefined) {
		return normalizeDisplayLabel(ctx.auth.displayName);
	}
	if (!ctx.auth.credentialId) return null;
	const row = await ctx.db
		.prepare("SELECT display_name FROM api_tokens WHERE id = ? AND user_id = ?")
		.bind(ctx.auth.credentialId, ctx.userId)
		.first<{ display_name: string | null }>();
	return normalizeDisplayLabel(row?.display_name);
}

/**
 * Resolve immutable write-time attribution for comments, issues, and activity rows.
 *
 * - Human (or unattributed internal) calls return synchronously with zero DB reads.
 * - Explicit `agentSessionId` is verified against workspace and actor/credential ownership.
 * - Omitted `agentSessionId` auto-resolves only when the calling credential holds a single
 *   live active session; multiple live sessions are ambiguous and never guessed, and an
 *   issue's current lease holder is never consulted.
 * - API tokens without a resolved session fall back only to their opt-in `display_name`,
 *   never their private `name`, secret, hash, or id.
 */
export async function resolveActionAttribution(
	ctx: ServiceCtx,
	providedSessionId?: string
): Promise<ActionAttribution> {
	if (ctx.authKind !== "agent") {
		return {
			authorKind: ctx.authKind ?? null,
			agentSessionId: null,
			agentName: null,
		};
	}

	const orm = drizzle(ctx.db, { schema });

	if (providedSessionId) {
		const session = await orm
			.select({
				id: schema.agentSessions.id,
				name: schema.agentSessions.name,
				userId: schema.agentSessions.userId,
				credentialId: schema.agentSessions.credentialId,
			})
			.from(schema.agentSessions)
			.where(
				and(
					eq(schema.agentSessions.id, providedSessionId),
					eq(schema.agentSessions.workspaceId, ctx.workspaceId)
				)
			)
			.get();
		if (session && isOwnedSessionForAttribution(ctx, session)) {
			return {
				authorKind: "agent",
				agentSessionId: session.id,
				agentName: normalizeDisplayLabel(session.name),
			};
		}
		return {
			authorKind: "agent",
			agentSessionId: null,
			agentName: await resolveTokenDisplayName(ctx),
		};
	}

	if (ctx.auth?.credentialId) {
		const cutoff = Math.floor(Date.now() / 1000) - SESSION_TTL_SECONDS;
		const live = await orm
			.select({
				id: schema.agentSessions.id,
				name: schema.agentSessions.name,
			})
			.from(schema.agentSessions)
			.where(
				and(
					eq(schema.agentSessions.workspaceId, ctx.workspaceId),
					eq(schema.agentSessions.credentialId, ctx.auth.credentialId),
					eq(schema.agentSessions.status, "active"),
					gt(schema.agentSessions.lastHeartbeatAt, cutoff),
					or(isNull(schema.agentSessions.userId), eq(schema.agentSessions.userId, ctx.userId))
				)
			)
			.limit(2);
		if (live.length === 1) {
			return {
				authorKind: "agent",
				agentSessionId: live[0].id,
				agentName: normalizeDisplayLabel(live[0].name),
			};
		}
	}

	return {
		authorKind: "agent",
		agentSessionId: null,
		agentName: await resolveTokenDisplayName(ctx),
	};
}
