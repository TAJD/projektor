/** Made-up edits with known answers, used to judge the matcher. */
export interface Truth {
	/** Old blocks this new block may take its id from. */
	from: number[];
	/** Whether a fresh id is also a right answer. */
	fresh: boolean;
	/** Text is byte for byte an old block that survived. */
	same: boolean;
}

export interface Edit {
	after: string[];
	truth: Truth[];
}

type Row = [string, Truth];
type Rng = () => number;

export const seeded = (seed: number): Rng => {
	let s = seed >>> 0;
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 2 ** 32;
	};
};

const pick = (rng: Rng, n: number) => Math.floor(rng() * n);

function reword(text: string, share: number, rng: Rng) {
	const out = text.replace(/\p{L}{2,}/gu, (w) =>
		rng() < share ? `zq${pick(rng, 1e6).toString(36)}` : w
	);
	return out === text ? `${text} zq${pick(rng, 1e6).toString(36)}` : out;
}

const halves = (text: string): [string, string] | null => {
	const cuts = [...text.matchAll(/\n+|(?<=[.!?]) +/g)];
	if (!cuts.length) return null;
	const mid = cuts.reduce((a, b) =>
		Math.abs(a.index - text.length / 2) < Math.abs(b.index - text.length / 2) ? a : b
	);
	const left = text.slice(0, mid.index);
	const right = text.slice(mid.index + mid[0].length);
	return left && right ? [left, right] : null;
};

const fresh = (text: string): Row => [text, { from: [], fresh: true, same: false }];
const changed = (row: Row, text: string): Row => [text, { ...row[1], same: false }];

type Kind = (rows: Row[], rng: Rng, other: () => string) => boolean;

const moveOne: Kind = (rows, rng) => {
	const [row] = rows.splice(pick(rng, rows.length), 1);
	rows.splice(pick(rng, rows.length + 1), 0, row);
	return true;
};

const rewordSome =
	(share: number): Kind =>
	(rows, rng) => {
		const i = pick(rng, rows.length);
		rows[i] = changed(rows[i], reword(rows[i][0], share, rng));
		return true;
	};

export const KINDS: Record<string, Kind> = {
	"reword a few words": rewordSome(0.15),
	"reword most words": rewordSome(0.7),
	"insert a new block": (rows, rng, other) => {
		rows.splice(pick(rng, rows.length + 1), 0, fresh(other()));
		return true;
	},
	"delete a block": (rows, rng) => {
		rows.splice(pick(rng, rows.length), 1);
		return true;
	},
	"replace with unrelated text": (rows, rng, other) => {
		rows[pick(rng, rows.length)] = fresh(other());
		return true;
	},
	"move a block": moveOne,
	"move and reword": (rows, rng) => {
		const i = pick(rng, rows.length);
		const [row] = rows.splice(i, 1);
		rows.splice(pick(rng, rows.length + 1), 0, changed(row, reword(row[0], 0.15, rng)));
		return true;
	},
	"duplicate a block": (rows, rng) => {
		const i = pick(rng, rows.length);
		rows.splice(i + 1 + pick(rng, rows.length - i), 0, fresh(rows[i][0]));
		return true;
	},
	"split a block": (rows, rng) => {
		const i = pick(rng, rows.length);
		const parts = halves(rows[i][0]);
		if (!parts) return false;
		const truth = { from: rows[i][1].from, fresh: true, same: false };
		rows.splice(i, 1, [parts[0], truth], [parts[1], truth]);
		return true;
	},
	"merge two blocks": (rows, rng) => {
		if (rows.length < 2) return false;
		const i = pick(rng, rows.length - 1);
		const from = [...rows[i][1].from, ...rows[i + 1][1].from];
		rows.splice(i, 2, [`${rows[i][0]}\n${rows[i + 1][0]}`, { from, fresh: false, same: false }]);
		return true;
	},
};

/** Several kinds of change at once, as when an agent rewrites a page. */
const rewrite: Kind = (rows, rng, other) => {
	const names = Object.keys(KINDS);
	const count = Math.max(3, Math.round(rows.length / 3));
	for (let i = 0; i < count && rows.length > 2; i++)
		KINDS[names[pick(rng, names.length)]](rows, rng, other);
	return true;
};

export const ALL_KINDS: Record<string, Kind> = { ...KINDS, "mixed rewrite": rewrite };

export function applyEdit(
	before: string[],
	kind: string,
	rng: Rng,
	other: () => string
): Edit | null {
	const rows: Row[] = before.map((text, i) => [text, { from: [i], fresh: false, same: true }]);
	if (!ALL_KINDS[kind](rows, rng, other)) return null;
	return { after: rows.map((r) => r[0]), truth: rows.map((r) => r[1]) };
}

export interface Score {
	blocks: number;
	same: number;
	sameKept: number;
	sameAsTwin: number;
	changed: number;
	changedKept: number;
	lost: number;
	wrong: number;
}

export const emptyScore = (): Score => ({
	blocks: 0,
	same: 0,
	sameKept: 0,
	sameAsTwin: 0,
	changed: 0,
	changedKept: 0,
	lost: 0,
	wrong: 0,
});

export function score(total: Score, before: string[], edit: Edit, ids: (number | null)[]) {
	const taken = new Set(ids);
	edit.truth.forEach((t, i) => {
		const got = ids[i];
		const right = got !== null && t.from.includes(got);
		total.blocks++;
		if (t.same) {
			total.same++;
			if (right) total.sameKept++;
		} else if (t.from.length) {
			total.changed++;
			if (right) total.changedKept++;
		}
		if (got === null) {
			// A split part may be fresh only if the other part kept the old id.
			if (t.from.length && (!t.fresh || !t.from.some((j) => taken.has(j)))) total.lost++;
		} else if (!right) {
			if (t.from.length && before[got] === before[t.from[0]]) total.sameAsTwin++;
			else total.wrong++;
		}
	});
}
