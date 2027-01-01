// Splits a page's Markdown into top-level blocks and works out which stored block rows a
// save has to change.

import { plainKeysBetween } from "@projektor/types";
import { Lexer, Marked, type Token } from "marked";
import { FRONTMATTER_RE } from "./wiki-frontmatter";

export type Block = { type: string; markdown: string; gap: string };
export type BlockRow = Block & { id: string; ord: string };

/** The first row's type when a page starts with frontmatter or blank lines. */
export const PREFIX_TYPE = "prefix";

const marked = new Marked();

// A page with more blocks than this keeps no rows: far enough past this many, a save runs a
// Worker out of memory. Frontmatter isn't counted.
export const MAX_BLOCKS = 10_000;

const TOO_MANY_BLOCKS = Symbol("too many blocks");

/** marked's top-level block tokens, or null as soon as there are more than MAX_BLOCKS. */
function blockTokens(markdown: string): Token[] | null {
	const tokens: Token[] = [];
	let blocks = 0;
	// marked adds each token with push(), so throwing there stops it mid-page.
	tokens.push = (...added) => {
		if (added[0].type !== "space" && ++blocks > MAX_BLOCKS) throw TOO_MANY_BLOCKS;
		return Array.prototype.push.apply(tokens, added);
	};
	try {
		// Block tokens only: the inline pass costs most of the time and moves no boundary.
		return new Lexer(marked.defaults).blockTokens(markdown, tokens);
	} catch (e) {
		if (e === TOO_MANY_BLOCKS) return null;
		throw e;
	}
}

/**
 * The blocks of `content`, or null if there are too many or they don't join back to
 * exactly `content`.
 */
export function splitBlocks(content: string): Block[] | null {
	const frontmatter = FRONTMATTER_RE.exec(content)?.[0] ?? "";
	const prefix: Block = { type: PREFIX_TYPE, markdown: frontmatter, gap: "" };
	const blocks: Block[] = [];
	// lex() turns CR into LF before splitting, so a page with CRs never joins back.
	const body = content.slice(frontmatter.length).replace(/\r\n?/g, "\n");
	const tokens = blockTokens(body);
	if (!tokens) return null;
	for (const token of tokens) {
		if (token.type === "space") {
			(blocks.at(-1) ?? prefix).gap += token.raw;
			continue;
		}
		// Not /\n+$/, which backtracks quadratically on a long run of blank lines mid-block.
		let end = token.raw.length;
		while (token.raw[end - 1] === "\n") end--;
		blocks.push({ type: token.type, markdown: token.raw.slice(0, end), gap: token.raw.slice(end) });
	}
	if (prefix.markdown || prefix.gap) blocks.unshift(prefix);
	return blocks.map((b) => b.markdown + b.gap).join("") === content ? blocks : null;
}

// How far from its own position a block looks for an old block to pair with, so a full
// rewrite, or thousands of identical blocks, isn't every pair.
const REACH = 50;
const THRESHOLD = 0.5;

/** Which old block each new block takes its id from, or null for a new id. */
export function matchBlocks(before: readonly string[], after: readonly string[]) {
	const ids: (number | null)[] = after.map(() => null);
	const used = new Set<number>();
	const take = (a: number, b: number) => {
		ids[a] = b;
		used.add(b);
	};
	const counted = new Map<string, Map<string, number>>();
	const wordsOf = (text: string) => {
		let counts = counted.get(text);
		if (!counts) {
			counts = words(text);
			counted.set(text, counts);
		}
		return counts;
	};

	// Exact text in the same order (longest common subsequence), found as the longest
	// rising chain of equal pairs.
	const n = after.length;
	const m = before.length;
	const at = new Map<string, number[]>();
	before.forEach((text, j) => {
		const list = at.get(text);
		if (list) list.push(j);
		else at.set(text, [j]);
	});
	type Link = { i: number; j: number; prev: Link | undefined };
	const ends: Link[] = [];
	const seen = new Map<string, number>();
	after.forEach((text, i) => {
		const list = at.get(text);
		if (!list) return;
		const nth = seen.get(text) ?? 0;
		seen.set(text, nth + 1);
		const mid = Math.min(nth, list.length - 1);
		for (let k = Math.min(list.length - 1, mid + REACH); k >= Math.max(0, mid - REACH); k--) {
			const j = list[k];
			let low = 0;
			let high = ends.length;
			while (low < high) {
				const half = (low + high) >> 1;
				if (ends[half].j < j) low = half + 1;
				else high = half;
			}
			if (ends[low]?.j !== j) ends[low] = { i, j, prev: ends[low - 1] };
		}
	});
	for (let link = ends.at(-1); link; link = link.prev) take(link.i, link.j);
	const anchors = ids.slice();

	// Exact text anywhere. Reversed, so pop() hands out the earliest first.
	const spare = new Map<string, number[]>();
	for (let j = m - 1; j >= 0; j--) {
		if (used.has(j)) continue;
		const list = spare.get(before[j]);
		if (list) list.push(j);
		else spare.set(before[j], [j]);
	}
	after.forEach((text, i) => {
		if (ids[i] !== null) return;
		const j = spare.get(text)?.pop();
		if (j !== undefined) take(i, j);
	});

	// Similar text between the same two anchors.
	for (let start = 0, low = -1; start < n; ) {
		if (anchors[start] !== null) {
			low = anchors[start] as number;
			start++;
			continue;
		}
		let end = start;
		while (end < n && anchors[end] === null) end++;
		const high = end < n ? (anchors[end] as number) : m;
		const olds: number[] = [];
		for (let j = low + 1; j < high; j++) if (!used.has(j)) olds.push(j);
		const open: number[] = [];
		for (let i = start; i < end; i++) if (ids[i] === null) open.push(i);
		takeBestPairs(open, olds, {
			// Only old blocks near the same place.
			near: (i) => Math.floor(((i - start) / (end - start)) * olds.length),
			score: (i, j) => dice(wordsOf(after[i]), wordsOf(before[j])),
			used,
			take,
		});
		start = end;
	}
	return ids;
}

