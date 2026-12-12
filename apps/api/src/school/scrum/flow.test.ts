// Weights, the first values of a sprint, the school calendar op and the hours burndown.
// Contracts kept: weights are at most 6 people adding up to 100; the sprint's first weights
// survive later edits ("everyone the same" afterwards must not erase them); the burndown
// never shows 0 for days not reached or not recorded, and shows Tasks added mid-sprint.
import { env, SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedDefaultCustomFields } from "../../services/custom-fields";
import { seedDefaultTaskStatuses } from "../../services/task-statuses";
import { seedDefaultTaskTypes } from "../../services/task-types";
import { authHeaders, seedFixture } from "../../test/helpers";
import { addDays, jstDate, jstStartUnix } from "../daily/calendar";
import { seedSchoolDefaults } from "../seed";
import type { SchoolEvent } from "./events";
import { burndown } from "./flow";

// biome-ignore lint/suspicious/noExplicitAny: response bodies are checked field by field
type Json = any;
let headers: Record<string, string>;
let workspaceId = "";
let n = 0;
const rid = () => `flow-request-${Date.now()}-${++n}`;
const today = jstDate(Date.now());

// These tests make more calls per token than wrangler.test.toml's RATE_LIMIT_API_MAX.
const prevApiMax = env.RATE_LIMIT_API_MAX;
beforeAll(() => {
	env.RATE_LIMIT_API_MAX = "1000";
});
afterAll(() => {
	env.RATE_LIMIT_API_MAX = prevApiMax;
});

beforeEach(async () => {
	const f = await seedFixture({ role: "admin" });
	workspaceId = f.workspace.id;
	await seedDefaultTaskTypes(env.DB, f.workspace.id);
	await seedDefaultTaskStatuses(env.DB, f.workspace.id);
	await seedDefaultCustomFields(env.DB, f.workspace.id);
	await seedSchoolDefaults(env.DB, f.workspace.id);
	headers = authHeaders(f.token, f.workspace.slug);
});

async function write(body: unknown) {
	const res = await SELF.fetch("http://localhost/bot/scrum", {
		method: "POST",
		headers,
		body: JSON.stringify(body),
	});
	return { status: res.status, body: (await res.json()) as Json };
}
async function get(path: string) {
	const res = await SELF.fetch(`http://localhost${path}`, { headers });
	return { status: res.status, body: (await res.json()) as Json };
}

const W1 = [
	{ login: "octocat", share: 60 },
	{ login: "hubot", share: 40 },
];
const EVEN = [
	{ login: "octocat", share: 50 },
	{ login: "hubot", share: 50 },
];

