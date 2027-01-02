import { drizzle, schema } from "@projektor/db";
import { rankBetween } from "@projektor/types";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { RankIssueSchema } from "../schemas/issues";
import { canWriteProject, effectiveProjectRole, isWorkspaceAdmin } from "./access";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { resolveVisibleIssueIdParam } from "./issue-ref";
import {
	healUnrankedIssues,
	isRankRace,
	RANK_WRITE_ATTEMPTS,
	rankBackoff,
	readTopRank,
} from "./rank-rebalance";
import { broadcastWorkspaceEvent } from "./realtime";
import type { ServiceCtx } from "./types";

type RankRow = { id: string; rank: string };

async function readRankRow(ctx: ServiceCtx, id: string): Promise<RankRow | undefined> {
	const orm = drizzle(ctx.db, { schema });
	return orm
		.select({ id: schema.issues.id, rank: schema.issues.rank })
		.from(schema.issues)
		.where(and(eq(schema.issues.id, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
		.get();
}

async function rankNeighbour(
	ctx: ServiceCtx,
	anchor: RankRow,
	side: "above" | "below",
	movingId: string
): Promise<RankRow | undefined> {
	const orm = drizzle(ctx.db, { schema });
	const { rank, id } = schema.issues;
	return orm
		.select({ id, rank })
		.from(schema.issues)
		.where(
			and(
				eq(schema.issues.workspaceId, ctx.workspaceId),
				sql`${id} <> ${movingId}`,
				side === "above"
					? sql`${rank} < ${anchor.rank} AND ${rank} > ''`
					: sql`${rank} > ${anchor.rank}`
			)
		)
		.orderBy(side === "above" ? desc(rank) : asc(rank))
		.limit(1)
		.get();
}

type RankMovePlan = { id: string; rank: string; neighbours: RankRow[] };

/** Reads the anchor and its neighbour on `side` and picks a key between them. */
async function planRankMove(
	ctx: ServiceCtx,
	id: string,
	anchorId: string,
	side: "above" | "below",
	jitter: boolean
): Promise<RankMovePlan> {
	let anchor = await readRankRow(ctx, anchorId);
	if (anchor?.rank === "") {
		await healUnrankedIssues(ctx.db, ctx.workspaceId);
		anchor = await readRankRow(ctx, anchorId);
	}
	if (!anchor) throw new NotFoundError("Issue not found");
	if (anchor.rank === "")
		throw new ConflictError("The target issue has no rank yet; retry the move");
	const other = await rankNeighbour(ctx, anchor, side, id);
	const lo = side === "above" ? (other?.rank ?? null) : anchor.rank;
	const hi = side === "above" ? anchor.rank : (other?.rank ?? null);
	return { id, rank: rankBetween(lo, hi, jitter), neighbours: other ? [anchor, other] : [anchor] };
}

/**
 * The single-row compare-and-set write of a planned move: it applies only if both neighbours
 * still hold the keys that were read, so the key is still between them. Another issue landing
 * in the same gap meanwhile is accepted: both land inside the gap, but their relative order is
 * not guaranteed to match any one-at-a-time order of the two moves.
 * Returns false when it lost a race (nothing was written).
 */
async function applyRankMove(ctx: ServiceCtx, plan: RankMovePlan): Promise<boolean> {
	const held = plan.neighbours.map(
		() => "AND EXISTS (SELECT 1 FROM issues WHERE id = ? AND workspace_id = ? AND rank = ?)"
	);
	try {
		const res = await ctx.db
			.prepare(`UPDATE issues SET rank = ? WHERE id = ? AND workspace_id = ?\n${held.join("\n")}`)
			.bind(
				plan.rank,
				plan.id,
				ctx.workspaceId,
				...plan.neighbours.flatMap((n) => [n.id, ctx.workspaceId, n.rank])
			)
			.run();
		return (res.meta.changes ?? 0) === 1;
	} catch (err) {
		if (isRankRace(err)) return false;
		throw err;
	}
}

export async function rankIssue(ctx: ServiceCtx, rawId: string, raw: unknown) {
	const parsed = RankIssueSchema.safeParse(raw);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const id = await resolveVisibleIssueIdParam(ctx, rawId);
	const side = parsed.data.beforeId !== undefined ? "above" : "below";
	const anchorId = await resolveVisibleIssueIdParam(
		ctx,
		(parsed.data.beforeId ?? parsed.data.afterId) as string
	);
	if (anchorId === id)
		throw new ValidationError({
			formErrors: ["An issue cannot be ranked relative to itself"],
			fieldErrors: {},
		});

	const orm = drizzle(ctx.db, { schema });
	const existing = await orm
		.select({ projectId: schema.issues.projectId })
		.from(schema.issues)
		.where(and(eq(schema.issues.id, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
		.get();
	if (!existing) throw new NotFoundError("Issue not found");
	if (!isWorkspaceAdmin(ctx.role)) {
		const projRole = await effectiveProjectRole(ctx, existing.projectId);
		if (projRole === null) throw new NotFoundError("Issue not found");
		if (!canWriteProject(projRole)) throw new ForbiddenError("Insufficient permissions");
	}

	// Gives any unranked issues their keys first, so a move to the top lands above them.
	await readTopRank(ctx.db, ctx.workspaceId);
	for (let attempt = 0; attempt < RANK_WRITE_ATTEMPTS; attempt++) {
		if (attempt > 0) await rankBackoff(attempt);
		const plan = await planRankMove(ctx, id, anchorId, side, attempt > 0);
		if (!(await applyRankMove(ctx, plan))) continue;
		await broadcastWorkspaceEvent(ctx, {
			type: "issue.updated",
			projectId: existing.projectId,
			data: { id, updates: { rank: plan.rank } },
		});
		return { id, rank: plan.rank };
	}
	throw new ConflictError("The issues around the target moved at the same moment; retry the move");
}
