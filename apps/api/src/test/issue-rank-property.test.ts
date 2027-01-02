import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { createIssue } from "../services/issue-create";
import { rankIssue } from "../services/issue-rank";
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

type Operation =
	| "create"
	| "burstCreate"
	| "burstMove"
	| "move"
	| "moveDuringRebalance"
	| "rebalance";

// How often each operation runs in one case. A fixed count, shuffled by the seed, so that
// every case runs every operation however short it is.
const MIX: Record<Operation, number> = {
	create: 2,
	burstCreate: 1,
	burstMove: 1,
	move: 5,
	moveDuringRebalance: 5,
	rebalance: 6,
};

const SEEDS = [1, 7, 42, 99, 123, 2024, 3, 11, 17, 23, 31, 57, 64, 88, 101, 256, 512, 999];

function shuffled<T>(rand: () => number, items: T[]): T[] {
	for (let i = items.length - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		[items[i], items[j]] = [items[j], items[i]];
	}
	return items;
}

/** A project of six issues, the reference order for it, and one method per operation. */
async function rankHarness(rand: () => number) {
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
	const rotations = new Set<number>();

	const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
	const burstSize = () => 2 + Math.floor(rand() * 4);
	const newIssue = async (title: string) =>
		((await createIssue(ctx, { projectId: f.projectId, title })) as { id: string }).id;
	const side = () => (rand() < 0.5 ? "above" : "below");
	const target = (anchor: string, to: "above" | "below") =>
		to === "above" ? { beforeId: anchor } : { afterId: anchor };
	const rotation = async () => {
		const state = await currentState(f.workspaceId);
		rotations.add(state.to_bucket);
		return state;
	};
	/** Picks an issue, another to anchor it to and a side, moves it, and mirrors the move. */
	const moveOne = async () => {
		const id = pick(ref);
		const anchor = pick(ref.filter((x) => x !== id));
		const to = side();
		await rankIssue(ctx, id, target(anchor, to));
		applyToRef(ref, id, anchor, to);
	};

	const operations: Record<Operation, () => Promise<void>> = {
		async create() {
			ref.unshift(await newIssue("p"));
		},
		async burstCreate() {
			const created = await Promise.all(
				Array.from({ length: burstSize() }, () => newIssue("burst"))
			);
			ref.splice(0, ref.length, ...(await expectBlock(f.workspaceId, ref, created, 0)));
		},
		async burstMove() {
			const anchor = pick(ref);
			const to = side();
			const movers = shuffled(
				rand,
				ref.filter((x) => x !== anchor)
			).slice(0, burstSize());
			await Promise.all(movers.map((m) => rankIssue(ctx, m, target(anchor, to))));
			const rest = ref.filter((x) => !movers.includes(x));
			const at = rest.indexOf(anchor) + (to === "below" ? 1 : 0);
			ref.splice(0, ref.length, ...(await expectBlock(f.workspaceId, rest, movers, at)));
		},
		move: moveOne,
		async moveDuringRebalance() {
			const state = await rotation();
			const size = 1 + Math.floor(rand() * 3);
			beforeNextRankWrite(() => batch(state, size));
			try {
				await moveOne();
			} finally {
				vi.restoreAllMocks();
			}
		},
		async rebalance() {
			await batch(await rotation(), 4 + Math.floor(rand() * 8));
		},
	};

	for (let i = 0; i < 6; i++) await operations.create();
	return {
		operations,
		rotations,
		async expectOrder(message: string) {
			expect(await dbOrder(f.workspaceId), message).toEqual(ref);
		},
	};
}

describe("issue rank property test", () => {
	it.each(SEEDS)("matches a reference array through random operations (seed %i)", async (seed) => {
		const rand = mulberry32(seed);
		const { operations, rotations, expectOrder } = await rankHarness(rand);
		const steps = shuffled(
			rand,
			Object.entries(MIX).flatMap(([name, times]) =>
				Array<Operation>(times).fill(name as Operation)
			)
		);

		for (const [step, name] of steps.entries()) {
			await operations[name]();
			await expectOrder(`step ${step}: ${name}`);
		}
		// Every rotation ran, the 2→0 wrap included.
		expect([...rotations].sort()).toEqual([0, 1, 2]);
	});
});
