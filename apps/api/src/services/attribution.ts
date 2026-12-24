import { drizzle, schema } from "@projektor/db";
import { and, eq } from "drizzle-orm";
import { isCallersSession } from "./agent-identity";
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
 * - Human (or unattributed internal) calls return synchronously with zero DB reads.
 * - An agent is named only when the call passes its own explicit `agentSessionId`, verified
 *   against workspace and actor ownership with the same rule as `isCallersSession`
 *   (services/agent-identity.ts). There is no fallback that picks a live session from the
 *   credential: a missing name is better than a wrong one that can never be corrected.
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

	if (providedSessionId) {
		const orm = drizzle(ctx.db, { schema });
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
		if (session && isCallersSession(ctx, session)) {
			return {
				authorKind: "agent",
				agentSessionId: session.id,
				agentName: normalizeDisplayLabel(session.name),
			};
		}
	}

	return {
		authorKind: "agent",
		agentSessionId: null,
		agentName: null,
	};
}