describe("weights", () => {
	it("are written with the PBI and read back", async () => {
		const w = await write({
			requestId: rid(),
			ops: [
				{ op: "sprint", number: 7, start: addDays(today, 30), review: addDays(today, 37) },
				{ op: "pbi", ref: "w1", sprint: 7, title: "架空の PBI", points: 3, weights: W1 },
			],
			read: {},
		});
		expect(w.status).toBe(200);
		expect(w.body.snapshot.pbis[0].weights).toEqual(W1);
		const again = await write({ requestId: rid(), ops: [{ op: "pbi", ref: "w1", weights: W1 }] });
		expect(again.body.results[0].changed).toEqual([]);
		const cleared = await write({
			requestId: rid(),
			ops: [{ op: "pbi", ref: "w1", weights: null }],
			read: {},
		});
		expect(cleared.body.results[0].changed).toEqual(["weights"]);
		expect(cleared.body.snapshot.pbis[0].weights).toEqual([]);
	});

	it("must be at most 6 people, each once, adding up to 100", async () => {
		const bad = [
			[
				{ login: "a", share: 50 },
				{ login: "b", share: 40 },
			],
			[
				{ login: "a", share: 50 },
				{ login: "a", share: 50 },
			],
			Array.from({ length: 7 }, (_, i) => ({ login: `p${i}`, share: 100 / 7 })),
			[{ login: "a", share: 100, extra: 1 }],
		];
		for (const weights of bad) {
			const w = await write({
				requestId: rid(),
				ops: [{ op: "pbi", ref: "x", title: "架空", weights }],
			});
			expect(w.status).toBe(400);
		}
		expect((await get("/bot/scrum")).body.pbis).toEqual([]);
	});

	it("keep the sprint's first values after being changed (baseline is never replaced)", async () => {
		await write({
			requestId: rid(),
			ops: [
				{ op: "sprint", number: 8, start: addDays(today, 30), review: addDays(today, 37) },
				{ op: "pbi", ref: "b1", sprint: 8, title: "架空の PBI", points: 5, weights: W1 },
				{ op: "baseline", sprint: 8 },
			],
		});
		await write({ requestId: rid(), ops: [{ op: "pbi", ref: "b1", weights: EVEN, points: 8 }] });
		const again = await write({ requestId: rid(), ops: [{ op: "baseline", sprint: 8 }] });
		expect(again.body.results[0].created).toBe(false);
		expect(
			(await write({ requestId: rid(), ops: [{ op: "baseline", sprint: 8, replace: true }] }))
				.status
		).toBe(400);

		const base = await get("/bot/scrum/baseline?sprint=8");
		expect(base.body.pbis).toEqual([
			expect.objectContaining({ ref: "b1", points: 5, weights: W1 }),
		]);
		const flow = await get("/bot/scrum/flow?sprint=8");
		expect(flow.body.pbis).toEqual([
			expect.objectContaining({ ref: "b1", points: 8, weights: EVEN, start: W1 }),
		]);
	});

	it("are copied automatically once a sprint is past its first day, before the write changes them", async () => {
		await write({
			requestId: rid(),
			ops: [
				{ op: "sprint", number: 9, start: addDays(today, -3), review: addDays(today, 5) },
				{ op: "pbi", ref: "a1", sprint: 9, title: "架空の PBI", points: 2, weights: W1 },
			],
		});
		// The first write made the sprint, so nothing existed to copy yet; this one copies first.
		await write({ requestId: rid(), ops: [{ op: "pbi", ref: "a1", weights: EVEN }] });
		const base = await get("/bot/scrum/baseline?sprint=9");
		expect(base.body.pbis[0]).toMatchObject({ ref: "a1", weights: W1 });
	});
});

describe("school calendar op", () => {
	it("writes school_days, which the burndown's days follow", async () => {
		const start = addDays(today, 10);
		const w = await write({
			requestId: rid(),
			ops: [
				{ op: "sprint", number: 4, start, review: addDays(start, 9) },
				{
					op: "days",
					days: Array.from({ length: 10 }, (_, i) => ({
						date: addDays(start, i),
						school: i % 2 === 0,
						event: i === 2 ? "架空の行事" : null,
					})),
				},
			],
		});
		expect(w.status).toBe(200);
		const flow = await get("/bot/scrum/flow?sprint=4");
		expect(flow.body.days.map((d: Json) => d.date)).toEqual(
			[0, 2, 4, 6, 8].map((i) => addDays(start, i))
		);
		// The start (planning) day is day 0; the sprint's school days after it are 1..n.
		expect(flow.body.days.map((d: Json) => d.day)).toEqual([0, 1, 2, 3, 4]);
		// Days not reached yet are null, never 0.
		expect(flow.body.days.every((d: Json) => d.remaining === null)).toBe(true);
	});
});

