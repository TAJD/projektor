import { drizzle, schema } from "@projektor/db";
import { and, eq } from "drizzle-orm";
import { isWorkspaceAdmin } from "./access";
import { assertControlsSession, isCallersSession } from "./agent-identity";
import { NotFoundError } from "./errors";
import type { ServiceCtx } from "./types";

export interface ActionAttribution {
	authorKind: "human" | "agent" | null;
	agentSessionId: string | null;
	agentName: string | null;
}

function normalizeDisplayLabel(raw: string | null | undefined): string | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	return trimmed.length > 0 ? trimmed : null;
}

/**
 * Resolve immutable write-time attribution for comments, issues, and activity rows.
 *
 * - A call that names no session does no DB reads.
 * - Naming a session the caller doesn't control is refused, as on the other coordination
 *   writes; an admin may name any session, but only their own is recorded.
 * - An agent is named only when the call passes its own explicit `agentSessionId`, verified
 *   against workspace and actor ownership with the same rule as `isCallersSession`
 *   (services/agent-identity.ts). There is no fallback that picks a live session from the
 *   credential: a missing name is better than a wrong one that can never be corrected.
 */
export async function resolveActionAttribution(
	ctx: ServiceCtx,
	providedSessionId?: string
): Promise<ActionAttribution> {
	// An admin outside an agent credential can be neither refused nor named: skip the read.
	const needsSession = ctx.authKind === "agent" || !isWorkspaceAdmin(ctx.role);
	const session =
		providedSessionId && needsSession ? await readControlledSession(ctx, providedSessionId) : null;
	if (ctx.authKind === "agent" && session && isCallersSession(ctx, session)) {
		return {
			authorKind: "agent",
			agentSessionId: session.id,
			agentName: normalizeDisplayLabel(session.name),
		};
	}
	return { authorKind: ctx.authKind ?? null, agentSessionId: null, agentName: null };
}

async function readControlledSession(ctx: ServiceCtx, id: string) {
	const session = await drizzle(ctx.db, { schema })
		.select({
			id: schema.agentSessions.id,
			name: schema.agentSessions.name,
			userId: schema.agentSessions.userId,
			credentialId: schema.agentSessions.credentialId,
		})
		.from(schema.agentSessions)
		.where(
			and(eq(schema.agentSessions.id, id), eq(schema.agentSessions.workspaceId, ctx.workspaceId))
		)
		.get();
	if (!session) {
		if (isWorkspaceAdmin(ctx.role)) return null;
		throw new NotFoundError("Agent session not found");
	}
	assertControlsSession(ctx, session);
	return session;
}
