import { env, SELF } from "cloudflare:test";
import { compareRanks, parseRank, type Role, ranksBetween } from "@projektor/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../services/errors";
import { createIssue, createIssues } from "../services/issue-create";
import { rankIssue } from "../services/issue-rank";
import { listIssues } from "../services/issues";
import { RANK_WRITE_ATTEMPTS } from "../services/rank-rebalance";
import type { ServiceCtx } from "../services/types";
import {
	authHeaders,
	seedGroupGrant,
	seedIssue,
	seedIssues,
	seedMember,
	seedProject,
	seedProjectFixture,
	seedToken,
	seedUser,
	toolError,
} from "./helpers";
import { beforeNextRankWrite, insertWithoutRank } from "./rank-helpers";

type Fixture = Awaited<ReturnType<typeof seedProjectFixture>>;

function ctxFor(f: Fixture, role: Role = "owner", userId = f.userId): ServiceCtx {
	return { db: env.DB, kv: env.KV, r2: env.R2, workspaceId: f.workspaceId, userId, role };
}

async function rankOf(id: string): Promise<string> {
	const row = await env.DB.prepare("SELECT rank FROM issues WHERE id = ?")
		.bind(id)
		.first<{ rank: string }>();
	return row!.rank;
}

async function setRank(id: string, rank: string) {
	await env.DB.prepare("UPDATE issues SET rank = ? WHERE id = ?").bind(rank, id).run();
}

async function workspaceRanks(workspaceId: string): Promise<Map<string, string>> {
	const { results } = await env.DB.prepare("SELECT id, rank FROM issues WHERE workspace_id = ?")
		.bind(workspaceId)
		.all<{ id: string; rank: string }>();
	return new Map(results.map((r) => [r.id, r.rank]));
}

async function rankedIds(ctx: ServiceCtx, extra: Record<string, unknown> = {}): Promise<string[]> {
	const page = await listIssues(ctx, { orderBy: "rank", limit: 100, ...extra });
	return page.items.map((i) => i.id as string);
}

/** Seeds one issue per rank and returns their ids in the order given. */
async function seedRanked(f: Fixture, ranks: string[]): Promise<string[]> {
	const createdAt = Math.floor(Date.now() / 1000);
	const ids = await seedIssues(
		f.workspaceId,
		f.projectId,
		f.userId,
		ranks.map((_, n) => ({ title: `r${n}`, createdAt }))
	);
	const set = env.DB.prepare("UPDATE issues SET rank = ? WHERE id = ?");
	await env.DB.batch([
		// Clear first so an explicit rank never collides with a seeded one.
		...ids.map((id) => set.bind(`2|${id.replace(/-/g, "")}`, id)),
		...ids.map((id, n) => set.bind(ranks[n], id)),
	]);
	return ids;
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
	const err = await p.then(
		() => null,
		(e: unknown) => e
	);
	expect(err, "expected the call to be rejected").not.toBeNull();
	return err;
}

function between(lo: string | null, rank: string, hi: string | null) {
	if (lo !== null) expect(compareRanks(lo, rank)).toBe(-1);
	if (hi !== null) expect(compareRanks(rank, hi)).toBe(-1);
}

