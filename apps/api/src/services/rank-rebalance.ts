import { RANK_BUCKETS, ranksInBucket } from "@projektor/types";

// PROJ-1188: background bucket rotation for issue ranks. Moves only ever lengthen a key
// (each bisection of the same gap adds about one base62 digit per six moves), so a key past
// RANK_REBALANCE_MAX_LENGTH marks its workspace for a rebalance that rewrites every key into
// the next bucket as fresh short keys. The order never depends on it running: it only
// shortens keys, a bounded batch per cron tick, and the order is valid after every batch.
//
// Direction keeps migrated and unmigrated keys ordered against each other mid-rebalance:
// - 0→1 and 1→2 (the new bucket sorts after the old): migrate from the end of the list
//   backwards, each batch taking keys before the first already-migrated key.
// - 2→0 (wrap, the new bucket sorts before the old): migrate from the start forwards, each
//   batch taking keys after the last migrated key.

// 24 characters is the "<bucket>|" prefix plus a 22-digit key: backfilled keys are 8
// characters and fresh ones shorter, so it takes ~90 moves into one gap to get here, while
// a key this size still costs nothing noticeable in a row or an index entry. Must match the
// predicate of the idx_issues_long_rank partial index in migration 0090.
export const RANK_REBALANCE_MAX_LENGTH = 24;
export const RANK_REBALANCE_BATCH_SIZE = 500;
// Each batch is three D1 queries; ten keeps a tick well inside the per-invocation limits.
export const RANK_REBALANCE_MAX_BATCHES = 10;

const STALE_MARKER = "__projektor_stale_rank_batch__";

type RebalanceState = { workspace_id: string; from_bucket: number; to_bucket: number };
type Row = { id: string; rank: string };

// The keys of bucket b all fall strictly between "b|" and "b}" ('}' follows '|' in ASCII).
const bucketLo = (b: number) => `${b}|`;
const bucketHi = (b: number) => `${b}}`;

// INDEXED BY: without planner stats SQLite prefers scanning the whole (covering) workspace
// rank index; the partial index holds only the long-key rows.
export const LONG_RANK_WORKSPACES_SQL = `SELECT DISTINCT workspace_id
	 FROM issues INDEXED BY idx_issues_long_rank WHERE length(rank) > ${RANK_REBALANCE_MAX_LENGTH}
	 AND workspace_id NOT IN (SELECT workspace_id FROM rank_rebalances)`;

async function startRebalances(db: D1Database, now: number): Promise<void> {
	const { results } = await db.prepare(LONG_RANK_WORKSPACES_SQL).all<{ workspace_id: string }>();
	for (const { workspace_id } of results) {
		const top = await db
			.prepare("SELECT MIN(rank) AS top FROM issues WHERE workspace_id = ?")
			.bind(workspace_id)
			.first<{ top: string | null }>();
		if (!top?.top) continue;
		const from = Number(top.top[0]);
		await db
			.prepare(
				`INSERT OR IGNORE INTO rank_rebalances (workspace_id, from_bucket, to_bucket, started_at)
				 VALUES (?, ?, ?, ?)`
			)
			.bind(workspace_id, from, (from + 1) % RANK_BUCKETS, now)
			.run();
	}
}

/**
 * Migrates one batch of `state`'s workspace into its new bucket. "done" when the old bucket
 * is empty; "raced" when a concurrent move changed a row it read (nothing was written).
 */
