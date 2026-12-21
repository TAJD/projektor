import { parseRank, RANK_BUCKETS, ranksBetween, ranksInBucket } from "@projektor/types";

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

// Unranked rows: rank '' is the column DEFAULT, so a Worker that predates the column (one
// still serving between migration and deploy, or a rollback) inserts ''. '' is "not yet
// ranked": it sorts first, is outside the unique index, never reaches parseRank, and the
// next create or move in the workspace (or the cron) gives such rows real keys at the top.
export const UNRANKED_HEAL_LIMIT = 500;

export const RANK_WRITE_ATTEMPTS = 5;
const STALE_MARKER = "__projektor_stale_rank__";

/** A write that lost a race: a failed guard or a unique-key collision. Retry it. */
export function isRankRace(err: unknown): boolean {
	const msg = String(err);
	return msg.includes(STALE_MARKER) || /malformed JSON|issues\.rank/i.test(msg);
}

/** Jittered exponential backoff before retry `attempt` (1-based), up to ~80ms. */
export function rankBackoff(attempt: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, Math.random() * 5 * 2 ** attempt));
}

/** The workspace's lowest rank: '' if it has unranked rows, unless `ranked`. */
async function minRank(db: D1Database, ws: string, ranked: boolean): Promise<string | null> {
	const row = await db
		.prepare(
			`SELECT MIN(rank) AS top FROM issues WHERE workspace_id = ?${ranked ? " AND rank > ''" : ""}`
		)
		.bind(ws)
		.first<{ top: string | null }>();
	return row?.top ?? null;
}

/**
 * Guards a batch that writes keys above the top of the order: it fails unless the top is
 * still in `bucket`. Writers that read the same top all land above it, in no guaranteed
 * relative order. A 2→0 wrap batch that moved the top into bucket 0 meanwhile would instead
 * leave keys in bucket 2 at the bottom.
 */
export function topBucketGuard(db: D1Database, ws: string, bucket: number): D1PreparedStatement {
	return db
		.prepare(
			`SELECT CASE WHEN COALESCE(
			   (SELECT substr(MIN(rank), 1, 1) FROM issues WHERE workspace_id = ?1 AND rank > ''), ?2) = ?2
			 THEN 1 ELSE json('${STALE_MARKER}') END`
		)
		.bind(ws, String(bucket));
}

/** Gives up to `limit` unranked issues keys above the top, newest first. Returns how many. */
export async function healUnrankedIssues(
	db: D1Database,
	ws: string,
	limit = UNRANKED_HEAL_LIMIT
): Promise<number> {
	// Oldest first, so with more rows than the limit each later batch (newer issues) lands
	// above the earlier ones; inside a batch the newest goes on top.
	const { results: oldest } = await db
		.prepare(
			`SELECT id FROM issues WHERE workspace_id = ? AND rank = ''
			 ORDER BY created_at, id LIMIT ?`
		)
		.bind(ws, limit)
		.all<{ id: string }>();
	if (oldest.length === 0) return 0;
	const rows = oldest.reverse();
	for (let attempt = 0; attempt < RANK_WRITE_ATTEMPTS; attempt++) {
		if (attempt > 0) await rankBackoff(attempt);
		const ranks = ranksBetween(null, await minRank(db, ws, true), rows.length, attempt > 0);
		const pairs = JSON.stringify(rows.map((r, i) => ({ id: r.id, r: ranks[i] })));
		try {
			const [, update] = await db.batch([
				topBucketGuard(db, ws, parseRank(ranks[0]).bucket),
				db
					.prepare(
						`UPDATE issues SET rank = j.value ->> 'r' FROM json_each(?) AS j
						 WHERE issues.workspace_id = ? AND issues.id = j.value ->> 'id' AND issues.rank = ''`
					)
					.bind(pairs, ws),
			]);
			return update.meta.changes ?? 0;
		} catch (err) {
			if (!isRankRace(err)) throw err;
		}
	}
	return 0;
}

/** The workspace's top rank (null if empty), first giving any unranked issues keys. */
export async function readTopRank(db: D1Database, ws: string): Promise<string | null> {
	const top = await minRank(db, ws, false);
	if (top !== "") return top;
	await healUnrankedIssues(db, ws);
	return minRank(db, ws, true);
}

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
		const top = await minRank(db, workspace_id, true);
		if (top === null) continue;
		const from = parseRank(top).bucket;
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
		if (isRankRace(err)) return "raced";
		throw err;
	}
	return "moved";
}

const UNRANKED_WORKSPACES_SQL =
	"SELECT DISTINCT workspace_id FROM issues INDEXED BY idx_issues_unranked WHERE rank = ''";

/**
 * One cron tick: gives unranked issues keys, starts rebalances for workspaces with long keys
 * and advances them. Batches go round-robin across workspaces, least recently served first,
 * so one large workspace cannot hold up the others for its whole rebalance.
 */
export async function runRankRebalance(
	db: D1Database,
	opts: { maxBatches?: number; batchSize?: number; now?: number } = {}
): Promise<{ batches: number; finished: string[]; healed: number }> {
	const now = opts.now ?? Math.floor(Date.now() / 1000);
	let healed = 0;
	const { results: unranked } = await db.prepare(UNRANKED_WORKSPACES_SQL).all<{
		workspace_id: string;
	}>();
	for (const { workspace_id } of unranked) healed += await healUnrankedIssues(db, workspace_id);

	await startRebalances(db, now);
	const { results: active } = await db
		.prepare(
			`SELECT workspace_id, from_bucket, to_bucket FROM rank_rebalances
			 ORDER BY processed_at, started_at, workspace_id`
		)
		.all<RebalanceState>();
	let budget = opts.maxBatches ?? RANK_REBALANCE_MAX_BATCHES;
	const finished: string[] = [];
	const served = new Set<string>();
	let batches = 0;
	while (budget > 0 && active.length > 0) {
		for (const state of [...active]) {
			if (budget === 0) break;
			budget--;
			batches++;
			served.add(state.workspace_id);
			if ((await rebalanceBatch(db, state, opts.batchSize)) !== "done") continue;
			await db
				.prepare("DELETE FROM rank_rebalances WHERE workspace_id = ? AND from_bucket = ?")
				.bind(state.workspace_id, state.from_bucket)
				.run();
			finished.push(state.workspace_id);
			active.splice(active.indexOf(state), 1);
		}
	}
	for (const ws of served) {
		if (finished.includes(ws)) continue;
		await db
			.prepare("UPDATE rank_rebalances SET processed_at = ? WHERE workspace_id = ?")
			.bind(now, ws)
			.run();
	}
	return { batches, finished, healed };
}
