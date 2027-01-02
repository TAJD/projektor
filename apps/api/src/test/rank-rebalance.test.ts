import { env } from "cloudflare:workers";
import { compareRanks, parseRank } from "@projektor/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createIssue } from "../services/issue-create";
import { rankIssue } from "../services/issue-rank";
import { listIssues } from "../services/issues";
import {
	healUnrankedIssues,
	LONG_RANK_WORKSPACES_SQL,
	RANK_REBALANCE_MAX_LENGTH,
	rebalanceBatch,
	runRankRebalance,
} from "../services/rank-rebalance";
import type { ServiceCtx } from "../services/types";
import { seedIssues, seedProjectFixture } from "./helpers";
import { insertWithoutRank } from "./rank-helpers";

type Fixture = Awaited<ReturnType<typeof seedProjectFixture>>;

const ctxFor = (f: Fixture): ServiceCtx => ({
	db: env.DB,
	kv: env.KV,
	r2: env.R2,
	workspaceId: f.workspaceId,
	userId: f.userId,
	role: "owner",
});

async function order(workspaceId: string): Promise<string[]> {
	const { results } = await env.DB.prepare(
		"SELECT id FROM issues WHERE workspace_id = ? ORDER BY rank"
	)
		.bind(workspaceId)
		.all<{ id: string }>();
	return results.map((r) => r.id);
}

async function ranks(workspaceId: string): Promise<string[]> {
	const { results } = await env.DB.prepare(
		"SELECT rank FROM issues WHERE workspace_id = ? ORDER BY rank"
	)
		.bind(workspaceId)
		.all<{ rank: string }>();
	return results.map((r) => r.rank);
}

async function stateOf(workspaceId: string) {
	return env.DB.prepare("SELECT from_bucket, to_bucket FROM rank_rebalances WHERE workspace_id = ?")
		.bind(workspaceId)
		.first<{ from_bucket: number; to_bucket: number }>();
}

/** A key of exactly `length` characters in `bucket`, sorting by `n`. */
function longRank(bucket: number, n: number, length: number): string {
	const head = `${bucket}|a${"0123456789"[n % 10]}`;
	return head + "V".repeat(length - head.length);
}

/** n issues ranked in the given order with the given ranks (ascending). */
async function seedWithRanks(f: Fixture, rankList: string[]): Promise<string[]> {
	const createdAt = Math.floor(Date.now() / 1000);
	const ids = await seedIssues(
		f.workspaceId,
		f.projectId,
		f.userId,
		rankList.map(() => ({ title: "Seeded issue", createdAt }))
	);
	const setRank = env.DB.prepare("UPDATE issues SET rank = ? WHERE id = ?");
	await env.DB.batch([
		...ids.map((id) => setRank.bind(`1|${id.replace(/-/g, "")}`, id)),
		...ids.map((id, i) => setRank.bind(rankList[i], id)),
	]);
	return ids;
}

/** Ascending keys of increasing length, ending past the threshold, all in `bucket`. */
function growingRanks(bucket: number, n: number): string[] {
	return Array.from(
		{ length: n },
		(_, i) => `${bucket}|a${"0123456789ABCDEF"[i]}${"V".repeat(22)}`
	);
}

async function startState(workspaceId: string, from: number, to: number) {
	await env.DB.prepare(
		"INSERT INTO rank_rebalances (workspace_id, from_bucket, to_bucket, started_at) VALUES (?, ?, ?, 0)"
	)
		.bind(workspaceId, from, to)
		.run();
}

async function runToCompletion(
	workspaceId: string,
	from: number,
	to: number,
	batchSize: number,
	expected: string[]
) {
	for (let i = 0; i < 100; i++) {
		const outcome = await rebalanceBatch(
			env.DB,
			{ workspace_id: workspaceId, from_bucket: from, to_bucket: to },
			batchSize
		);
		expect(await order(workspaceId)).toEqual(expected);
		if (outcome === "done") return;
	}
	throw new Error("rebalance did not finish");
}

