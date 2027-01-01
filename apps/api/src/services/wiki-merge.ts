// Merges two edits of the same wiki page, block by block.

import { type Block, matchBlocks, PREFIX_TYPE, splitBlocks } from "./wiki-blocks";

/** A block both edits changed. `text` is how it starts now, or started before it was deleted. */
export type Clash = { type: string; text: string };
export type Merge = { content: string } | { clashes: Clash[] };

const CLASH_TEXT = 200;

/** A block of the merged page: one from the base (`from`), or one that an edit added. */
type Node = { from: number | null; block: Block; addedBy?: Side };
type Side = {
	blocks: Block[];
	/** Which base block each of `blocks` is. */
	from: (number | null)[];
	/** Where each base block is in `blocks`. */
	at: Map<number, number>;
};

/**
 * `mine` and `theirs`, both edited from `base`, as one page. Null if a page can't be split
 * into blocks, or the merged text wouldn't read as the blocks that went into it.
 */
export function mergeBlocks(base: string, mine: string, theirs: string): Merge | null {
	try {
		return merge(base, mine, theirs);
	} catch {
		// Deeply nested Markdown overflows the parser's stack.
		return null;
	}
}

function merge(baseText: string, mineText: string, theirsText: string): Merge | null {
	const base = splitBlocks(baseText);
	const mineBlocks = splitBlocks(mineText);
	const theirsBlocks = splitBlocks(theirsText);
	if (!base || !mineBlocks || !theirsBlocks) return null;
	const mine = compare(base, mineBlocks);
	const theirs = compare(base, theirsBlocks);

	const clashes = findClashes(base, mine, theirs);
	if (clashes.length) return { clashes };

	const nodes = order(base, mine, theirs)
		.filter((n) => n.from === null || (mine.at.has(n.from) && theirs.at.has(n.from)))
		.map((n) => (n.from === null ? n : { ...n, block: changed(base, mine, theirs, n.from) }));
	const content = nodes
		.map((n, i) => n.block.markdown + gapAfter(base, mine, theirs, n, nodes[i + 1]))
		.join("");

	// A list next to a list, or an unclosed code fence, would run into its new neighbour.
	const check = splitBlocks(content);
	const same =
		check?.length === nodes.length &&
		check.every((b, i) => b.markdown === nodes[i].block.markdown && b.type === nodes[i].block.type);
	return same ? { content } : null;
}

function compare(base: readonly Block[], blocks: Block[]): Side {
	const oldPrefix = base[0]?.type === PREFIX_TYPE ? 1 : 0;
	const newPrefix = blocks[0]?.type === PREFIX_TYPE ? 1 : 0;
	const from = matchBlocks(
		base.slice(oldPrefix).map((b) => b.markdown),
		blocks.slice(newPrefix).map((b) => b.markdown)
	).map((j) => (j === null ? null : j + oldPrefix));
	if (newPrefix) from.unshift(oldPrefix ? 0 : null);
	const at = new Map<number, number>();
	from.forEach((j, i) => {
		if (j !== null) at.set(j, i);
	});
	return { blocks, from, at };
}

const textOf = (side: Side, j: number) => {
	const i = side.at.get(j);
	return i === undefined ? undefined : side.blocks[i].markdown;
};

/** The base block as whichever edit changed it left it. */
function changed(base: readonly Block[], mine: Side, theirs: Side, j: number): Block {
	const side = textOf(mine, j) === base[j].markdown ? theirs : mine;
	return side.blocks[side.at.get(j) as number];
}

function findClashes(base: readonly Block[], mine: Side, theirs: Side): Clash[] {
	const clashing = base.flatMap((block, j) => {
		const a = textOf(mine, j);
		const b = textOf(theirs, j);
		if (a === block.markdown || b === block.markdown) return [];
		// A block rewritten from scratch looks like one deleted and another added, and a block
		// split in two like one shortened and another added.
		const agreed = a === b && addedNear(mine, j) === addedNear(theirs, j);
		return agreed ? [] : [{ type: block.type, text: (b ?? block.markdown).slice(0, CLASH_TEXT) }];
	});
	if (clashing.length) return clashing;
	const moved = movedBlock(mine);
	if (moved === null || movedBlock(theirs) === null) return [];
	const orderOf = (side: Side, other: Side) =>
		side.from.filter((j) => j !== null && other.at.has(j)).join();
	if (orderOf(mine, theirs) === orderOf(theirs, mine)) return [];
	return [{ type: base[moved].type, text: base[moved].markdown.slice(0, CLASH_TEXT) }];
}

/** The text an edit added right after base block `j`, or in its place. */
function addedNear(side: Side, j: number): string {
	let before = j;
	while (before >= 0 && !side.at.has(before)) before--;
	const added: string[] = [];
	for (let i = (side.at.get(before) ?? -1) + 1; i < side.from.length; i++) {
		if (side.from[i] !== null) break;
		added.push(side.blocks[i].markdown);
	}
	return added.join("\n\n");
}

/** The first base block that an edit put before an earlier one, if it reordered any. */
function movedBlock(side: Side): number | null {
	let last = -1;
	for (const j of side.from) {
		if (j === null) continue;
		if (j < last) return j;
		last = j;
	}
	return null;
}

/** Every block of both edits in order, still including the ones either deleted. */
function order(base: readonly Block[], mine: Side, theirs: Side): Node[] {
	// An edit that moved blocks sets the order; the other's new blocks are fitted into it.
	const [first, second] = movedBlock(mine) === null ? [theirs, mine] : [mine, theirs];
	const nodes: Node[] = first.blocks.map((block, i) => ({
		from: first.from[i],
		block,
		addedBy: first.from[i] === null ? first : undefined,
	}));
	const indexOf = (j: number) => nodes.findIndex((n) => n.from === j);
	base.forEach((block, j) => {
		if (!first.at.has(j)) nodes.splice(j ? indexOf(j - 1) + 1 : 0, 0, { from: j, block });
	});

	let at = -1;
	second.blocks.forEach((block, i) => {
		const j = second.from[i];
		if (j !== null) {
			at = indexOf(j);
			return;
		}
		// At the same place, what is already published comes first. Text both added, such as
		// by a save sent twice, is added once.
		let next = at + 1;
		while (nodes[next]?.addedBy === first && nodes[next].block.markdown !== block.markdown) next++;
		if (nodes[next]?.addedBy === first) {
			at = next;
			return;
		}
		at = first === theirs ? next : at + 1;
		nodes.splice(at, 0, { from: null, block, addedBy: second });
	});
	return nodes;
}

/** The blank space between two blocks: as an edit that has them together left it. */
function gapAfter(
	base: readonly Block[],
	mine: Side,
	theirs: Side,
	node: Node,
	next: Node | undefined
): string {
	const placeIn = (side: Side, n: Node) =>
		n.from === null ? side.blocks.indexOf(n.block) : (side.at.get(n.from) ?? -1);
	const gapIn = (side: Side) => side.blocks[placeIn(side, node)]?.gap;
	const together = (side: Side) => {
		const i = placeIn(side, node);
		return i >= 0 && (next ? placeIn(side, next) === i + 1 : i === side.blocks.length - 1);
	};
	const inMine = together(mine);
	const inTheirs = together(theirs);
	if (inMine && !inTheirs) return gapIn(mine) as string;
	if (inTheirs && !inMine) return gapIn(theirs) as string;
	if (!inMine) return next ? "\n\n" : (theirs.blocks.at(-1)?.gap ?? "");
	const a = gapIn(mine) as string;
	return node.from !== null && a !== base[node.from].gap ? a : (gapIn(theirs) as string);
}
