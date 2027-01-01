import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";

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

/** Plain fractional keys, for ordering things that need no bucket or jitter. */
export { generateNKeysBetween as plainKeysBetween };

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const JITTER_DIGITS = 3;

function randomDigits(): string {
	let s = "";
	for (let i = 0; i < JITTER_DIGITS; i++) {
		// A key must not end in "0", so the last digit is never "0".
		const last = i === JITTER_DIGITS - 1;
		s += DIGITS[(last ? 1 : 0) + Math.floor(Math.random() * (last ? 61 : 62))];
	}
	return s;
}

// A random key in (key, hi): key plus random digits, unless key is a prefix of hi and the
// digits overshoot it, in which case step key towards hi and draw again.
function jitterKey(key: string, hi: string | null): string {
	let k = key;
	for (let i = 0; i < 8; i++, k = generateKeyBetween(k, hi)) {
		const c = k + randomDigits();
		if (hi === null || c < hi) return c;
	}
	return k;
}

function keysBetween(lo: string | null, hi: string | null, n: number, jitter: boolean): string[] {
	const keys = generateNKeysBetween(lo, hi, n);
	return jitter ? keys.map((k, i) => jitterKey(k, keys[i + 1] ?? hi)) : keys;
}

/**
 * `n` ascending ranks strictly between `before` and `after` (null = open end). When the
 * two sit in different buckets, the keys go on the side being rebalanced away from,
 * unbounded towards the bucket boundary, so they sort between the two either way.
 * `jitter` makes the keys random within their gaps, so writers that read the same
 * neighbours still pick different keys.
 */
export function ranksBetween(
	before: string | null,
	after: string | null,
	n: number,
	jitter = false
): string[] {
	const a = before === null ? null : parseRank(before);
	const b = after === null ? null : parseRank(after);
	if (a && b && a.bucket !== b.bucket) {
		const bucket = oldBucket(Math.min(a.bucket, b.bucket), Math.max(a.bucket, b.bucket));
		const keys =
			bucket === a.bucket
				? keysBetween(a.key, null, n, jitter)
				: keysBetween(null, b.key, n, jitter);
		return keys.map((k) => formatRank(bucket, k));
	}
	const bucket = a?.bucket ?? b?.bucket ?? 0;
	return keysBetween(a?.key ?? null, b?.key ?? null, n, jitter).map((k) => formatRank(bucket, k));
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

export function rankBetween(before: string | null, after: string | null, jitter = false): string {
	return ranksBetween(before, after, 1, jitter)[0];
}
