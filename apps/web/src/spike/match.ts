const REACH = 50;

/** Which old block each new block takes its id from, or null for a new id. */
export function matchBlocks(before: string[], after: string[], threshold = 0.5) {
	const ids: (number | null)[] = after.map(() => null);
	const used = new Set<number>();
	const take = (a: number, b: number) => {
		ids[a] = b;
		used.add(b);
	};

	// Exact text in the same order (longest common subsequence), found as the longest
	// rising chain of equal pairs: a table of every pair needs 100 MB at 5,000 blocks.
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
	after.forEach((text, i) => {
		const list = at.get(text) ?? [];
		for (let k = list.length - 1; k >= 0; k--) {
			const j = list[k];
			let low = 0;
			let high = ends.length;
			while (low < high) {
				const mid = (low + high) >> 1;
				if (ends[mid].j < j) low = mid + 1;
				else high = mid;
			}
			if (ends[low]?.j !== j) ends[low] = { i, j, prev: ends[low - 1] };
		}
	});
	for (let link = ends.at(-1); link; link = link.prev) take(link.i, link.j);
	const anchors = ids.slice();

	// Exact text anywhere.
	const spare = new Map<string, number[]>();
	before.forEach((text, j) => {
		if (used.has(j)) return;
		const list = spare.get(text);
		if (list) list.push(j);
		else spare.set(text, [j]);
	});
	after.forEach((text, i) => {
		if (ids[i] !== null) return;
		const j = spare.get(text)?.shift();
		if (j !== undefined) take(i, j);
	});

	// Similar text between the same two anchors, best pairs first.
	for (let start = 0, low = -1; start < n; ) {
		if (anchors[start] !== null) {
			low = anchors[start] as number;
			start++;
			continue;
		}
		let end = start;
		while (end < n && anchors[end] === null) end++;
		const high = end < n ? (anchors[end] as number) : m;
		const pairs: [number, number, number][] = [];
		const olds: [number, Map<string, number>][] = [];
		for (let j = low + 1; j < high; j++) if (!used.has(j)) olds.push([j, words(before[j])]);
		for (let i = start; i < end; i++) {
			if (ids[i] !== null) continue;
			const mine = words(after[i]);
			// Only old blocks near the same place, so a full rewrite isn't every pair.
			const near = Math.floor(((i - start) / (end - start)) * olds.length);
			for (const [j, theirs] of olds.slice(Math.max(0, near - REACH), near + REACH + 1)) {
				const score = dice(mine, theirs);
				if (score >= threshold) pairs.push([score, i, j]);
			}
		}
		pairs.sort((x, y) => y[0] - x[0] || x[1] - y[1] || x[2] - y[2]);
		for (const [, i, j] of pairs) if (ids[i] === null && !used.has(j)) take(i, j);
		start = end;
	}
	return ids;
}

function words(text: string) {
	const counts = new Map<string, number>();
	for (const w of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
		counts.set(w, (counts.get(w) ?? 0) + 1);
	return counts;
}

export function dice(a: Map<string, number>, b: Map<string, number>) {
	let both = 0;
	let total = 0;
	for (const [w, c] of a) {
		both += Math.min(c, b.get(w) ?? 0);
		total += c;
	}
	for (const c of b.values()) total += c;
	return total ? (2 * both) / total : 0;
}
