// The contract of ideaboost-whiteboard's /bot/scrum (tests/scrum.test.ts there), kept for the
// record that now lives here: one call writes a sprint with its PBIs and Tasks and returns the
// summary; a known ref updates and says what changed; a bad op leaves nothing; a requestId
// replays; a stale revision conflicts; the first weights of a sprint are kept once.
import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { seedDefaultCustomFields } from "../../services/custom-fields";
import { seedDefaultTaskStatuses } from "../../services/task-statuses";
import { seedDefaultTaskTypes } from "../../services/task-types";
import { authHeaders, seedFixture } from "../../test/helpers";
import { seedSchoolDefaults } from "../seed";

// biome-ignore lint/suspicious/noExplicitAny: response bodies are checked field by field
type Json = any;
let headers: Record<string, string>;
let fixture: Awaited<ReturnType<typeof seedFixture>>;
let n = 0;
const rid = () => `test-request-${Date.now()}-${++n}`;

beforeEach(async () => {
	const f = await seedFixture({ role: "admin" });
	fixture = f;
	await seedDefaultTaskTypes(env.DB, f.workspace.id);
	await seedDefaultTaskStatuses(env.DB, f.workspace.id);
	await seedDefaultCustomFields(env.DB, f.workspace.id);
	await seedSchoolDefaults(env.DB, f.workspace.id);
	headers = authHeaders(f.token, f.workspace.slug);
});

async function write(body: unknown, path = "/bot/scrum") {
	const res = await SELF.fetch(`http://localhost${path}`, {
		method: "POST",
		headers,
		body: JSON.stringify(body),
	});
	return { status: res.status, body: (await res.json()) as Record<string, Json> };
}
async function read(query = "") {
	const res = await SELF.fetch(`http://localhost/bot/scrum${query}`, { headers });
	return { status: res.status, body: (await res.json()) as Record<string, Json> };
}

const plan = [
	{
		op: "sprint",
		number: 3,
		title: "Sprint 3",
		start: "2026-12-01",
		review: "2026-12-15",
		goal: "試す",
	},
	{
		op: "pbi",
		ref: "p1",
		sprint: 3,
		title: "架空の PBI 1",
		points: 5,
		size: "M",
		status: "着手可能",
	},
	{ op: "pbi", ref: "p2", sprint: 3, title: "架空の PBI 2", points: 3 },
	{ op: "pbi", ref: "p3", sprint: 3, title: "架空の PBI 3" },
	{
		op: "task",
		ref: "t1",
		pbi: "p1",
		title: "架空のタスク 1",
		estimate: 2,
		assignees: ["octocat"],
	},
	{ op: "task", ref: "t2", pbi: "p1", title: "架空のタスク 2", estimate: 3.5 },
	{ op: "task", ref: "t3", pbi: "p2", title: "架空のタスク 3" },
];

