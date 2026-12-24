import { drizzle, schema } from "@projektor/db";
import { type ActionAttribution, resolveActionAttribution } from "./attribution";
import type { ServiceCtx } from "./types";

export async function recordActivity(
	ctx: ServiceCtx,
	opts: Readonly<{
		entityType: "issue" | "wiki_page" | "project" | "group" | "workspace";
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