describe("issue ranking", () => {
	let f: Fixture;
	let ctx: ServiceCtx;

	beforeEach(async () => {
		f = await seedProjectFixture();
		ctx = ctxFor(f);
	});

	it("puts a newly created issue at the top of the rank order, in the top's bucket", async () => {
		const [high, low] = await seedRanked(f, ["1|a0", "1|a1"]);
		const created = await createIssue(ctx, { projectId: f.projectId, title: "new" });
		expect(await rankedIds(ctx)).toEqual([created.id, high, low]);
		expect(await rankOf(created.id)).toBe("1|Zz");
		expect(created.rank).toBe("1|Zz");
	});

	it("gives the first issue of an empty workspace the first key of bucket 0", async () => {
		const created = (await createIssue(ctx, { projectId: f.projectId, title: "first" })) as {
			id: string;
		};
		expect(await rankOf(created.id)).toBe("0|a0");
	});

	it("bulk-creates N keys above the top from one read, the last item highest", async () => {
		const [top] = await seedRanked(f, ["0|a0"]);
		const { results } = (await createIssues(ctx, {
			projectId: f.projectId,
			items: [{ title: "one" }, { title: "two" }, { title: "three" }],
		})) as { results: Array<{ id: string; rank: string }> };
		const [one, two, three] = results.map((r) => r.id);
		expect(await rankedIds(ctx)).toEqual([three, two, one, top]);
		for (const r of results) expect(r.rank).toBe(await rankOf(r.id));
	});

	it("leaves the default list order newest first", async () => {
		const t = 1_800_000_000;
		const older = await seedIssue(f.workspaceId, f.projectId, f.userId, { createdAt: t });
		const newer = await seedIssue(f.workspaceId, f.projectId, f.userId, { createdAt: t + 1 });
		await setRank(older.id, "0|A00000000000000000000000001");
		const page = await listIssues(ctx, { limit: 100 });
		expect(page.items.map((i) => i.id)).toEqual([newer.id, older.id]);
	});

	it("places a moved issue between its new neighbours, writing only that row", async () => {
		const [a, b, c] = await seedRanked(f, ["0|a0", "0|a2", "0|a4"]);
		const before = await workspaceRanks(f.workspaceId);

		const up = await rankIssue(ctx, c, { beforeId: b });
		expect(up).toEqual({ id: c, rank: "0|a1" });
		expect(await rankedIds(ctx)).toEqual([a, c, b]);
		const after = await workspaceRanks(f.workspaceId);
		for (const [id, rank] of before) if (id !== c) expect(after.get(id)).toBe(rank);

		const down = await rankIssue(ctx, a, { afterId: b });
		expect(down).toEqual({ id: a, rank: "0|a3" });
		expect(await rankedIds(ctx)).toEqual([c, b, a]);
	});

	it("bisects an adjacent gap with a longer key", async () => {
		const [a, b, c] = await seedRanked(f, ["0|a0", "0|a1", "0|a5"]);
		const { rank } = await rankIssue(ctx, c, { afterId: a });
		between("0|a0", rank, "0|a1");
		expect(await rankedIds(ctx)).toEqual([a, c, b]);
	});

	it("moves to the very top or bottom past the end", async () => {
		const [a, b, c] = await seedRanked(f, ["0|a0", "0|a1", "0|a2"]);
		expect((await rankIssue(ctx, c, { beforeId: a })).rank).toBe("0|Zz");
		expect((await rankIssue(ctx, a, { afterId: b })).rank).toBe("0|a2");
		expect(await rankedIds(ctx)).toEqual([c, b, a]);
	});

	it("accepts refs for the issue and its neighbour", async () => {
		const first = await seedIssue(f.workspaceId, f.projectId, f.userId);
		const second = await seedIssue(f.workspaceId, f.projectId, f.userId);
		expect(await rankedIds(ctx)).toEqual([second.id, first.id]);
		await rankIssue(ctx, `PROJ-${first.number}`, { beforeId: `PROJ-${second.number}` });
		expect(await rankedIds(ctx)).toEqual([first.id, second.id]);
	});

	it("places a key on the old bucket's side when the neighbours straddle a rebalance", async () => {
		// Mid 0→1: the tail is already in bucket 1.
		const [a, b, c, d] = await seedRanked(f, ["0|a0", "0|a1", "1|a0", "1|a1"]);
		const { rank } = await rankIssue(ctx, d, { afterId: b });
		expect(parseRank(rank).bucket).toBe(0);
		expect(await rankedIds(ctx)).toEqual([a, b, d, c]);

		// Mid 2→0: the head is already in bucket 0 and the old bucket is 2.
		const g = await seedProjectFixture();
		const gctx = ctxFor(g);
		const [p, q, r, s] = await seedRanked(g, ["0|a0", "0|a1", "2|a0", "2|a1"]);
		const moved = await rankIssue(gctx, s, { afterId: q });
		expect(parseRank(moved.rank).bucket).toBe(2);
		expect(await rankedIds(gctx)).toEqual([p, q, s, r]);
	});

	describe("concurrency", () => {
		// More writers than attempts: if only one could win each round, some would give up.
		const RACERS = RANK_WRITE_ATTEMPTS + 3;

		it("lands two moves into the same gap, both inside it with distinct keys", async () => {
			const [a, b, x, y] = await seedRanked(f, ["0|a0", "0|a1", "0|a5", "0|a6"]);
			const [mx, my] = await Promise.all([
				rankIssue(ctx, x, { afterId: a }),
				rankIssue(ctx, y, { afterId: a }),
			]);
			expect(mx.rank).not.toBe(my.rank);
			const order = await rankedIds(ctx);
			expect(order[0]).toBe(a);
			expect(new Set(order.slice(1, 3))).toEqual(new Set([x, y]));
			expect(order[3]).toBe(b);
		});

		it("lands a move in a gap another issue entered between its read and its write", async () => {
			const [a, b, c, d] = await seedRanked(f, ["0|a0", "0|a1", "0|a5", "0|a6"]);
			// d lands in the gap under a different key than the move picked ("0|a0V"). Both
			// neighbours still hold their keys, so the move needs no retry: both land inside the
			// gap, and their relative order is not guaranteed.
			const race = beforeNextRankWrite(() => setRank(d, "0|a0G"));
			try {
				await rankIssue(ctx, c, { afterId: a });
			} finally {
				vi.restoreAllMocks();
			}
			expect(race.writes()).toBe(1);
			expect(await rankedIds(ctx)).toEqual([a, d, c, b]);
		});

		it("retries with a fresh key when another writer took the same one", async () => {
			const [a, b, c, d] = await seedRanked(f, ["0|a0", "0|a1", "0|a5", "0|a6"]);
			const race = beforeNextRankWrite(() => setRank(d, "0|a0V"));
			try {
				const { rank } = await rankIssue(ctx, c, { afterId: a });
				expect(rank).not.toBe("0|a0V");
			} finally {
				vi.restoreAllMocks();
			}
			expect(race.writes()).toBe(2);
			const order = await rankedIds(ctx);
			expect(order[0]).toBe(a);
			expect(new Set(order.slice(1, 3))).toEqual(new Set([c, d]));
			expect(order[3]).toBe(b);
		});

		it("rejects a move whose neighbour's key changed (a rebalance) between read and write", async () => {
			const [a, b, c] = await seedRanked(f, ["0|a0", "0|a1", "0|a5"]);
			const race = beforeNextRankWrite(() => setRank(b, "1|a0"));
			try {
				await rankIssue(ctx, c, { beforeId: b });
			} finally {
				vi.restoreAllMocks();
			}
			expect(race.writes()).toBe(2);
			// Re-placed against b's new key: on the old bucket's side of the 0|1 boundary.
			between("0|a0", await rankOf(c), "1|a0");
			expect(parseRank(await rankOf(c)).bucket).toBe(0);
			expect(await rankedIds(ctx)).toEqual([a, c, b]);
		});

		it("gives up with a 409 when every attempt loses the race", async () => {
			const [a, b] = await seedRanked(f, ["0|a0", "0|a1"]);
			const origPrepare = env.DB.prepare.bind(env.DB);
			vi.spyOn(env.DB, "prepare").mockImplementation((q: string) =>
				origPrepare(q.startsWith("UPDATE issues SET rank") ? `${q} AND 0` : q)
			);
			try {
				expect(await rejection(rankIssue(ctx, b, { beforeId: a }))).toBeInstanceOf(ConflictError);
			} finally {
				vi.restoreAllMocks();
			}
			expect(await rankedIds(ctx)).toEqual([a, b]);
		});

		it("keeps two concurrent creates at the top, with distinct keys", async () => {
			const [top] = await seedRanked(f, ["0|a0"]);
			const created = (await Promise.all([
				createIssue(ctx, { projectId: f.projectId, title: "x" }),
				createIssue(ctx, { projectId: f.projectId, title: "y" }),
			])) as Array<{ id: string }>;
			const order = await rankedIds(ctx);
			expect(new Set(order.slice(0, 2))).toEqual(new Set(created.map((c) => c.id)));
			expect(order[2]).toBe(top);
		});

		it("lands more concurrent creates than there are attempts, all at the top", async () => {
			const [top] = await seedRanked(f, ["0|a0"]);
			const created = await Promise.all(
				Array.from({ length: RACERS }, (_, n) =>
					createIssue(ctx, { projectId: f.projectId, title: `c${n}` })
				)
			);
			const order = await rankedIds(ctx);
			expect(new Set(order.slice(0, RACERS))).toEqual(new Set(created.map((c) => c.id)));
			expect(order[RACERS]).toBe(top);
			expect(new Set(created.map((c) => c.rank)).size).toBe(RACERS);
		});

		it("lands more concurrent moves into one gap than there are attempts", async () => {
			const movers = ranksBetween("0|a1", null, RACERS);
			const [a, b, ...moved] = await seedRanked(f, ["0|a0", "0|a1", ...movers]);
			await Promise.all(moved.map((id) => rankIssue(ctx, id, { afterId: a })));
			const order = await rankedIds(ctx);
			expect(order[0]).toBe(a);
			expect(new Set(order.slice(1, RACERS + 1))).toEqual(new Set(moved));
			expect(order[RACERS + 1]).toBe(b);
		});

		it("retries a create whose top moved to another bucket (a 2→0 wrap) before its batch", async () => {
			const [top] = await seedRanked(f, ["2|a0"]);
			const origBatch = env.DB.batch.bind(env.DB);
			let raced = false;
			vi.spyOn(env.DB, "batch").mockImplementation(async (stmts: D1PreparedStatement[]) => {
				if (!raced) {
					raced = true;
					await setRank(top, "0|a0");
				}
				return origBatch(stmts);
			});
			try {
				const created = await createIssue(ctx, { projectId: f.projectId, title: "n" });
				expect(await rankedIds(ctx)).toEqual([created.id, top]);
				expect(parseRank(await rankOf(created.id)).bucket).toBe(0);
			} finally {
				vi.restoreAllMocks();
			}
			const { results } = await env.DB.prepare(
				"SELECT COUNT(*) AS n FROM issues_fts WHERE workspace_id = ?"
			)
				.bind(f.workspaceId)
				.all<{ n: number }>();
			// Only the created issue has a search row (seedIssue writes none): the lost attempt
			// wrote nothing.
			expect(results[0].n).toBe(1);
		});
	});

	it("pages through the rank order with the rank as the cursor", async () => {
		const ids = await seedRanked(f, [
			"0|Zz",
			"0|a0",
			"0|a0V",
			"0|a1",
			"1|a0",
			"1|a0G",
			"1|b00",
			"1|b01",
		]);
		const expected = await rankedIds(ctx);
		expect(expected).toEqual(ids);

		const seen: string[] = [];
		let cursor: string | null = null;
		let pages = 0;
		do {
			const page = await listIssues(ctx, {
				orderBy: "rank",
				limit: 3,
				...(cursor ? { cursor } : {}),
			});
			seen.push(...page.items.map((i) => i.id as string));
			cursor = page.nextCursor;
			pages++;
		} while (cursor && pages < 10);

		expect(seen).toEqual(expected);
		expect(pages).toBe(3);
	});

	for (const [where, move] of [
		["to the top", (ids: string[]) => ({ beforeId: ids[0] })],
		["to the bottom", (ids: string[]) => ({ afterId: ids[5] })],
	] as const) {
		it(`continues after the cursor's own key when its row was moved ${where} between pages`, async () => {
			const ids = await seedRanked(f, ["0|a0", "0|a1", "0|a2", "0|a3", "0|a4", "0|a5"]);
			const page1 = await listIssues(ctx, { orderBy: "rank", limit: 3 });
			expect(page1.items.map((i) => i.id)).toEqual(ids.slice(0, 3));
			await rankIssue(ctx, ids[2], move(ids));
			const page2 = await listIssues(ctx, {
				orderBy: "rank",
				limit: 3,
				cursor: page1.nextCursor as string,
			});
			expect(page2.items.map((i) => i.id)).toEqual(ids.slice(3));
		});
	}

	it("rejects a cursor that belongs to the other order", async () => {
		const err = await rejection(listIssues(ctx, { orderBy: "rank", cursor: "1800000000" }));
		expect(err).toBeInstanceOf(ValidationError);
		const back = await rejection(listIssues(ctx, { cursor: "0|a0" }));
		expect(back).toBeInstanceOf(ValidationError);
	});

	it("rejects beforeId with afterId, neither, and a move relative to itself", async () => {
		const [a, b] = await seedRanked(f, ["0|a0", "0|a1"]);
		for (const input of [{ beforeId: b, afterId: b }, {}, { beforeId: a }]) {
			expect(await rejection(rankIssue(ctx, a, input))).toBeInstanceOf(ValidationError);
		}
	});

	it("needs write access to the moved issue's project", async () => {
		const [a, b] = await seedRanked(f, ["0|a0", "0|a1"]);
		const viewer = await seedUser(`v-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(f.workspaceId, viewer.id, "member");
		await seedGroupGrant(f.workspaceId, viewer.id, f.projectId, "viewer");
		const outsider = await seedUser(`o-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(f.workspaceId, outsider.id, "member");

		const asViewer = rankIssue(ctxFor(f, "member", viewer.id), b, { beforeId: a });
		expect(await rejection(asViewer)).toBeInstanceOf(ForbiddenError);
		const asOutsider = rankIssue(ctxFor(f, "member", outsider.id), b, { beforeId: a });
		expect(await rejection(asOutsider)).toBeInstanceOf(NotFoundError);
		expect(await rankedIds(ctx)).toEqual([a, b]);
	});

	it("keeps each workspace's order separate, with the same keys allowed in both", async () => {
		const other = await seedProjectFixture();
		const otherCtx = ctxFor(other);
		const [a, b] = await seedRanked(f, ["0|a0", "0|a1"]);
		const [x, y] = await seedRanked(other, ["0|a0", "0|a1"]);

		expect(await rejection(rankIssue(otherCtx, x, { beforeId: a }))).toBeInstanceOf(NotFoundError);
		expect(await rejection(rankIssue(otherCtx, a, { beforeId: x }))).toBeInstanceOf(NotFoundError);

		await rankIssue(otherCtx, y, { beforeId: x });
		expect(await rankedIds(otherCtx)).toEqual([y, x]);
		expect(await rankedIds(ctx)).toEqual([a, b]);

		const created = (await createIssue(otherCtx, { projectId: other.projectId, title: "n" })) as {
			id: string;
		};
		expect(compareRanks(await rankOf(created.id), await rankOf(y))).toBe(-1);
		expect(await rankOf(a)).toBe("0|a0");
	});

	it("orders a sprint slice by the workspace rank", async () => {
		const sprintId = crypto.randomUUID();
		const now = Math.floor(Date.now() / 1000);
		await env.DB.prepare(
			"INSERT INTO sprints (id, workspace_id, project_id, name, status, created_at, updated_at) VALUES (?, ?, ?, 'S1', 'active', ?, ?)"
		)
			.bind(sprintId, f.workspaceId, f.projectId, now, now)
			.run();
		const [a, outside, c] = await seedRanked(f, ["0|a0", "0|a1", "0|a2"]);
		await env.DB.prepare("UPDATE issues SET sprint_id = ? WHERE id IN (?, ?)")
			.bind(sprintId, a, c)
			.run();

		await rankIssue(ctx, c, { beforeId: a });
		expect(await rankedIds(ctx, { sprintId })).toEqual([c, a]);
		expect(await rankedIds(ctx)).toEqual([c, a, outside]);
	});
});

describe("unranked issues (a Worker that predates the rank column)", () => {
	let f: Fixture;
	let ctx: ServiceCtx;
	const t = 1_800_000_000;

	beforeEach(async () => {
		f = await seedProjectFixture();
		ctx = ctxFor(f);
	});

	const unranked = (createdAt: number) =>
		insertWithoutRank(f.workspaceId, f.projectId, f.userId, createdAt);

	it("takes any number of rank-less inserts and lists them first", async () => {
		const [top] = await seedRanked(f, ["0|a0"]);
		const older = await unranked(t);
		const newer = await unranked(t + 1);
		expect([await rankOf(older), await rankOf(newer)]).toEqual(["", ""]);
		const order = await rankedIds(ctx);
		expect(new Set(order.slice(0, 2))).toEqual(new Set([older, newer]));
		expect(order[2]).toBe(top);
	});

	it("pages through unranked rows one at a time, each exactly once", async () => {
		const [top] = await seedRanked(f, ["0|a0"]);
		const rows = [await unranked(t), await unranked(t + 1), await unranked(t + 2)];
		const seen: string[] = [];
		let cursor: string | null = null;
		for (let pages = 0; pages < 10; pages++) {
			const page = await listIssues(ctx, {
				orderBy: "rank",
				limit: 1,
				...(cursor ? { cursor } : {}),
			});
			seen.push(...page.items.map((i) => i.id as string));
			cursor = page.nextCursor;
			if (!cursor) break;
		}
		expect(seen.slice(0, 3).sort()).toEqual([...rows].sort());
		expect(seen.slice(3)).toEqual([top]);
	});

	it("gives them keys on the next create, newest first, below the created issue", async () => {
		const [top] = await seedRanked(f, ["0|a0"]);
		const older = await unranked(t);
		const newer = await unranked(t + 1);
		const created = await createIssue(ctx, { projectId: f.projectId, title: "n" });
		expect(await rankedIds(ctx)).toEqual([created.id, newer, older, top]);
		for (const id of [older, newer]) expect(parseRank(await rankOf(id)).bucket).toBe(0);
	});

	it("gives them keys before a move, so a move next to one works", async () => {
		const [a, b] = await seedRanked(f, ["0|a0", "0|a1"]);
		const older = await unranked(t);
		const newer = await unranked(t + 1);
		await rankIssue(ctx, b, { beforeId: older });
		expect(await rankedIds(ctx)).toEqual([newer, b, older, a]);
	});
});

describe("rank_issue over REST and MCP", () => {
	it("persists a REST move and returns it from GET /api/issues?orderBy=rank", async () => {
		const f = await seedProjectFixture();
		const [a, b] = await seedRanked(f, ["0|a0", "0|a1"]);
		const res = await SELF.fetch(`http://localhost/api/issues/${b}/rank`, {
			method: "POST",
			headers: authHeaders(f.token, f.slug),
			body: JSON.stringify({ beforeId: a }),
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ id: b, rank: "0|Zz" });

		const list = await SELF.fetch(
			`http://localhost/api/issues?projectId=${f.projectId}&orderBy=rank&limit=1`,
			{ headers: authHeaders(f.token, f.slug) }
		);
		const body = (await list.json()) as {
			items: Array<{ id: string; rank: string }>;
			nextCursor: string;
		};
		expect(body.items.map((i) => [i.id, i.rank])).toEqual([[b, "0|Zz"]]);
		expect(body.nextCursor).toBe(`0|Zz:${b}`);

		const next = await SELF.fetch(
			`http://localhost/api/issues?projectId=${f.projectId}&orderBy=rank&limit=1&cursor=${encodeURIComponent(body.nextCursor)}`,
			{ headers: authHeaders(f.token, f.slug) }
		);
		const page2 = (await next.json()) as { items: Array<{ id: string }> };
		expect(page2.items.map((i) => i.id)).toEqual([a]);
	});

	it("moves an issue through the rank_issue tool and reads the order with list_issues", async () => {
		const f = await seedProjectFixture();
		const [a, b] = await seedRanked(f, ["0|a0", "0|a1"]);
		const token = await seedToken(f.workspaceId, f.userId);
		const call = (name: string, args: Record<string, unknown>) =>
			SELF.fetch(`http://localhost/mcp/${f.workspaceId}`, {
				method: "POST",
				headers: authHeaders(token, f.slug),
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name, arguments: args },
				}),
			}).then((r) => r.json());

		const moved = (await call("rank_issue", { id: b, beforeId: a })) as {
			result: { content: Array<{ text: string }> };
		};
		expect(toolError(moved)).toBeUndefined();
		expect(JSON.parse(moved.result.content[0].text)).toEqual({ id: b, rank: "0|Zz" });

		const bad = await call("rank_issue", { id: b, beforeId: a, afterId: a });
		expect(toolError(bad)?.code).toBe("validation");

		const listed = (await call("list_issues", { orderBy: "rank", view: "full" })) as {
			result: { content: Array<{ text: string }> };
		};
		const items = JSON.parse(listed.result.content[0].text).items as Array<{
			id: string;
			rank: string;
		}>;
		expect(items.map((i) => [i.id, i.rank])).toEqual([
			[b, "0|Zz"],
			[a, "0|a0"],
		]);
	});
});