describe("school scrum record (/bot/scrum)", () => {
	it("writes a sprint with PBIs and Tasks in one call and sums it", async () => {
		const w = await write({ requestId: rid(), ops: plan, read: { sprint: 3 } });
		expect(w.status).toBe(200);
		expect(w.body.results.map((r: Json) => r.created)).toEqual(plan.map(() => true));
		const s = w.body.snapshot;
		expect(s.summary).toEqual([
			{
				sprint: 3,
				pbis: 3,
				points: 8,
				pointsUnset: 1,
				tasks: 3,
				hours: 5.5,
				hoursUnset: 1,
				doneHours: 0,
				closedTasks: 0,
				deferredHours: 0,
				deferred: 0,
				openUnestimated: 1,
			},
		]);
		const p1 = s.pbis.find((p: Json) => p.ref === "p1");
		expect(p1).toMatchObject({
			sprint: 3,
			status: "着手可能",
			points: 5,
			size: "M",
			state: "open",
		});
		const t1 = s.tasks.find((t: Json) => t.ref === "t1");
		expect(t1).toMatchObject({
			pbi: "p1",
			sprint: 3,
			estimate: 2,
			assignees: ["octocat"],
			status: "未整理",
		});
		expect(s.sprints).toEqual([
			{ number: 3, title: "Sprint 3", start: "2026-12-01", review: "2026-12-15", goal: "試す" },
		]);
	});

	it("updates a known ref and says what changed; close counts done hours; dropped leaves the sum", async () => {
		await write({ requestId: rid(), ops: plan });
		const w = await write({
			requestId: rid(),
			ops: [
				{ op: "pbi", ref: "p1", title: "架空の PBI 1", points: 8 },
				{ op: "close", ref: "t1" },
				{ op: "close", ref: "p3", reason: "not_planned" },
			],
			read: { sprint: 3 },
		});
		expect(w.status).toBe(200);
		expect(w.body.results.map((r: Json) => [r.created, r.changed])).toEqual([
			[false, ["points"]],
			[false, ["status"]],
			[false, ["status"]],
		]);
		const s = w.body.snapshot;
		expect(s.summary[0]).toMatchObject({
			pbis: 2,
			points: 11,
			pointsUnset: 0,
			doneHours: 2,
			closedTasks: 1,
		});
		expect(s.pbis.find((p: Json) => p.ref === "p3")).toMatchObject({
			status: "見送り",
			reason: "not_planned",
		});

		const back = await write({ requestId: rid(), ops: [{ op: "reopen", ref: "t1" }], read: {} });
		expect(back.body.snapshot.tasks.find((t: Json) => t.ref === "t1")).toMatchObject({
			status: "未整理",
			state: "open",
		});
	});

	it("writes nothing when one op is wrong, and points at it", async () => {
		const w = await write({
			requestId: rid(),
			ops: [...plan.slice(0, 2), { op: "task", ref: "tx", pbi: "nope", title: "架空" }],
		});
		expect(w.status).toBe(404);
		expect(w.body).toMatchObject({ error: "pbi_not_found", index: 2 });
		const r = await read();
		expect(r.body.pbis).toEqual([]);
		expect(r.body.sprints).toEqual([]);
	});

	it("rejects unknown fields and bad words before writing", async () => {
		const extra = await write({
			requestId: rid(),
			ops: [{ op: "pbi", ref: "p1", title: "x", owner: "a" }],
		});
		expect(extra.status).toBe(400);
		const word = await write({
			requestId: rid(),
			ops: [{ op: "pbi", ref: "p1", title: "x", status: "done" }],
		});
		expect(word.status).toBe(400);
		const size = await write({
			requestId: rid(),
			ops: [{ op: "pbi", ref: "p1", title: "x", size: "XXL" }],
		});
		expect(size.status).toBe(400);
		expect((await read()).body.pbis).toEqual([]);
	});

	it("replays the same requestId and refuses it for another body", async () => {
		const id = rid();
		const first = await write({ requestId: id, ops: plan.slice(0, 2) });
		const again = await write({ requestId: id, ops: plan.slice(0, 2) });
		expect(again.status).toBe(200);
		expect(again.body.alreadyProcessed).toBe(true);
		expect(again.body.results).toEqual(first.body.results);
		expect((await read()).body.pbis).toHaveLength(1);
		const other = await write({ requestId: id, ops: plan.slice(0, 3) });
		expect(other.status).toBe(409);
		expect(other.body.error).toBe("request_id_reused");
	});

	it("conflicts on a stale revision", async () => {
		await write({ requestId: rid(), ops: plan.slice(0, 2) });
		const p1 = (await read()).body.pbis[0];
		const stale = await write({
			requestId: rid(),
			ops: [{ op: "pbi", ref: "p1", points: 1, revision: p1.revision - 1 }],
		});
		expect(stale.status).toBe(409);
		expect(stale.body).toMatchObject({ error: "conflict", index: 0 });
		const ok = await write({
			requestId: rid(),
			ops: [{ op: "pbi", ref: "p1", points: 1, revision: p1.revision }],
		});
		expect(ok.status).toBe(200);
	});

	it("keeps the first weights of a sprint once", async () => {
		await write({ requestId: rid(), ops: plan });
		const first = await write({ requestId: rid(), ops: [{ op: "baseline", sprint: 3 }] });
		expect(first.body.results[0].created).toBe(true);
		await write({ requestId: rid(), ops: [{ op: "pbi", ref: "p1", points: 13 }] });
		const second = await write({ requestId: rid(), ops: [{ op: "baseline", sprint: 3 }] });
		expect(second.body.results[0].created).toBe(false);
	});

	it("404s closing an unknown ref", async () => {
		const w = await write({ requestId: rid(), ops: [{ op: "close", ref: "ghost" }] });
		expect(w.status).toBe(404);
		expect(w.body).toMatchObject({ error: "not_found", index: 0 });
	});

	it("needs a token and a writer role", async () => {
		const anon = await SELF.fetch("http://localhost/bot/scrum", { method: "POST", body: "{}" });
		expect(anon.status).toBe(401);
		const f = await seedFixture({ role: "viewer" });
		const res = await SELF.fetch("http://localhost/bot/scrum", {
			method: "POST",
			headers: authHeaders(f.token, f.workspace.slug),
			body: JSON.stringify({ requestId: rid(), ops: plan.slice(0, 1) }),
		});
		expect(res.status).toBe(403);
	});

	it("is the same record at /api/school/scrum", async () => {
		await write({ requestId: rid(), ops: plan.slice(0, 2) }, "/api/school/scrum");
		expect((await read()).body.pbis.map((p: Json) => p.ref)).toEqual(["p1"]);
	});

	it("updates a record brought in by the import (ideaboost_ref, Sprint <n>) instead of adding one", async () => {
		// The shape scripts/scrum-import-laminar.mjs leaves: project SCRUM, project text fields,
		// a sprint named "Sprint 14" with no school row, a story keyed by ideaboost_ref.
		const api = (method: string, path: string, body?: unknown) =>
			SELF.fetch(`http://localhost${path}`, {
				method,
				headers,
				body: body === undefined ? undefined : JSON.stringify(body),
			}).then(async (r) => ({ status: r.status, body: (await r.json()) as Json }));
		const proj = await api("POST", "/api/projects", { name: "学校のスクラム", key: "SCRUM" });
		expect(proj.status).toBe(201);
		for (const [key, label] of [
			["ideaboost_ref", "IdeaBoost ref"],
			["github_assignees", "担当（GitHub）"],
		]) {
			await env.DB.prepare(
				"INSERT INTO custom_field_definitions (id, workspace_id, project_id, key, label, type, created_at) VALUES (?, ?, ?, ?, ?, 'text', 0)"
			)
				.bind(crypto.randomUUID(), fixture.workspace.id, proj.body.id, key, label)
				.run();
		}
		const sprint = await api("POST", "/api/sprints", {
			projectId: proj.body.id,
			name: "Sprint 14",
			startDate: Date.parse("2026-12-01T00:00:00+09:00") / 1000,
			endDate: Date.parse("2026-12-15T23:59:59+09:00") / 1000,
		});
		const story = await api("POST", "/api/issues", {
			projectId: proj.body.id,
			title: "架空の取り込み済み PBI",
			type: "story",
			sprintId: sprint.body.id,
			customFields: { ideaboost_ref: "github:1943", github_assignees: "octocat", story_points: 3 },
		});
		expect(story.status).toBe(201);

		const before = await read("?sprint=14");
		expect(before.body.sprints).toEqual([
			{ number: 14, title: "Sprint 14", start: "2026-12-01", review: "2026-12-15", goal: "" },
		]);
		expect(before.body.pbis[0]).toMatchObject({
			ref: "github:1943",
			points: 3,
			assignees: ["octocat"],
		});

		const w = await write({
			requestId: rid(),
			ops: [
				{ op: "sprint", number: 14, goal: "架空の目標" },
				{ op: "pbi", ref: "github:1943", points: 5, title: "架空の取り込み済み PBI" },
				{ op: "task", ref: "github:2000", pbi: "github:1943", title: "架空のタスク", estimate: 1 },
			],
			read: { sprint: 14 },
		});
		expect(w.status).toBe(200);
		expect(w.body.results.map((r: Json) => [r.created, r.changed])).toEqual([
			[false, ["goal"]],
			[false, ["points"]],
			[true, []],
		]);
		const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM issues WHERE project_id = ?")
			.bind(proj.body.id)
			.first<{ n: number }>();
		expect(count?.n).toBe(2);
		const sprints = await env.DB.prepare("SELECT COUNT(*) AS n FROM sprints WHERE project_id = ?")
			.bind(proj.body.id)
			.first<{ n: number }>();
		expect(sprints?.n).toBe(1);
		expect(w.body.snapshot.tasks[0]).toMatchObject({
			ref: "github:2000",
			pbi: "github:1943",
			sprint: 14,
		});
		expect(w.body.snapshot.summary[0]).toMatchObject({ pbis: 1, points: 5, tasks: 1, hours: 1 });
	});

	it("clears points, estimate and assignees when told to", async () => {
		await write({ requestId: rid(), ops: plan });
		const w = await write({
			requestId: rid(),
			ops: [
				{ op: "pbi", ref: "p1", points: null, size: null },
				{ op: "task", ref: "t1", estimate: null, assignees: [] },
			],
			read: { sprint: 3 },
		});
		expect(w.body.results.map((r: Json) => r.changed)).toEqual([
			["points", "size"],
			["assignees", "estimate"],
		]);
		const s = w.body.snapshot;
		expect(s.pbis.find((p: Json) => p.ref === "p1")).toMatchObject({ points: null, size: null });
		expect(s.tasks.find((t: Json) => t.ref === "t1")).toMatchObject({
			estimate: null,
			assignees: [],
		});
		expect(s.summary[0]).toMatchObject({ points: 3, pointsUnset: 2, hours: 3.5, hoursUnset: 2 });
	});

	it("keeps 壁打ち中 apart from 着手可能", async () => {
		await write({
			requestId: rid(),
			ops: [
				plan[0],
				{ op: "pbi", ref: "a", sprint: 3, title: "架空 A", status: "壁打ち中" },
				{ op: "pbi", ref: "b", sprint: 3, title: "架空 B", status: "着手可能" },
			],
		});
		const r = await read();
		expect(r.body.pbis.map((p: Json) => [p.ref, p.status])).toEqual([
			["a", "壁打ち中"],
			["b", "着手可能"],
		]);
	});

	it("sets Laminar's assignees from logins once school_people has them", async () => {
		await read(); // creates the school tables
		await env.DB.prepare(
			"INSERT INTO school_people (workspace_id, login, user_id) VALUES (?, ?, ?)"
		)
			.bind(fixture.workspace.id, "octocat", fixture.user.id)
			.run();
		const w = await write({ requestId: rid(), ops: plan });
		expect(w.status).toBe(200);
		const rows = await env.DB.prepare(
			"SELECT ia.user_id FROM issue_assignees ia JOIN custom_field_values v ON v.issue_id = ia.issue_id WHERE v.value = 't1'"
		).all<{ user_id: string }>();
		expect(rows.results.map((r) => r.user_id)).toEqual([fixture.user.id]);
	});
});