describe("hours burndown", () => {
	it("counts each school day from the change log: done, added mid-sprint, dropped, cleared", () => {
		const days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];
		const at = (date: string, hour: number) => jstStartUnix(date) + hour * 3600;
		const ev = (issue: string, t: number, field: SchoolEvent["field"], value: string | null) => ({
			issue_id: issue,
			at: t,
			field,
			value,
		});
		const task = (id: string, t: number, est: string | null, sprint = "S") => [
			ev(id, t, "exists", "1"),
			ev(id, t, "kind", "task"),
			ev(id, t, "status", "todo"),
			ev(id, t, "sprint", sprint),
			ev(id, t, "estimate", est),
		];
		const events: SchoolEvent[] = [
			...task("a", at("2026-12-01", 10), "3"),
			...task("b", at("2026-12-01", 10), "2"),
			ev("a", at("2026-12-02", 12), "status", "done"),
			...task("c", at("2026-12-03", 9), "4"), // added mid-sprint
			ev("b", at("2026-12-03", 11), "status", "cancelled"), // dropped
			...task("d", at("2026-12-03", 11), null, "OTHER"), // another sprint
			ev("c", at("2026-12-04", 9), "estimate", null), // estimate cleared
		].sort((x, y) => x.at - y.at) as SchoolEvent[];
		const now = at("2026-12-04", 15);
		const flow = burndown(events, "S", days, now, (id) => id);
		expect(flow.map((d) => [d.total, d.done, d.remaining, d.unestimated, d.tasks])).toEqual([
			[5, 0, 5, 0, 2],
			[5, 3, 2, 0, 2],
			[7, 3, 4, 0, 3],
			[3, 3, 0, 1, 3],
		]);
		expect(flow[2].added).toEqual(["c"]);
		expect(flow[0].added).toEqual([]);
	});

	it("leaves days before anything was recorded, and future days, empty instead of 0", () => {
		const days = ["2026-12-01", "2026-12-02", "2026-12-03"];
		const t = jstStartUnix("2026-12-02") + 3600;
		const events = [
			{ issue_id: "a", at: t, field: "exists", value: "1" },
			{ issue_id: "a", at: t, field: "kind", value: "task" },
			{ issue_id: "a", at: t, field: "sprint", value: "S" },
			{ issue_id: "a", at: t, field: "estimate", value: "2" },
		] as SchoolEvent[];
		const flow = burndown(events, "S", days, t + 60, (id) => id);
		expect(flow.map((d) => d.remaining)).toEqual([null, 2, null]);
	});

	it("follows real writes through /bot/scrum (closing a Task burns its hours)", async () => {
		await write({
			requestId: rid(),
			ops: [
				{ op: "sprint", number: 5, start: today, review: addDays(today, 7) },
				{ op: "days", days: [{ date: today, school: true }] },
				{ op: "pbi", ref: "p", sprint: 5, title: "架空の PBI", points: 3 },
				{ op: "task", ref: "t1", pbi: "p", title: "架空 1", estimate: 2 },
				{ op: "task", ref: "t2", pbi: "p", title: "架空 2", estimate: 3 },
			],
		});
		await write({ requestId: rid(), ops: [{ op: "close", ref: "t1" }] });
		const flow = await get("/bot/scrum/flow?sprint=5");
		expect(flow.status).toBe(200);
		expect(flow.body.days[0]).toMatchObject({
			date: today,
			total: 5,
			done: 2,
			remaining: 3,
			tasks: 2,
		});
	});

	it("counts velocity from PBIs closed as done, not dropped, averaged over the last 3 ended sprints", async () => {
		const ops: Json[] = [];
		const pts = [5, 8, 13, 21];
		pts.forEach((p, i) => {
			const start = addDays(today, -60 + i * 14);
			ops.push({ op: "sprint", number: i + 1, start, review: addDays(start, 7) });
			ops.push({ op: "pbi", ref: `v${i}`, sprint: i + 1, title: "架空", points: p });
			ops.push({ op: "pbi", ref: `x${i}`, sprint: i + 1, title: "架空（見送り）", points: 100 });
			ops.push({ op: "close", ref: `v${i}` });
			ops.push({ op: "close", ref: `x${i}`, reason: "not_planned" });
		});
		ops.push({ op: "sprint", number: 5, start: today, review: addDays(today, 7) });
		await write({ requestId: rid(), ops });
		const flow = await get("/bot/scrum/flow?sprint=5");
		expect(flow.body.velocity.sprints.map((v: Json) => v.points)).toEqual([5, 8, 13, 21, 0]);
		expect(flow.body.velocity.average).toBe(14);
	});
});