type Pair = { score: number; i: number; j: number };
const beats = (a: Pair, b: Pair) => a.score > b.score || (a.score === b.score && a.i < b.i);

/**
 * Takes pairs best first (ties: earlier new block, then earlier old one). The queue holds
 * only each new block's best pair: every candidate pair at once runs a Worker out of memory.
 */
function takeBestPairs(
	open: readonly number[],
	olds: readonly number[],
	by: Readonly<{
		near: (i: number) => number;
		score: (i: number, j: number) => number;
		used: ReadonlySet<number>;
		take: (i: number, j: number) => void;
	}>
) {
	const queue: Pair[] = [];
	const push = (pair: Pair) => {
		let at = queue.push(pair) - 1;
		for (let up = (at - 1) >> 1; at && beats(pair, queue[up]); at = up, up = (at - 1) >> 1)
			queue[at] = queue[up];
		queue[at] = pair;
	};
	const pop = () => {
		const top = queue[0];
		const last = queue.pop() as Pair;
		let at = 0;
		for (let down = 1; down < queue.length; at = down, down = 2 * at + 1) {
			if (down + 1 < queue.length && beats(queue[down + 1], queue[down])) down++;
			if (!beats(queue[down], last)) break;
			queue[at] = queue[down];
		}
		if (queue.length) queue[at] = last;
		return top;
	};
	const pushBest = (i: number) => {
		const near = by.near(i);
		let best: Pair | undefined;
		for (let k = Math.max(0, near - REACH); k <= near + REACH && k < olds.length; k++) {
			if (by.used.has(olds[k])) continue;
			const score = by.score(i, olds[k]);
			if (score >= THRESHOLD && (!best || score > best.score)) best = { score, i, j: olds[k] };
		}
		if (best) push(best);
	};
	for (const i of open) pushBest(i);
	while (queue.length) {
		const { i, j } = pop();
		if (by.used.has(j)) pushBest(i);
		else by.take(i, j);
	}
}

function words(text: string) {
	const counts = new Map<string, number>();
	for (const w of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
		counts.set(w, (counts.get(w) ?? 0) + 1);
	return counts;
}

function dice(a: Map<string, number>, b: Map<string, number>) {
	let both = 0;
	let total = 0;
	for (const [w, c] of a) {
		both += Math.min(c, b.get(w) ?? 0);
		total += c;
	}
	for (const c of b.values()) total += c;
	return total ? (2 * both) / total : 0;
}

/** Positions of a longest strictly rising run of `keys`, skipping the undefined ones. */
function longestRisingRun(keys: readonly (string | undefined)[]): Set<number> {
	const ends: number[] = [];
	const prev: (number | undefined)[] = [];
	keys.forEach((key, i) => {
		if (key === undefined) return;
		let low = 0;
		let high = ends.length;
		while (low < high) {
			const half = (low + high) >> 1;
			if ((keys[ends[half]] as string) < key) low = half + 1;
			else high = half;
		}
		prev[i] = ends[low - 1];
		ends[low] = i;
	});
	const run = new Set<number>();
	for (let i = ends.at(-1); i !== undefined; i = prev[i]) run.add(i);
	return run;
}

/** The rows to insert, update and delete to turn `rows` (in key order) into `blocks`. */
export function planBlockWrites(rows: readonly BlockRow[], blocks: readonly Block[]) {
	// The prefix only ever pairs with the prefix, however much the frontmatter changed.
	const oldPrefix = rows[0]?.type === PREFIX_TYPE ? 1 : 0;
	const newPrefix = blocks[0]?.type === PREFIX_TYPE ? 1 : 0;
	const body = matchBlocks(
		rows.slice(oldPrefix).map((r) => r.markdown),
		blocks.slice(newPrefix).map((b) => b.markdown)
	).map((j) => (j === null ? null : j + oldPrefix));
	const matched = newPrefix ? [oldPrefix ? 0 : null, ...body] : body;
	const from = matched.map((j) => (j === null ? undefined : rows[j]));

	// Matched blocks still in order keep their key, so moving one block writes one row.
	const kept = longestRisingRun(from.map((row) => row?.ord));
	const ords: string[] = [];
	for (let i = 0, low: string | null = null; i < blocks.length; ) {
		if (kept.has(i)) {
			low = (from[i] as BlockRow).ord;
			ords[i++] = low;
			continue;
		}
		let end = i;
		while (end < blocks.length && !kept.has(end)) end++;
		for (const key of plainKeysBetween(low, from[end]?.ord ?? null, end - i)) ords[i++] = key;
	}

	const insert: BlockRow[] = [];
	const update: BlockRow[] = [];
	blocks.forEach((block, i) => {
		const old = from[i];
		const row = { ...block, id: old?.id ?? crypto.randomUUID(), ord: ords[i] };
		if (!old) insert.push(row);
		else if (
			old.ord !== row.ord ||
			old.type !== row.type ||
			old.markdown !== row.markdown ||
			old.gap !== row.gap
		)
			update.push(row);
	});
	const stillUsed = new Set(matched);
	const remove = rows.filter((_, j) => !stillUsed.has(j)).map((r) => r.id);
	return { insert, update, remove };
}
