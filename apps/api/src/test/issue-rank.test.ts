import { env, SELF } from "cloudflare:test";
import type { Role } from "@projektor/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import m0090 from "../../../../packages/db/migrations/0090_issue_rank.sql?raw";
import { ForbiddenError, NotFoundError, ValidationError } from "../services/errors";
import { createIssue, listIssues, RANK_MIN_GAP, RANK_STEP, rankIssue } from "../services/issues";
import type { ServiceCtx } from "../services/types";
import {
	authHeaders,
	seedGroupGrant,
	seedIssue,
	seedMember,
	seedProjectFixture,
	seedToken,
	seedUser,
	toolError,
} from "./helpers";

type Fixture = Awaited<ReturnType<typeof seedProjectFixture>>;

function ctxFor(f: Fixture, role: Role = "owner", userId = f.userId): ServiceCtx {
	return { db: env.DB, kv: env.KV, r2: env.R2, workspaceId: f.workspaceId, userId, role };
}

async function rankOf(id: string): Promise<number> {
	const row = await env.DB.prepare("SELECT rank FROM issues WHERE id = ?")
		.bind(id)
		.first<{ rank: number }>();
	return row!.rank;
}

async function setRank(id: string, rank: number) {
	await env.DB.prepare("UPDATE issues SET rank = ? WHERE id = ?").bind(rank, id).run();
}

async function rankedIds(ctx: ServiceCtx, extra: Record<string, unknown> = {}): Promise<string[]> {
	const page = await listIssues(ctx, { orderBy: "rank", limit: 100, ...extra });
	return page.items.map((i) => i.id as string);
}