describe("rank queries are index range scans", () => {
	async function plansOf(match: RegExp, run: () => Promise<unknown>): Promise<string[]> {
		const captured: Array<{ sql: string; args: unknown[] }> = [];
		const origPrepare = env.DB.prepare.bind(env.DB);
		vi.spyOn(env.DB, "prepare").mockImplementation((q: string) => {
			const stmt = origPrepare(q);
			if (!match.test(q)) return stmt;
			const origBind = stmt.bind.bind(stmt);
			stmt.bind = (...args: unknown[]) => {
				captured.push({ sql: q, args });
				return origBind(...args);
			};
			return stmt;
		});
		try {
			await run();
		} finally {
			vi.restoreAllMocks();
		}
		expect(captured.length).toBeGreaterThan(0);
		return Promise.all(
			captured.map(async ({ sql, args }) => {
				const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
					.bind(...args)
					.all<{ detail: string }>();
				return results.map((r) => r.detail).join("\n");
			})
		);
	}

	async function seedTwoProjects() {
		const f = await seedProjectFixture();
		const other = await seedProject(f.workspaceId, "OTH");
		for (let n = 0; n < 4; n++) {
			await seedIssue(f.workspaceId, f.projectId, f.userId);
			await seedIssue(f.workspaceId, other.id, f.userId);
		}
		return f;
	}

	it("reads a workspace rank page through idx_issues_workspace_rank without a sort", async () => {
		const f = await seedTwoProjects();
		const page1 = await listIssues(ctxFor(f), { orderBy: "rank", limit: 2 });
		const plans = await plansOf(/order by "issues"."rank"/i, () =>
			listIssues(ctxFor(f), { orderBy: "rank", limit: 2, cursor: page1.nextCursor as string })
		);
		for (const plan of plans) {
			expect(plan).toContain("idx_issues_workspace_rank");
			expect(plan).not.toContain("TEMP B-TREE");
		}
	});

	it("reads a project-filtered rank page through idx_issues_ws_project_rank, for admins and members", async () => {
		const f = await seedTwoProjects();
		const member = await seedUser(`m-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(f.workspaceId, member.id, "member");
		await seedGroupGrant(f.workspaceId, member.id, f.projectId, "member");
		for (const ctx of [ctxFor(f), ctxFor(f, "member", member.id)]) {
			const plans = await plansOf(/order by "issues"."rank"/i, () =>
				listIssues(ctx, { orderBy: "rank", projectId: f.projectId, limit: 2 })
			);
			for (const plan of plans) {
				expect(plan).toContain("idx_issues_ws_project_rank");
				expect(plan).not.toContain("TEMP B-TREE");
			}
		}
	});

	it("does a move as indexed point reads plus one conditional single-row write", async () => {
		const f = await seedTwoProjects();
		const ctx = ctxFor(f);
		const [top, second] = await rankedIds(ctx);
		const neighbour = await plansOf(/order by "issues"."rank"/i, () =>
			rankIssue(ctx, top, { afterId: second })
		);
		const write = await plansOf(/^UPDATE issues SET rank/, () =>
			rankIssue(ctx, second, { afterId: top })
		);
		for (const plan of [...neighbour, ...write]) {
			expect(plan).not.toMatch(/\bSCAN\b/);
			expect(plan).not.toContain("TEMP B-TREE");
		}
		for (const plan of neighbour) expect(plan).toContain("idx_issues_workspace_rank");
		for (const plan of write) {
			// The row itself plus one EXISTS per neighbour, each a primary-key point read.
			const reads = plan.split("\n").filter((line) => line.startsWith("SEARCH"));
			expect(reads.length).toBeGreaterThan(1);
			for (const read of reads)
				expect(read).toMatch(/SEARCH issues USING INDEX sqlite_autoindex_issues_1 \(id=\?\)/);
		}
	});

	it("reads the top for a create with one indexed MIN", async () => {
		const f = await seedTwoProjects();
		const plans = await plansOf(/SELECT MIN\(rank\) AS top/, () =>
			createIssue(ctxFor(f), { projectId: f.projectId, title: "n" })
		);
		expect(plans).toHaveLength(1);
		expect(plans[0]).toContain("idx_issues_workspace_rank");
		expect(plans[0]).not.toMatch(/\bSCAN\b/);
	});
});