describe("rank rebalance", () => {
	beforeEach(async () => {
		// Ticks are global: clear other tests' long keys so a tick only sees this test's workspaces.
		await env.DB.prepare(
			`DELETE FROM issues WHERE length(rank) > ${RANK_REBALANCE_MAX_LENGTH}`
		).run();
		await env.DB.prepare("DELETE FROM rank_rebalances").run();
		await env.DB.prepare("DELETE FROM issues WHERE rank = ''").run();
	});

	it("gives unranked issues keys at the top, newest first, in the cron tick", async () => {
		const f = await seedProjectFixture();
		const [top] = await seedWithRanks(f, ["0|a0"]);
		const older = await insertWithoutRank(f.workspaceId, f.projectId, f.userId, 1_800_000_000);
		const newer = await insertWithoutRank(f.workspaceId, f.projectId, f.userId, 1_800_000_001);

		const tick = await runRankRebalance(env.DB, { now: 100 });

		expect(tick.healed).toBe(2);
		expect(await order(f.workspaceId)).toEqual([newer, older, top]);
		for (const r of await ranks(f.workspaceId)) expect(parseRank(r).bucket).toBe(0);
	});

	it("heals more unranked issues than one batch takes newest first overall", async () => {
		const f = await seedProjectFixture();
		const [top] = await seedWithRanks(f, ["0|a0"]);
		const unranked: string[] = [];
		for (let n = 0; n < 5; n++) {
			unranked.push(
				await insertWithoutRank(f.workspaceId, f.projectId, f.userId, 1_800_000_000 + n)
			);
		}

		const healed: number[] = [];
		for (let n = 0; n < 4; n++) healed.push(await healUnrankedIssues(env.DB, f.workspaceId, 2));

		expect(healed).toEqual([2, 2, 1, 0]);
		expect(await order(f.workspaceId)).toEqual([...unranked].reverse().concat(top));
	});

	it("serves workspaces round-robin, least recently served first", async () => {
		const big = await seedProjectFixture();
		const small = await seedProjectFixture();
		await seedWithRanks(big, growingRanks(0, 10));
		await seedWithRanks(small, growingRanks(0, 2));
		await startState(big.workspaceId, 0, 1);
		const migrated = async (ws: string) =>
			(await ranks(ws)).filter((r) => parseRank(r).bucket === 1).length;
		const tick = (maxBatches: number, now: number) =>
			runRankRebalance(env.DB, { maxBatches, batchSize: 1, now });

		// big started first, so it goes first; then small, which has waited longest.
		await tick(1, 100);
		expect([await migrated(big.workspaceId), await migrated(small.workspaceId)]).toEqual([1, 0]);
		await tick(1, 200);
		expect([await migrated(big.workspaceId), await migrated(small.workspaceId)]).toEqual([1, 1]);
		// A larger budget goes round the workspaces instead of draining the first.
		await tick(2, 300);
		expect([await migrated(big.workspaceId), await migrated(small.workspaceId)]).toEqual([2, 2]);
		const last = await tick(3, 400);
		expect(last.finished).toEqual([small.workspaceId]);
		expect(await migrated(big.workspaceId)).toBe(4);
	});

	for (const [from, to, size] of [
		[0, 1, 7],
		[1, 2, 7],
		[2, 0, 4],
	]) {
		it(`pages the rank order exactly across a ${from}→${to} batch that moves the cursor row`, async () => {
			const f = await seedProjectFixture();
			const ctx = ctxFor(f);
			const ids = await seedWithRanks(
				f,
				Array.from({ length: 9 }, (_, i) => `${from}|a${i}`)
			);
			const page1 = await listIssues(ctx, { orderBy: "rank", limit: 3 });
			expect(page1.items.map((i) => i.id)).toEqual(ids.slice(0, 3));

			await startState(f.workspaceId, from, to);
			const state = { workspace_id: f.workspaceId, from_bucket: from, to_bucket: to };
			expect(await rebalanceBatch(env.DB, state, size)).toBe("moved");
			expect(parseRank((await ranks(f.workspaceId))[2]).bucket).toBe(to);

			const rest: string[] = [];
			let cursor = page1.nextCursor;
			for (let pages = 0; cursor && pages < 10; pages++) {
				const page = await listIssues(ctx, { orderBy: "rank", limit: 3, cursor });
				rest.push(...page.items.map((i) => i.id as string));
				cursor = page.nextCursor;
			}
			expect(rest).toEqual(ids.slice(3));
		});
	}

	it("starts only for a workspace holding a key longer than the threshold", async () => {
		const atLimit = await seedProjectFixture();
		const over = await seedProjectFixture();
		await seedWithRanks(atLimit, ["0|a0", longRank(0, 1, RANK_REBALANCE_MAX_LENGTH)]);
		const overIds = await seedWithRanks(over, [
			"0|a0",
			longRank(0, 1, RANK_REBALANCE_MAX_LENGTH + 1),
		]);

		const tick = await runRankRebalance(env.DB, { now: 100 });

		expect(tick.finished).toEqual([over.workspaceId]);
		expect(await ranks(atLimit.workspaceId)).toEqual([
			"0|a0",
			longRank(0, 1, RANK_REBALANCE_MAX_LENGTH),
		]);
		expect(await order(over.workspaceId)).toEqual(overIds);
		expect((await ranks(over.workspaceId)).every((r) => parseRank(r).bucket === 1)).toBe(true);
	});

	it("finds long keys through the partial index, not a scan of issues", async () => {
		const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${LONG_RANK_WORKSPACES_SQL}`).all<{
			detail: string;
		}>();
		const plan = results.map((r) => r.detail).join("\n");
		expect(plan).toContain("idx_issues_long_rank");
		expect(plan).not.toContain("idx_issues_workspace_rank");
	});

	it("resumes across ticks, a bounded number of rows each, with the order intact after each", async () => {
		const f = await seedProjectFixture();
		const ids = await seedWithRanks(f, growingRanks(0, 10));
		const before = new Map((await ranks(f.workspaceId)).map((r, i) => [ids[i], r]));

		let ticks = 0;
		while (ticks < 20) {
			const snapshot = await ranks(f.workspaceId);
			const tick = await runRankRebalance(env.DB, { maxBatches: 1, batchSize: 3, now: 100 });
			ticks++;
			expect(tick.batches).toBe(1);
			const after = await ranks(f.workspaceId);
			expect(after.filter((r) => !snapshot.includes(r)).length).toBeLessThanOrEqual(3);
			expect(await order(f.workspaceId)).toEqual(ids);
			if (tick.finished.includes(f.workspaceId)) break;
			expect(await stateOf(f.workspaceId)).toEqual({ from_bucket: 0, to_bucket: 1 });
		}
		// 10 rows at 3 a batch: 4 migrating ticks, then the one that finds bucket 0 empty.
		expect(ticks).toBe(5);
		expect(await stateOf(f.workspaceId)).toBeNull();
		const finalRanks = await ranks(f.workspaceId);
		expect(finalRanks.every((r) => parseRank(r).bucket === 1)).toBe(true);
		for (const [i, id] of ids.entries())
			expect(finalRanks[i].length).toBeLessThan((before.get(id) as string).length);
		expect(Math.max(...finalRanks.map((r) => r.length))).toBeLessThanOrEqual(6);
	});

	it("rotates 0→1, 1→2 and wraps 2→0, the order valid after every batch", async () => {
		const f = await seedProjectFixture();
		const ids = await seedWithRanks(f, growingRanks(0, 7));
		for (const [from, to] of [
			[0, 1],
			[1, 2],
			[2, 0],
		]) {
			await startState(f.workspaceId, from, to);
			await runToCompletion(f.workspaceId, from, to, 2, ids);
			await env.DB.prepare("DELETE FROM rank_rebalances WHERE workspace_id = ?")
				.bind(f.workspaceId)
				.run();
			expect((await ranks(f.workspaceId)).every((r) => parseRank(r).bucket === to)).toBe(true);
		}
	});

	it("leaves other workspaces' keys alone", async () => {
		const a = await seedProjectFixture();
		const b = await seedProjectFixture();
		const keys = growingRanks(0, 5);
		const aIds = await seedWithRanks(a, keys);
		await seedWithRanks(b, keys);
		await startState(a.workspaceId, 0, 1);
		await runToCompletion(a.workspaceId, 0, 1, 2, aIds);
		expect(await ranks(b.workspaceId)).toEqual(keys);
	});

	describe("interleaved with moves and creates", () => {
		for (const [from, to] of [
			[0, 1],
			[2, 0],
		]) {
			it(`keeps a reference order through moves across the ${from}→${to} boundary`, async () => {
				const f = await seedProjectFixture();
				const ctx = ctxFor(f);
				const ref = await seedWithRanks(
					f,
					Array.from({ length: 8 }, (_, i) => `${from}|a${i}`)
				);
				await startState(f.workspaceId, from, to);
				const state = { workspace_id: f.workspaceId, from_bucket: from, to_bucket: to };
				const move = async (id: string, anchor: string, side: "beforeId" | "afterId") => {
					await rankIssue(ctx, id, { [side]: anchor });
					ref.splice(ref.indexOf(id), 1);
					ref.splice(ref.indexOf(anchor) + (side === "afterId" ? 1 : 0), 0, id);
					expect(await order(f.workspaceId)).toEqual(ref);
				};

				expect(await rebalanceBatch(env.DB, state, 3)).toBe("moved");
				const bucketsNow = await ranks(f.workspaceId);
				// The boundary between migrated and unmigrated rows, in list order.
				const migrated = bucketsNow.filter((r) => parseRank(r).bucket === to).length;
				const edge = from < to ? bucketsNow.length - migrated : migrated;
				await move(ref[0], ref[edge], "beforeId");
				await move(ref[ref.length - 1], ref[edge - 1], "afterId");
				const created = (await createIssue(ctx, { projectId: f.projectId, title: "top" })) as {
					id: string;
				};
				ref.unshift(created.id);
				expect(await order(f.workspaceId)).toEqual(ref);

				expect(await rebalanceBatch(env.DB, state, 3)).toBe("moved");
				expect(await order(f.workspaceId)).toEqual(ref);
				await move(ref[2], ref[ref.length - 1], "afterId");
				await runToCompletion(f.workspaceId, from, to, 3, ref);
				expect((await ranks(f.workspaceId)).every((r) => parseRank(r).bucket === to)).toBe(true);
			});
		}

		it("drops a batch that raced a move into its run, writing nothing", async () => {
			const f = await seedProjectFixture();
			const ctx = ctxFor(f);
			const ids = await seedWithRanks(f, ["0|a0", "0|a1", "0|a2", "0|a3"]);
			const state = { workspace_id: f.workspaceId, from_bucket: 0, to_bucket: 1 };
			const origBatch = env.DB.batch.bind(env.DB);
			let before: string[] = [];
			vi.spyOn(env.DB, "batch").mockImplementationOnce(async (stmts) => {
				// Between the batch's read and its write, move the head into the tail it read.
				await rankIssue(ctx, ids[0], { afterId: ids[2] });
				before = await ranks(f.workspaceId);
				return origBatch(stmts);
			});
			try {
				expect(await rebalanceBatch(env.DB, state, 2)).toBe("raced");
			} finally {
				vi.restoreAllMocks();
			}
			expect(await ranks(f.workspaceId)).toEqual(before);
			const ref = [ids[1], ids[2], ids[0], ids[3]];
			expect(await order(f.workspaceId)).toEqual(ref);
			await runToCompletion(f.workspaceId, 0, 1, 2, ref);
		});

		it("re-reads a create that raced the final 2→0 batch, so it still lands on top", async () => {
			const f = await seedProjectFixture();
			const ctx = ctxFor(f);
			const ids = await seedWithRanks(f, ["2|a0", "2|a1"]);
			const state = { workspace_id: f.workspaceId, from_bucket: 2, to_bucket: 0 };
			const origBatch = env.DB.batch.bind(env.DB);
			let fired = false;
			vi.spyOn(env.DB, "batch").mockImplementation(async (stmts) => {
				if (!fired) {
					fired = true;
					// The create read "2|a0" as its top; now the whole list moves to bucket 0.
					expect(await rebalanceBatch(env.DB, state, 10)).toBe("moved");
				}
				return origBatch(stmts);
			});
			let created: { id: string };
			try {
				created = (await createIssue(ctx, { projectId: f.projectId, title: "n" })) as {
					id: string;
				};
			} finally {
				vi.restoreAllMocks();
			}
			expect(await order(f.workspaceId)).toEqual([created.id, ...ids]);
			const all = await ranks(f.workspaceId);
			expect(all.every((r) => parseRank(r).bucket === 0)).toBe(true);
			expect(compareRanks(all[0], all[1])).toBe(-1);
		});
	});
});
