import { env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { createIssue, rankIssue } from "../services/issues";
import { rebalanceBatch } from "../services/rank-rebalance";
import type { ServiceCtx } from "../services/types";
import { seedProjectFixture } from "./helpers";
import { beforeNextRankWrite } from "./rank-helpers";

// PROJ-1188: random sequences of creates, moves, moves interleaved with a rebalance batch
// (between its reads and its write), rebalance batches across every bucket rotation, and
// bursts of concurrent creates or concurrent moves into one gap, checked against a reference
// array after every step. Concurrent writers land inside their gap in no guaranteed order, so
// a burst is checked for where its issues landed as a group, then the reference adopts it.

function mulberry32(seed: number): () => number {
	let a = seed;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

type State = { workspace_id: string; from_bucket: number; to_bucket: number };

async function dbOrder(workspaceId: string): Promise<string[]> {
	const { results } = await env.DB.prepare(
		"SELECT id FROM issues WHERE workspace_id = ? ORDER BY rank"
	)
		.bind(workspaceId)
		.all<{ id: string }>();
	return results.map((r) => r.id);
}

async function currentState(workspaceId: string): Promise<State> {
	const row = await env.DB.prepare(
		"SELECT workspace_id, from_bucket, to_bucket FROM rank_rebalances WHERE workspace_id = ?"
	)
		.bind(workspaceId)
		.first<State>();
	if (row) return row;
	const top = await env.DB.prepare("SELECT MIN(rank) AS top FROM issues WHERE workspace_id = ?")
		.bind(workspaceId)
		.first<{ top: string }>();
	const from = Number(top?.top[0]);
	const state = { workspace_id: workspaceId, from_bucket: from, to_bucket: (from + 1) % 3 };
	await env.DB.prepare(
		"INSERT INTO rank_rebalances (workspace_id, from_bucket, to_bucket, started_at) VALUES (?, ?, ?, 0)"
	)
		.bind(workspaceId, state.from_bucket, state.to_bucket)
		.run();
	return state;
}

async function batch(state: State, size: number): Promise<void> {
	if ((await rebalanceBatch(env.DB, state, size)) === "done")
		await env.DB.prepare("DELETE FROM rank_rebalances WHERE workspace_id = ?")
			.bind(state.workspace_id)
			.run();
}

/** Checks a burst landed as one block at `at` in the rest of the order; returns the order. */
async function expectBlock(
	workspaceId: string,
	rest: string[],
	burst: string[],
	at: number
): Promise<string[]> {
	const order = await dbOrder(workspaceId);
	expect(order.filter((id) => !burst.includes(id))).toEqual(rest);
	expect(new Set(order.slice(at, at + burst.length))).toEqual(new Set(burst));
	return order;
}

function applyToRef(ref: string[], id: string, anchor: string, side: "above" | "below") {
	ref.splice(ref.indexOf(id), 1);
	ref.splice(ref.indexOf(anchor) + (side === "below" ? 1 : 0), 0, id);
}

// Each seed is a short run, so no one test does much work: the batches are large enough
// that a seed still rotates through every bucket within its steps.
const SEEDS = [1, 7, 42, 99, 123, 2024];
const STEPS = 60;

describe("issue rank property test", () => {
	for (const seed of SEEDS) {
		it(`matches a reference array through random operations (seed ${seed})`, async () => {
			const rand = mulberry32(seed);
			const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
			const f = await seedProjectFixture();
			const ctx: ServiceCtx = {
				db: env.DB,
				kv: env.KV,
				r2: env.R2,
				workspaceId: f.workspaceId,
				userId: f.userId,
				role: "owner",
			};
			const ref: string[] = [];
			const create = async () => {
				const { id } = (await createIssue(ctx, { projectId: f.projectId, title: "p" })) as {
					id: string;
				};
				ref.unshift(id);
			};
			for (let i = 0; i < 6; i++) await create();

			const buckets = new Set<number>();
			for (let step = 0; step < STEPS; step++) {
				const r = rand();
				const id = pick(ref);
				const anchor = pick(ref.filter((x) => x !== id));
				const side = rand() < 0.5 ? "above" : "below";
				if (r < 0.1) {
					await create();
				} else if (r < 0.16) {
					const created = await Promise.all(
						Array.from({ length: 2 + Math.floor(rand() * 4) }, () =>
							createIssue(ctx, { projectId: f.projectId, title: "burst" })
						)
					);
					const order = await expectBlock(
						f.workspaceId,
						ref,
						created.map((c) => c.id),
						0
					);
					ref.splice(0, ref.length, ...order);
				} else if (r < 0.22) {
					const movers = ref
						.filter((x) => x !== anchor)
						.sort(() => rand() - 0.5)
						.slice(0, 2 + Math.floor(rand() * 4));
					await Promise.all(
						movers.map((m) =>
							rankIssue(ctx, m, side === "above" ? { beforeId: anchor } : { afterId: anchor })
						)
					);
					const rest = ref.filter((x) => !movers.includes(x));
					const at = rest.indexOf(anchor) + (side === "below" ? 1 : 0);
					ref.splice(0, ref.length, ...(await expectBlock(f.workspaceId, rest, movers, at)));
				} else if (r < 0.45) {
					await rankIssue(ctx, id, side === "above" ? { beforeId: anchor } : { afterId: anchor });
					applyToRef(ref, id, anchor, side);
				} else if (r < 0.7) {
					const state = await currentState(f.workspaceId);
					const size = 1 + Math.floor(rand() * 3);
					beforeNextRankWrite(() => batch(state, size));
					try {
						await rankIssue(ctx, id, side === "above" ? { beforeId: anchor } : { afterId: anchor });
					} finally {
						vi.restoreAllMocks();
					}
					applyToRef(ref, id, anchor, side);
				} else {
					const state = await currentState(f.workspaceId);
					buckets.add(state.to_bucket);
					await batch(state, 1 + Math.floor(rand() * 8));
				}
				expect(await dbOrder(f.workspaceId), `step ${step}`).toEqual(ref);
			}
			// Every rotation ran, the 2→0 wrap included.
			expect([...buckets].sort()).toEqual([0, 1, 2]);
		});
	}
});
