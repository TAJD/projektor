// @vitest-environment jsdom
// Measures the splitter, editor and matcher on wiki pages kept outside the repo.
// SPIKE_CORPUS names a folder holding pages.json, revlists.json and revs.json.
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, describe, test } from "vitest";
import { joinBlocks, splitBlocks } from "./blocks";
import { mountEditor } from "./editor";
import { ALL_KINDS, applyEdit, emptyScore, type Score, score, seeded } from "./edits";
import { dice, matchBlocks } from "./match";

const dir = process.env.SPIKE_CORPUS;
const RUN = 100;
const load = <T>(name: string): T => JSON.parse(readFileSync(`${dir}/${name}.json`, "utf8"));
const save = (name: string, value: unknown) =>
	writeFileSync(`${dir}/${name}.json`, JSON.stringify(value, null, 1));

describe.skipIf(!dir)("wiki corpus", () => {
	const pages = dir
		? load<Record<string, { content: string; revisionId: string | null }>>("pages")
		: {};
	const names = Object.keys(pages);
	const texts = (md: string) => splitBlocks(md).blocks.map((b) => b.src);

	const trip = {
		pages: 0,
		chars: 0,
		blocks: 0,
		crlfPages: 0,
		splitDiffers: [] as string[],
		editorDiffers: [] as string[],
		editorErrors: [] as string[],
		raw: {} as Record<string, number>,
		mostBlocks: 0,
	};

	// A very long page is opened in runs of blocks, so no one test does a whole one.
	const runs = names.flatMap((name) => {
		const { prefix, blocks } = splitBlocks(pages[name].content);
		const out: { name: string; first: boolean; md: string }[] = [];
		for (let i = 0; i === 0 || i < blocks.length; i += RUN) {
			const part = joinBlocks({
				// A run that starts with a divider would otherwise read as frontmatter.
				prefix: i ? "\n" : prefix,
				blocks: blocks.slice(i, i + RUN),
			});
			out.push({ name, first: i === 0, md: part });
		}
		return out;
	});

	test.each(runs)("page run %#", ({ name, first, md }) => {
		if (first) {
			const whole = pages[name].content;
			const doc = splitBlocks(whole);
			trip.pages++;
			trip.chars += whole.length;
			trip.mostBlocks = Math.max(trip.mostBlocks, doc.blocks.length);
			if (whole.includes("\r")) trip.crlfPages++;
			if (joinBlocks(doc) !== whole) trip.splitDiffers.push(name);
		}

		const host = document.body.appendChild(document.createElement("div"));
		try {
			const mounted = mountEditor(host, md, []);
			if (mounted.markdown() !== md) trip.editorDiffers.push(name);
			trip.blocks += mounted.page.report.length;
			for (const r of mounted.page.report)
				trip.raw[r.raw ?? "visual"] = (trip.raw[r.raw ?? "visual"] ?? 0) + 1;
			mounted.editor.destroy();
		} catch (e) {
			trip.editorErrors.push(`${name}: ${String(e).slice(0, 300)}`);
		}
		host.remove();
	});

	test.each([0.3, 0.5, 0.7])("made-up edits, threshold %s", (threshold) => {
		const all = names.map((n) => texts(pages[n].content)).filter((b) => b.length >= 6);
		const pool = all.flat();
		const out: Record<string, Score & { cases: number }> = {};
		for (const kind of Object.keys(ALL_KINDS)) {
			const total = { ...emptyScore(), cases: 0 };
			out[kind] = total;
			all.forEach((before, p) => {
				const rng = seeded(p * 131 + kind.length * 7919);
				const other = () => {
					for (;;) {
						const t = pool[Math.floor(rng() * pool.length)];
						if (!before.includes(t)) return t;
					}
				};
				const edit = applyEdit(before, kind, rng, other);
				if (!edit) return;
				total.cases++;
				score(total, before, edit, matchBlocks(before, edit.after, threshold));
			});
		}
		save(`synthetic-${threshold}`, { pages: all.length, out });
	});

	describe.each([0.3, 0.5, 0.7])("real revisions, threshold %s", (threshold) => {
		type Revisions = Record<string, { id: string }[]>;
		const revlists = dir ? load<Revisions>("revlists") : {};
		const revs = dir ? load<Record<string, { content: string }>>("revs") : {};
		const history = Object.keys(revlists).filter((n) => revlists[n].length && pages[n]);
		const sum = {
			pages: 0,
			pairs: 0,
			newBlocks: 0,
			unchanged: 0,
			unchangedKept: 0,
			similar: 0,
			fresh: 0,
			gone: 0,
			repeatedText: 0,
			identicalVersions: 0,
		};
		const samples: unknown[] = [];

		test.each(history)("history %#", (name) => {
			// Each revision holds the text before an edit, newest listed first, so the
			// fetched ones at the head of the list run unbroken up to the current page.
			const list = revlists[name];
			const gap = list.findIndex((r) => !revs[r.id]);
			const have = gap < 0 ? list : list.slice(0, gap);
			if (!have.length) return;
			sum.pages++;
			const versions = [...have].reverse().map((r) => revs[r.id].content);
			versions.push(pages[name].content);
			for (let v = 1; v < versions.length; v++) {
				const before = texts(versions[v - 1]);
				const after = texts(versions[v]);
				const ids = matchBlocks(before, after, threshold);
				sum.pairs++;
				if (versions[v - 1] === versions[v]) sum.identicalVersions++;
				sum.newBlocks += after.length;
				const count = new Map<string, number>();
				for (const t of before) count.set(t, (count.get(t) ?? 0) + 1);
				sum.repeatedText += before.filter((t) => (count.get(t) ?? 0) > 1).length;
				for (const t of after) {
					const left = count.get(t) ?? 0;
					if (left > 0) {
						sum.unchanged++;
						count.set(t, left - 1);
					}
				}
				const used = new Set(ids);
				const olds = before.map(counts);
				sum.gone += before.filter((_, j) => !used.has(j)).length;
				after.forEach((text, i) => {
					const j = ids[i];
					if (j !== null && before[j] === text) sum.unchangedKept++;
					else if (j !== null) {
						sum.similar++;
						samples.push({ kind: "similar", name, v, old: before[j], new: text });
					} else {
						sum.fresh++;
						const mine = counts(text);
						let best = "";
						let top = 0;
						olds.forEach((theirs, k) => {
							const s = used.has(k) ? 0 : dice(mine, theirs);
							if (s > top) [top, best] = [s, before[k]];
						});
						samples.push({ kind: "fresh", name, v, old: best, new: text, score: top });
					}
				});
			}
		});

		afterAll(() => {
			save(`real-${threshold}`, sum);
			save(`samples-${threshold}`, samples);
		});
	});

	afterAll(() => save("trip", trip));
});

function counts(text: string) {
	const out = new Map<string, number>();
	for (const w of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
		out.set(w, (out.get(w) ?? 0) + 1);
	return out;
}