export async function rebalanceBatch(
	db: D1Database,
	state: RebalanceState,
	batchSize = RANK_REBALANCE_BATCH_SIZE
): Promise<"moved" | "raced" | "done"> {
	const { workspace_id: ws, from_bucket: from, to_bucket: to } = state;
	const forward = to > from;
	const { results: read } = await db
		.prepare(
			`SELECT id, rank FROM issues WHERE workspace_id = ? AND rank > ? AND rank < ?
			 ORDER BY rank ${forward ? "DESC" : "ASC"} LIMIT ?`
		)
		.bind(ws, bucketLo(from), bucketHi(from), batchSize)
		.all<Row>();
	if (read.length === 0) return "done";
	const rows = forward ? read.reverse() : read;
	const boundary = await db
		.prepare(
			`SELECT ${forward ? "MIN" : "MAX"}(rank) AS r FROM issues
			 WHERE workspace_id = ? AND rank > ? AND rank < ?`
		)
		.bind(ws, bucketLo(to), bucketHi(to))
		.first<{ r: string | null }>();
	const edge = boundary?.r ?? null;
	const fresh = forward
		? ranksInBucket(to, null, edge, rows.length)
		: ranksInBucket(to, edge, null, rows.length);
	const pairs = JSON.stringify(rows.map((r, i) => ({ id: r.id, old: r.rank, r: fresh[i] })));
	// The batch is the whole run from its first row to the bucket boundary, so the guard checks
	// no row joined that run, every row still holds the key read, and the migrated edge is
	// unchanged. A batch is a transaction: a failed guard writes nothing.
	const [lo, hi] = forward
		? [rows[0].rank, bucketHi(from)]
		: [bucketLo(from), rows[rows.length - 1].rank];
	const guard = db
		.prepare(
			`SELECT CASE WHEN
			   (SELECT COUNT(*) FROM issues WHERE workspace_id = ?1 AND rank >= ?2 AND rank <= ?3) = ?4
			   AND (SELECT COUNT(*) FROM json_each(?5) AS j JOIN issues
			        ON issues.id = j.value ->> 'id' AND issues.workspace_id = ?1
			        AND issues.rank = j.value ->> 'old') = ?4
			   AND (SELECT ${forward ? "MIN" : "MAX"}(rank) FROM issues
			        WHERE workspace_id = ?1 AND rank > ?6 AND rank < ?7) IS ?8
			 THEN 1 ELSE json('${STALE_MARKER}') END`
		)
		.bind(ws, lo, hi, rows.length, pairs, bucketLo(to), bucketHi(to), edge);
	const update = db
		.prepare(
			`UPDATE issues SET rank = j.value ->> 'r' FROM json_each(?) AS j
			 WHERE issues.workspace_id = ? AND issues.id = j.value ->> 'id'
			   AND issues.rank = j.value ->> 'old'`
		)
		.bind(pairs, ws);
	try {
		await db.batch([guard, update]);
	} catch (err) {
		const msg = String(err);
		if (msg.includes(STALE_MARKER) || /malformed JSON|issues\.rank/i.test(msg)) return "raced";
		throw err;
	}
	return "moved";
}

/** One cron tick: starts rebalances for workspaces with long keys and advances them. */
export async function runRankRebalance(
	db: D1Database,
	opts: { maxBatches?: number; batchSize?: number; now?: number } = {}
): Promise<{ batches: number; finished: string[] }> {
	await startRebalances(db, opts.now ?? Math.floor(Date.now() / 1000));
	const { results: states } = await db
		.prepare(
			"SELECT workspace_id, from_bucket, to_bucket FROM rank_rebalances ORDER BY started_at, workspace_id"
		)
		.all<RebalanceState>();
	let budget = opts.maxBatches ?? RANK_REBALANCE_MAX_BATCHES;
	const finished: string[] = [];
	let batches = 0;
	for (const state of states) {
		while (budget > 0) {
			budget--;
			batches++;
			const outcome = await rebalanceBatch(db, state, opts.batchSize);
			if (outcome !== "done") continue;
			await db
				.prepare("DELETE FROM rank_rebalances WHERE workspace_id = ? AND from_bucket = ?")
				.bind(state.workspace_id, state.from_bucket)
				.run();
			finished.push(state.workspace_id);
			break;
		}
		if (budget === 0) break;
	}
	return { batches, finished };
}
