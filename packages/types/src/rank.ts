import { generateNKeysBetween } from "fractional-indexing";

// An issue rank is "<bucket>|<key>": bucket is 0, 1 or 2 and key is a rocicorp
// fractional-indexing key (base62, ASCII order). Lower sorts higher. Plain binary string
// order is the rank order in both SQLite and JS. The bucket only changes during a
// background rebalance (services/rank-rebalance.ts), which rewrites a workspace's keys
// into the next bucket; while one runs, a workspace holds keys in two buckets.

export const RANK_BUCKETS = 3;
const RANK_PATTERN = /^([012])\|([0-9A-Za-z]+)$/;

export type ParsedRank = { bucket: number; key: string };

export function parseRank(rank: string): ParsedRank {
	const m = RANK_PATTERN.exec(rank);
	if (!m) throw new Error(`invalid rank: ${rank}`);
	return { bucket: Number(m[1]), key: m[2] };
}

export function formatRank(bucket: number, key: string): string {
	return `${bucket}|${key}`;
}

export function compareRanks(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

// Only two buckets ever coexist: (from, to) of a running rebalance. Of the pair, the
// one being emptied is the lower bucket, except for the 2→0 wrap, where it is 2.
function oldBucket(lo: number, hi: number): number {
	return lo === 0 && hi === RANK_BUCKETS - 1 ? hi : lo;
}

/**
 * `n` ascending ranks strictly between `before` and `after` (null = open end). When the
 * two sit in different buckets, the keys go on the side being rebalanced away from,
 * unbounded towards the bucket boundary, so they sort between the two either way.
 */
export function ranksBetween(before: string | null, after: string | null, n: number): string[] {
	const a = before === null ? null : parseRank(before);
	const b = after === null ? null : parseRank(after);
	if (a && b && a.bucket !== b.bucket) {
		const bucket = oldBucket(Math.min(a.bucket, b.bucket), Math.max(a.bucket, b.bucket));
		const keys =
			bucket === a.bucket
				? generateNKeysBetween(a.key, null, n)
				: generateNKeysBetween(null, b.key, n);
		return keys.map((k) => formatRank(bucket, k));
	}
	const bucket = a?.bucket ?? b?.bucket ?? 0;
	return generateNKeysBetween(a?.key ?? null, b?.key ?? null, n).map((k) => formatRank(bucket, k));
}

/** `n` ascending ranks in `bucket` between two ranks of that bucket (null = open end). */
export function ranksInBucket(
	bucket: number,
	before: string | null,
	after: string | null,
	n: number
): string[] {
	const key = (r: string | null) => (r === null ? null : parseRank(r).key);
	return generateNKeysBetween(key(before), key(after), n).map((k) => formatRank(bucket, k));
}

export function rankBetween(before: string | null, after: string | null): string {
	return ranksBetween(before, after, 1)[0];
}
