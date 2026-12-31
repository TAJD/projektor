// Rows and time for the proposed block storage, on a local in-memory D1 only.
// Run from apps/api: node scripts/spike-d1-cost.mjs
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as path } from "node:path";
import { unstable_dev } from "wrangler";

const BLOCKS = 5000;
const RUNS = 5;
const MAX_PARAM_BYTES = 1_000_000;

const dir = mkdtempSync(path(tmpdir(), "spike-d1-"));
writeFileSync(
	path(dir, "worker.mjs"),
	`export default { async fetch(req, env) {
		const list = await req.json();
		const t = Date.now();
		const out = await env.DB.batch(list.map(([sql, ...p]) => env.DB.prepare(sql).bind(...p)));
		const ms = Date.now() - t;
		return Response.json({ ms,
			read: out.reduce((n, r) => n + r.meta.rows_read, 0),
			written: out.reduce((n, r) => n + r.meta.rows_written, 0),
			returned: out.reduce((n, r) => n + r.results.length, 0) });
	} }`
);
writeFileSync(
	path(dir, "wrangler.toml"),
	`name = "spike-d1"
main = "worker.mjs"
compatibility_date = "2024-09-23"
[[d1_databases]]
binding = "DB"
database_name = "spike"
database_id = "local-only"
`
);
const worker = await unstable_dev(path(dir, "worker.mjs"), {
	config: path(dir, "wrangler.toml"),
	local: true,
	persist: false,
	logLevel: "error",
	experimental: { disableExperimentalWarning: true },
});

async function batch(statements) {
	for (const [sql, ...params] of statements) {
		if (params.length > 100) throw new Error(`${params.length} parameters`);
		if (Buffer.byteLength(sql) > 100_000) throw new Error("statement too long");
		for (const p of params)
			if (Buffer.byteLength(String(p)) > 2_000_000) throw new Error("value too large");
	}
	const res = await worker.fetch("http://x/", {
		method: "POST",
		body: JSON.stringify(statements),
	});
	if (!res.ok) throw new Error(await res.text());
	return { ...(await res.json()), statements: statements.length };
}

/** Splits rows into JSON strings that each fit in one bound parameter. */
function jsonParams(rows) {
	const out = [];
	let part = [];
	let size = 2;
	for (const row of rows) {
		const bytes = Buffer.byteLength(JSON.stringify(row)) + 1;
		if (size + bytes > MAX_PARAM_BYTES && part.length) {
			out.push(JSON.stringify(part));
			part = [];
			size = 2;
		}
		part.push(row);
		size += bytes;
	}
	if (part.length) out.push(JSON.stringify(part));
	return out;
}

const hash = (s) => createHash("sha256").update(s).digest("hex");
const words = Array.from({ length: 2000 }, (_, i) => `w${i}`);
let n = 0;
const text = () => {
	let s = `${n++}`;
	while (s.length < 92) s += ` ${words[(n * 31 + s.length * 17) % words.length]}`;
	return s.slice(0, 92);
};
const newBlocks = () =>
	Array.from({ length: BLOCKS }, (_, i) => ({
		id: randomUUID(),
		ord: String(i * 1000).padStart(12, "0"),
		src: text(),
		gap: i === BLOCKS - 1 ? "\n" : "\n\n",
	}));
const join = (blocks) => blocks.map((b) => b.src + b.gap).join("");

const schema = [
	"CREATE TABLE pages (id TEXT PRIMARY KEY, content TEXT NOT NULL, version INTEGER NOT NULL)",
	"CREATE TABLE blocks (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, page_id TEXT NOT NULL, ord TEXT NOT NULL, markdown TEXT NOT NULL, gap TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL)",
	"CREATE INDEX blocks_page ON blocks (page_id, ord)",
	"CREATE TABLE block_texts (hash TEXT PRIMARY KEY, markdown TEXT NOT NULL) WITHOUT ROWID",
	"CREATE TABLE revisions (id TEXT PRIMARY KEY, page_id TEXT NOT NULL, content TEXT, blocks TEXT, created_at INTEGER NOT NULL)",
	"CREATE INDEX revisions_page ON revisions (page_id, created_at)",
	"CREATE TABLE revision_blocks (revision_id TEXT NOT NULL, pos INTEGER NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (revision_id, pos)) WITHOUT ROWID",
];

const insertBlocks = (page, blocks) =>
	jsonParams(blocks.map((b) => [b.id, b.ord, b.src, b.gap])).map((json) => [
		"INSERT INTO blocks SELECT value->>0, 'ws', ?2, value->>1, value->>2, value->>3, 'user', 1 FROM json_each(?1)",
		json,
		page,
	]);