describe("the board's history (event op)", () => {
	it("is replayed before Laminar had the items, stored once per seq, and read back as history", async () => {
		const start = addDays(today, -3);
		await write({
			requestId: rid(),
			ops: [
				{ op: "sprint", number: 6, start, review: addDays(start, 6) },
				{ op: "pbi", ref: "github:1", sprint: 6, title: "架空の PBI", points: 3 },
				{ op: "task", ref: "github:2", pbi: "github:1", title: "架空の作業", estimate: 4 },
				{ op: "task", ref: "github:3", pbi: "github:1", title: "架空の作業 2", estimate: 2 },
			],
		});
		const noon = (d: string) => (jstStartUnix(d) + 12 * 3600) * 1000;
		const history = [
			{
				op: "event",
				seq: 1,
				at: noon(start),
				actor: "bot",
				ref: "github:1",
				sprint: 6,
				field: "create",
				old: null,
				new: {
					kind: "pbi",
					pbi: null,
					sprint: 6,
					points: 3,
					status: "着手可能",
					state: "open",
					reason: null,
					title: "x",
				},
			},
			{
				op: "event",
				seq: 2,
				at: noon(start),
				actor: "bot",
				ref: "github:2",
				sprint: 6,
				field: "create",
				old: null,
				new: {
					kind: "task",
					pbi: "github:1",
					sprint: null,
					estimate: 4,
					status: "着手可能",
					state: "open",
					reason: null,
				},
			},
			{
				op: "event",
				seq: 3,
				at: noon(start),
				actor: "bot",
				ref: "github:3",
				sprint: 6,
				field: "create",
				old: null,
				new: {
					kind: "task",
					pbi: 99,
					sprint: null,
					estimate: 2,
					status: "着手可能",
					state: "open",
					reason: null,
				},
			},
			{
				op: "event",
				seq: 4,
				at: noon(addDays(start, 1)),
				actor: "bot",
				ref: "github:2",
				sprint: 6,
				field: "status",
				old: "着手可能",
				new: "完了",
			},
			{
				op: "event",
				seq: 5,
				at: noon(addDays(start, 1)),
				actor: "bot",
				ref: "github:3",
				sprint: 6,
				field: "state",
				old: "open",
				new: "closed",
			},
			{
				op: "event",
				seq: 6,
				at: noon(addDays(start, 1)),
				actor: "bot",
				ref: "github:3",
				sprint: 6,
				field: "reason",
				old: null,
				new: "not_planned",
			},
			{
				op: "event",
				seq: 7,
				at: noon(start),
				actor: "bot",
				ref: "github:2",
				sprint: 6,
				field: "title",
				old: "a",
				new: "b",
			},
			{
				op: "event",
				seq: 8,
				at: noon(start),
				actor: "bot",
				ref: "github:404",
				sprint: 6,
				field: "estimate",
				old: null,
				new: 9,
			},
			{
				op: "event",
				seq: 9,
				at: noon(start),
				actor: "bot",
				ref: null,
				sprint: null,
				field: "plan",
				old: null,
				new: {},
			},
		];
		const first = await write({ requestId: rid(), ops: history });
		expect(first.status).toBe(200);
		expect(first.body.results.map((r: Json) => r.changed)).toEqual([
			["history"],
			["history"],
			["history"],
			["history"],
			["history"],
			["history"],
			[],
			[],
			[],
		]);
		const count = async () =>
			(await get("/bot/scrum/history?limit=5000")).body.events.filter(
				(e: Json) => e.source === "board"
			).length;
		const stored = await count();
		expect(stored).toBeGreaterThan(0);
		expect((await write({ requestId: rid(), ops: history })).status).toBe(200);
		expect(await count()).toBe(stored);

		const flow = await get("/bot/scrum/flow?sprint=6");
		const [day1, day2] = flow.body.points;
		// Day 1: both Tasks open (the one named by the board's own id keeps its current PBI).
		expect(day1).toMatchObject({
			totalHours: 6,
			remainingHours: 6,
			deferredHours: 0,
			points: 3,
			tasks: 2,
		});
		// Day 2: one done, one dropped: dropped hours are reported apart, not as finished.
		expect(day2).toMatchObject({ totalHours: 4, remainingHours: 0, deferredHours: 2, tasks: 2 });
	});
});

describe("plan", () => {
	it("keeps milestones and bands by ref, and unplan removes them", async () => {
		const w = await write({
			requestId: rid(),
			ops: [
				{ op: "plan", ref: "m1", lane: "スプリント", title: "架空の節目", date: "2027-01-10" },
				{
					op: "plan",
					ref: "b1",
					lane: "アプリ",
					title: "架空の帯",
					start: "2027-01-05",
					end: "2027-01-20",
				},
			],
			read: {},
		});
		expect(w.status).toBe(200);
		expect(w.body.snapshot.plan).toEqual([
			expect.objectContaining({ ref: "b1", kind: "band", start: "2027-01-05", end: "2027-01-20" }),
			expect.objectContaining({ ref: "m1", kind: "milestone", start: "2027-01-10", end: null }),
		]);
		const bad = await write({
			requestId: rid(),
			ops: [
				{
					op: "plan",
					ref: "x",
					lane: "アプリ",
					title: "架空",
					start: "2027-02-01",
					end: "2027-01-01",
				},
			],
		});
		expect(bad.status).toBe(400);
		await write({ requestId: rid(), ops: [{ op: "unplan", ref: "m1" }] });
		expect((await get("/bot/scrum")).body.plan.map((p: Json) => p.ref)).toEqual(["b1"]);
		expect((await write({ requestId: rid(), ops: [{ op: "unplan", ref: "m1" }] })).status).toBe(
			404
		);
	});
});

