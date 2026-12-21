import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { compareRanks, parseRank, rankBetween, ranksBetween } from "@projektor/types";
import { describe, expect, it } from "vitest";

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../migrations");
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function statements(file: string): string[] {
	return readFileSync(join(MIGRATIONS_DIR, file), "utf8")
		.replace(/--[^\n]*/g, "")
		.split(";")
		.map((s) => s.trim())
		.filter((s) => s.length > 0 && !/\bfts5\b|\b(issues|wiki)_fts\b/i.test(s));
}

function dbBefore0090(): DatabaseSync {
	const db = new DatabaseSync(":memory:");
	const files = readdirSync(MIGRATIONS_DIR)
		.filter((f) => f.endsWith(".sql") && f < "0090")
		.sort();
	for (const f of files) for (const s of statements(f)) db.exec(s);
	return db;
}

function base62(v: number, width: number): string {
	let out = "";
	for (let i = 0; i < width; i++, v = Math.floor(v / 62)) out = BASE62[v % 62] + out;
	return out;
}

describe("0090 rank backfill", () => {
	const db = dbBefore0090();
	db.exec("INSERT INTO users (id, email, name, created_at) VALUES ('u1', 'a@example.com', 'A', 0)");
	for (const ws of ["w1", "w2"]) {
		db.exec(
			`INSERT INTO workspaces (id, name, slug, created_at) VALUES ('${ws}', '${ws}', '${ws}', 0)`
		);
		db.exec(
			`INSERT INTO projects (id, workspace_id, name, key, created_at, updated_at)
			 VALUES ('p-${ws}', '${ws}', 'P', 'P', 0, 0)`
		);
	}
	// 300 issues (16 * 300 > 62^2, so the third digit carries) with repeated created_at values,
	// so the id tie-break matters; w2 is interleaved to prove each workspace starts at 1.
	const insert = db.prepare(
		`INSERT INTO issues (id, workspace_id, project_id, number, title, created_by_id, created_at, updated_at)
		 VALUES (?, ?, ?, ?, 't', 'u1', ?, 0)`
	);
	for (let n = 1; n <= 300; n++) {
		insert.run(crypto.randomUUID(), "w1", "p-w1", n, 1_800_000_000 + (n % 37));
		if (n <= 5) insert.run(crypto.randomUUID(), "w2", "p-w2", n, 1_800_000_000 + n);
	}
	for (const s of statements("0090_issue_rank.sql")) db.exec(s);

	const rows = (ws: string) =>
		db
			.prepare(
				"SELECT id, rank FROM issues WHERE workspace_id = ? ORDER BY created_at DESC, id DESC"
			)
			.all(ws) as Array<{ id: string; rank: string }>;

	it("orders each workspace newest first, exactly as created_at DESC, id DESC", () => {
		for (const ws of ["w1", "w2"]) {
			const byCreated = rows(ws).map((r) => r.id);
			const byRank = (
				db.prepare("SELECT id FROM issues WHERE workspace_id = ? ORDER BY rank").all(ws) as Array<{
					id: string;
				}>
			).map((r) => r.id);
			expect(byRank).toEqual(byCreated);
		}
	});

	it("writes bucket-0 fractional-indexing integer keys 'e' + 5 base62 digits, 16 apart", () => {
		for (const ws of ["w1", "w2"]) {
			rows(ws).forEach((r, i) => {
				expect(r.rank).toBe(`0|e${base62(16 * (i + 1), 5)}`);
			});
		}
	});

	it("gives keys the fractional-indexing library accepts, in its order", () => {
		const ranks = rows("w1").map((r) => r.rank);
		for (let i = 0; i < ranks.length; i++) {
			expect(parseRank(ranks[i]).bucket).toBe(0);
			// generateKeyBetween validates both bounds and throws on a malformed key.
			const before = rankBetween(i === 0 ? null : ranks[i - 1], ranks[i]);
			const after = rankBetween(ranks[i], i === ranks.length - 1 ? null : ranks[i + 1]);
			expect(compareRanks(before, ranks[i])).toBe(-1);
			expect(compareRanks(ranks[i], after)).toBe(-1);
		}
		expect(ranksBetween(null, ranks[0], 3).every((r) => compareRanks(r, ranks[0]) < 0)).toBe(true);
	});

	it("makes rank unique per workspace", () => {
		const [first] = rows("w1");
		expect(() =>
			db.exec(
				`UPDATE issues SET rank = '${first.rank}' WHERE workspace_id = 'w1' AND id <> '${first.id}'`
			)
		).toThrow(/UNIQUE constraint failed: issues\.workspace_id, issues\.rank/);
		const [otherWs] = rows("w2");
		expect(() =>
			db.exec(`UPDATE issues SET rank = '${first.rank}' WHERE id = '${otherWs.id}'`)
		).not.toThrow();
	});
});