async function seedRanked(f: Fixture, ranks: number[]): Promise<string[]> {
	const ids: string[] = [];
	for (const [n, rank] of ranks.entries()) {
		const { id } = await seedIssue(f.workspaceId, f.projectId, f.userId, { title: `r${n}` });
		await setRank(id, rank);
		ids.push(id);
	}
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

describe("0090 rank backfill", () => {
	it("ranks each workspace newest first, in steps of 1024, using window functions and UPDATE … FROM", async () => {
		const a = await seedProjectFixture();
		const b = await seedProjectFixture();
		const t = 1_800_000_000;
		const old = await seedIssue(a.workspaceId, a.projectId, a.userId, { createdAt: t });
		const mid = await seedIssue(a.workspaceId, a.projectId, a.userId, { createdAt: t + 10 });
		const newest = await seedIssue(a.workspaceId, a.projectId, a.userId, { createdAt: t + 20 });
		const otherWs = await seedIssue(b.workspaceId, b.projectId, b.userId, { createdAt: t + 5 });
		await env.DB.prepare("UPDATE issues SET rank = 0").run();

		const update = m0090
			.split(";")
			.map((s) => s.trim())
			.find((s) => s.startsWith("UPDATE"));
		expect(update).toBeDefined();
		await env.DB.prepare(update as string).run();

		expect(await rankOf(newest.id)).toBe(RANK_STEP);
		expect(await rankOf(mid.id)).toBe(2 * RANK_STEP);
		expect(await rankOf(old.id)).toBe(3 * RANK_STEP);
		expect(await rankOf(otherWs.id)).toBe(RANK_STEP);
	});
});

describe("issue ranking", () => {
	let f: Fixture;
	let ctx: ServiceCtx;

	beforeEach(async () => {
		f = await seedProjectFixture();
		ctx = ctxFor(f);
	});

	it("puts a newly created issue at the top of the rank order", async () => {
		const [low, high] = await seedRanked(f, [2048, 1024]);
		const created = (await createIssue(ctx, { projectId: f.projectId, title: "new" })) as {
			id: string;
		};
		expect(await rankedIds(ctx)).toEqual([created.id, high, low]);
		expect(await rankOf(created.id)).toBe(1024 - RANK_STEP);
	});

	it("leaves the default list order newest first", async () => {
		const t = 1_800_000_000;
		const older = await seedIssue(f.workspaceId, f.projectId, f.userId, { createdAt: t });
		const newer = await seedIssue(f.workspaceId, f.projectId, f.userId, { createdAt: t + 1 });
		await setRank(older.id, -5000);
		const page = await listIssues(ctx, { limit: 100 });
		expect(page.items.map((i) => i.id)).toEqual([newer.id, older.id]);
	});

	it("places a moved issue at the midpoint of its new neighbours", async () => {
		const [a, b, c] = await seedRanked(f, [1024, 2048, 3072]);

		const up = await rankIssue(ctx, c, { beforeId: b });
		expect(up).toEqual({ id: c, rank: 1536, renumbered: false });
		expect(await rankedIds(ctx)).toEqual([a, c, b]);

		const down = await rankIssue(ctx, a, { afterId: b });
		expect(down).toEqual({ id: a, rank: 2048 + RANK_STEP, renumbered: false });
		expect(await rankedIds(ctx)).toEqual([c, b, a]);
	});

	it("moves to the very top or bottom one step past the end", async () => {
		const [a, b, c] = await seedRanked(f, [1024, 2048, 3072]);
		expect((await rankIssue(ctx, c, { beforeId: a })).rank).toBe(1024 - RANK_STEP);
		expect((await rankIssue(ctx, a, { afterId: b })).rank).toBe(2048 + RANK_STEP);
		expect(await rankedIds(ctx)).toEqual([c, b, a]);
	});

	it("accepts refs for the issue and its neighbour", async () => {
		const first = await seedIssue(f.workspaceId, f.projectId, f.userId);
		const second = await seedIssue(f.workspaceId, f.projectId, f.userId);
		await setRank(first.id, 1);
		await setRank(second.id, 2);
		await rankIssue(ctx, `PROJ-${second.number}`, { beforeId: `PROJ-${first.number}` });
		expect(await rankedIds(ctx)).toEqual([second.id, first.id]);
	});

	it("renumbers the workspace when the gap is too small, keeping every other issue in order", async () => {
		const [a, b, c, d] = await seedRanked(f, [0, RANK_MIN_GAP / 4, 1, 2]);
		const result = await rankIssue(ctx, d, { beforeId: b });
		expect(result.renumbered).toBe(true);
		expect(await rankedIds(ctx)).toEqual([a, d, b, c]);
		const ranks = await Promise.all([a, d, b, c].map(rankOf));
		for (let i = 1; i < ranks.length; i++)
			expect(ranks[i] - ranks[i - 1]).toBeGreaterThanOrEqual(RANK_MIN_GAP);
	});

	it("renumbers when neighbours share a rank (rows inserted before ranking)", async () => {
		const [a, b, c] = await seedRanked(f, [0, 0, 0]);
		const order = await rankedIds(ctx);
		const result = await rankIssue(ctx, order[2], { beforeId: order[1] });
		expect(result.renumbered).toBe(true);
		expect(await rankedIds(ctx)).toEqual([order[0], order[2], order[1]]);
		expect(new Set([a, b, c])).toEqual(new Set(order));
	});

	it("pages through the rank order with a <rank>:<id> cursor, including ties and fractions", async () => {
		const ranks = [-1024, 0.5, 0.5, 0.5, 3, 1e-7, 7, 8];
		const ids = await seedRanked(f, ranks);
		const expected = await rankedIds(ctx);
		expect(expected).toHaveLength(ids.length);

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

	it("rejects a cursor that belongs to the other order", async () => {
		const err = await rejection(listIssues(ctx, { orderBy: "rank", cursor: "1800000000" }));
		expect(err).toBeInstanceOf(ValidationError);
	});

	it("rejects beforeId with afterId, neither, and a move relative to itself", async () => {
		const [a, b] = await seedRanked(f, [1, 2]);
		for (const input of [{ beforeId: b, afterId: b }, {}, { beforeId: a }]) {
			expect(await rejection(rankIssue(ctx, a, input))).toBeInstanceOf(ValidationError);
		}
	});

	it("needs write access to the moved issue's project", async () => {
		const [a, b] = await seedRanked(f, [1, 2]);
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

	it("keeps each workspace's order separate", async () => {
		const other = await seedProjectFixture();
		const otherCtx = ctxFor(other);
		const [a, b] = await seedRanked(f, [1, 2]);
		const [x] = await seedRanked(other, [0, 0, 0]);
		const [o1, o2, o3] = await rankedIds(otherCtx);

		expect(await rejection(rankIssue(otherCtx, x, { beforeId: a }))).toBeInstanceOf(NotFoundError);
		expect(await rejection(rankIssue(otherCtx, a, { beforeId: x }))).toBeInstanceOf(NotFoundError);

		const result = await rankIssue(otherCtx, o3, { beforeId: o2 });
		expect(result.renumbered).toBe(true);
		expect(await rankOf(a)).toBe(1);
		expect(await rankOf(b)).toBe(2);
		expect(await rankedIds(ctx)).toEqual([a, b]);
		expect(await rankedIds(otherCtx)).toEqual([o1, o3, o2]);

		const created = (await createIssue(otherCtx, { projectId: other.projectId, title: "n" })) as {
			id: string;
		};
		expect(await rankOf(created.id)).toBe((await rankOf(o1)) - RANK_STEP);
		expect(await rankOf(a)).toBe(1);
	});

	it("orders a sprint slice by the workspace rank", async () => {
		const sprintId = crypto.randomUUID();
		const now = Math.floor(Date.now() / 1000);
		await env.DB.prepare(
			"INSERT INTO sprints (id, workspace_id, project_id, name, status, created_at, updated_at) VALUES (?, ?, ?, 'S1', 'active', ?, ?)"
		)
			.bind(sprintId, f.workspaceId, f.projectId, now, now)
			.run();
		const [a, outside, c] = await seedRanked(f, [1, 2, 3]);
		await env.DB.prepare("UPDATE issues SET sprint_id = ? WHERE id IN (?, ?)")
			.bind(sprintId, a, c)
			.run();

		await rankIssue(ctx, c, { beforeId: a });
		expect(await rankedIds(ctx, { sprintId })).toEqual([c, a]);
		expect(await rankedIds(ctx)).toEqual([c, a, outside]);
	});
});

describe("rank_issue over REST and MCP", () => {
	it("persists a REST move and returns it from GET /api/issues?orderBy=rank", async () => {
		const f = await seedProjectFixture();
		const [a, b] = await seedRanked(f, [1024, 2048]);
		const res = await SELF.fetch(`http://localhost/api/issues/${b}/rank`, {
			method: "POST",
			headers: authHeaders(f.token, f.slug),
			body: JSON.stringify({ beforeId: a }),
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ id: b, rank: 1024 - RANK_STEP, renumbered: false });

		const list = await SELF.fetch(
			`http://localhost/api/issues?projectId=${f.projectId}&orderBy=rank&limit=1`,
			{ headers: authHeaders(f.token, f.slug) }
		);
		const body = (await list.json()) as {
			items: Array<{ id: string; rank: number }>;
			nextCursor: string;
		};
		expect(body.items.map((i) => [i.id, i.rank])).toEqual([[b, 1024 - RANK_STEP]]);
		expect(body.nextCursor).toBe(`${1024 - RANK_STEP}:${b}`);
	});

	it("moves an issue through the rank_issue tool and reads the order with list_issues", async () => {
		const f = await seedProjectFixture();
		const [a, b] = await seedRanked(f, [1024, 2048]);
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
		expect(JSON.parse(moved.result.content[0].text)).toMatchObject({ id: b, renumbered: false });

		const bad = await call("rank_issue", { id: b, beforeId: a, afterId: a });
		expect(toolError(bad)?.code).toBe("validation");

		const listed = (await call("list_issues", { orderBy: "rank", view: "full" })) as {
			result: { content: Array<{ text: string }> };
		};
		const items = JSON.parse(listed.result.content[0].text).items as Array<{ id: string }>;
		expect(items.map((i) => i.id)).toEqual([b, a]);
	});
});

describe("rank queries use the rank index", () => {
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
		await run();
		vi.restoreAllMocks();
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

	it("reads a rank-ordered page and a move's neighbour through idx_issues_workspace_rank without a sort", async () => {
		const f = await seedProjectFixture();
		const ctx = ctxFor(f);
		const [a, b] = await seedRanked(f, [1, 2]);

		const listPlans = await plansOf(/order by "issues"."rank"/i, () =>
			listIssues(ctx, { orderBy: "rank", limit: 1 })
		);
		const movePlans = await plansOf(/order by "issues"."rank" desc/i, () =>
			rankIssue(ctx, b, { beforeId: a })
		);
		for (const plan of [...listPlans, ...movePlans]) {
			expect(plan).toContain("idx_issues_workspace_rank");
			expect(plan).not.toContain("TEMP B-TREE");
		}
	});
});