const updateBlocks = (blocks) =>
	jsonParams(blocks.map((b) => [b.id, b.src])).map((json) => [
		"UPDATE blocks SET markdown = j.value->>1, updated_at = 2 FROM json_each(?1) AS j WHERE blocks.id = j.value->>0",
		json,
	]);
const insertTexts = (blocks) =>
	jsonParams(blocks.map((b) => [hash(b.src), b.src])).map((json) => [
		"INSERT OR IGNORE INTO block_texts SELECT value->>0, value->>1 FROM json_each(?1)",
		json,
	]);
const setPage = (page, blocks) => [
	"UPDATE pages SET content = ?1, version = version + 1 WHERE id = ?2",
	join(blocks),
	page,
];
const listRevision = (page, blocks) => [
	"INSERT INTO revisions (id, page_id, blocks, created_at) VALUES (?1, ?2, ?3, 1)",
	randomUUID(),
	page,
	JSON.stringify(blocks.map((b) => [b.id, hash(b.src), b.gap])),
];
const loadBlocks = (page) => [
	"SELECT id, ord, markdown, gap FROM blocks WHERE page_id = ?1 ORDER BY ord",
	page,
];

const results = {};
const record = (name, r) => {
	results[name] ??= [];
	results[name].push(r);
};

await batch(schema.map((sql) => [sql]));
for (let run = 0; run < RUNS; run++) {
	const page = `page-${run}`;
	let blocks = newBlocks();
	await batch([["INSERT INTO pages VALUES (?1, ?2, 0)", page, join(blocks)]]);

	record(
		"first save (full-copy revision, insert every block)",
		await batch([
			[
				"INSERT INTO revisions (id, page_id, content, created_at) SELECT ?1, id, content, 0 FROM pages WHERE id = ?2",
				randomUUID(),
				page,
			],
			setPage(page, blocks),
			...insertBlocks(page, blocks),
			...insertTexts(blocks),
		])
	);
	record("load from the page row", await batch([["SELECT content FROM pages WHERE id = ?1", page]]));
	record("load block rows", await batch([loadBlocks(page)]));

	const edited = { ...blocks[BLOCKS / 2], src: text() };
	const before = blocks;
	blocks = blocks.with(BLOCKS / 2, edited);
	record(
		"one-block edit, writes",
		await batch([
			listRevision(page, before),
			setPage(page, blocks),
			...updateBlocks([edited]),
			...insertTexts([edited]),
		])
	);
	record("one-block edit, read all blocks first to match", await batch([loadBlocks(page)]));

	const rewritten = newBlocks();
	record(
		"full rewrite, no ids kept",
		await batch([
			listRevision(page, blocks),
			setPage(page, rewritten),
			["DELETE FROM blocks WHERE page_id = ?1", page],
			...insertBlocks(page, rewritten),
			...insertTexts(rewritten),
		])
	);
	const reworded = rewritten.map((b) => ({ ...b, src: text() }));
	record(
		"full rewrite, every id kept",
		await batch([
			listRevision(page, rewritten),
			setPage(page, reworded),
			...updateBlocks(reworded),
			...insertTexts(reworded),
		])
	);

	// For comparison: what today's one-block edit writes, and a revision stored as rows.
	record(
		"today: one-block edit (full-copy revision, page row)",
		await batch([
			[
				"INSERT INTO revisions (id, page_id, content, created_at) SELECT ?1, id, content, 3 FROM pages WHERE id = ?2",
				randomUUID(),
				page,
			],
			setPage(page, reworded),
		])
	);
	record(
		"rejected shape: revision as one row per block",
		await batch(
			jsonParams(reworded.map((b, i) => [i, hash(b.src)])).map((json) => [
				"INSERT INTO revision_blocks SELECT ?2, value->>0, value->>1 FROM json_each(?1)",
				json,
				randomUUID(),
			])
		)
	);
}

const median = (list) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)];
console.log(`${BLOCKS} blocks, ${join(newBlocks()).length} characters, median of ${RUNS} runs`);
console.table(
	Object.fromEntries(
		Object.entries(results).map(([name, r]) => [
			name,
			{
				statements: r[0].statements,
				read: median(r.map((x) => x.read)),
				written: median(r.map((x) => x.written)),
				returned: r[0].returned,
				ms: median(r.map((x) => x.ms)),
				maxMs: Math.max(...r.map((x) => x.ms)),
			},
		])
	)
);
const sample = newBlocks();
console.log(`page text ${Buffer.byteLength(join(sample))} bytes, one revision's block list ${Buffer.byteLength(listRevision("p", sample)[3])} bytes`);
await worker.stop();
rmSync(dir, { recursive: true, force: true });