describe("sprint summary", () => {
	it("reports dropped hours apart and counts unfinished Tasks with no estimate", async () => {
		const w = await write({
			requestId: rid(),
			ops: [
				{ op: "sprint", number: 3, start: addDays(today, 20), review: addDays(today, 27) },
				{ op: "pbi", ref: "s", sprint: 3, title: "架空の PBI" },
				{ op: "task", ref: "s1", pbi: "s", sprint: 3, title: "架空 1", estimate: 2 },
				{ op: "task", ref: "s2", pbi: "s", sprint: 3, title: "架空 2" },
				{ op: "task", ref: "s3", pbi: "s", sprint: 3, title: "架空 3" },
				{ op: "close", ref: "s1", reason: "not_planned" },
				{ op: "close", ref: "s3" },
			],
			read: { sprint: 3 },
		});
		expect(w.body.snapshot.summary[0]).toMatchObject({
			hours: 0,
			deferredHours: 2,
			deferred: 1,
			openUnestimated: 1,
		});
	});
});

describe("PR trail (pr op)", () => {
	it("links PRs to PBIs and Tasks by ref, updates the state, and counts each PR once per PBI", async () => {
		await write({
			requestId: rid(),
			ops: [
				{ op: "sprint", number: 2, start: addDays(today, 40), review: addDays(today, 47) },
				{ op: "pbi", ref: "pp", sprint: 2, title: "架空の PBI" },
				{ op: "task", ref: "pt", pbi: "pp", title: "架空の作業" },
				{ op: "pr", repo: "example/app", number: 1, state: "open", refs: ["pp", "pt", "nope"] },
				{ op: "pr", repo: "example/app", number: 2, state: "open", refs: ["pt"] },
			],
		});
		await write({
			requestId: rid(),
			ops: [{ op: "pr", repo: "example/app", number: 2, state: "merged", refs: ["pt"] }],
		});
		const flow = await get("/bot/scrum/flow?sprint=2");
		expect(flow.body.pbis[0].prs).toEqual({ open: 1, merged: 1, closed: 0 });
		const snap = await get("/bot/scrum?sprint=2");
		expect(snap.body.tasks[0].prs).toEqual([
			{ repo: "example/app", number: 1, state: "open" },
			{ repo: "example/app", number: 2, state: "merged" },
		]);
		const bad = await write({
			requestId: rid(),
			ops: [{ op: "pr", repo: "no-slash", number: 1, state: "open", refs: [] }],
		});
		expect(bad.status).toBe(400);
	});
});

describe("screen data", () => {
	it("names logins by the daily's call names and lists who is on each PBI", async () => {
		await write({
			requestId: rid(),
			ops: [
				{ op: "sprint", number: 2, start: addDays(today, 40), review: addDays(today, 47) },
				{
					op: "pbi",
					ref: "g",
					sprint: 2,
					title: "架空の主題：副題",
					genre: "アプリ",
					assignees: ["Alpha"],
				},
				{ op: "task", ref: "g1", pbi: "g", title: "架空の作業", assignees: ["beta"] },
			],
		});
		// A daily member added by GitHub login (no Laminar account), with made-up call names.
		await env.DB.prepare(
			"INSERT INTO school_daily_members (workspace_id, user_id, call_names, updated_at) VALUES (?, 'gh:beta', ?, 0)"
		)
			.bind(workspaceId, JSON.stringify(["べーた", "B"]))
			.run();
		const flow = await get("/bot/scrum/flow?sprint=2");
		expect(flow.body.names).toEqual({ beta: "べーた" });
		expect(flow.body.pbis[0]).toMatchObject({ genre: "アプリ", people: ["alpha", "beta"] });
	});
});
