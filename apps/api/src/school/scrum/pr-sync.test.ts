// The PR trail filled in by the cron. Contracts kept: the link rules follow the board's
// (ideaboost-whiteboard web/work-guess.js, ADR 029) — numbers in the body / branch, one step of
// stacked PRs, the author's only PBI in progress — colours (#334155) are not numbers, other
// repositories' #n are their own issues; the bot's link (or its "none") always wins over a
// guess; a private repository is reported as unreadable; PRs linked to nothing are listed by
// author. Fictional people and PRs only.
import { env, SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedDefaultCustomFields } from "../../services/custom-fields";
import { seedDefaultTaskStatuses } from "../../services/task-statuses";
import { seedDefaultTaskTypes } from "../../services/task-types";
import { authHeaders, seedFixture } from "../../test/helpers";
import { addDays, jstDate } from "../daily/calendar";
import { seedSchoolDefaults } from "../seed";
import { type GuessItem, guessWork, type SyncedPr, syncSchoolPrs, workRefs } from "./pr-sync";

// biome-ignore lint/suspicious/noExplicitAny: response bodies are checked field by field
type Json = any;
const IB = "engineer-first/idea-boost";

describe("workRefs", () => {
	it("reads idea-boost numbers from the body and branch, not colours or the PR itself", () => {
		expect(
			workRefs(IB, { number: 9, body: "Closes #12, 色 #334155、#9 自身", branch: "feat/34-x" })
		).toEqual([
			{ number: 12, from: "body" },
			{ number: 34, from: "branch" },
		]);
	});
	it("takes another repository's #n as its own, but follows links to idea-boost", () => {
		expect(
			workRefs("junhat6/laminar", {
				number: 3,
				body: "#5 と https://github.com/engineer-first/idea-boost/issues/77",
				branch: "fix/5",
			})
		).toEqual([{ number: 77, from: "body" }]);
	});
});

describe("guessWork", () => {
	const item = (o: Partial<GuessItem> & { issueId: string }): GuessItem => ({
		github: null,
		kind: "pbi",
		parent: null,
		status: "作業中",
		assignees: [],
		sprint: 4,
		...o,
	});
	const pr = (o: Partial<SyncedPr> & { number: number }): SyncedPr => ({
		repo: IB,
		state: "open",
		author: null,
		openedAt: "2026-12-10",
		closedAt: null,
		refs: [],
		...o,
	});
	const items = [
		item({ issueId: "P1", github: 12, assignees: ["alpha"] }),
		item({ issueId: "T1", github: 13, kind: "task", parent: "P1" }),
		item({ issueId: "P2", assignees: ["beta"] }),
		item({ issueId: "P3", assignees: ["beta"], status: "完了" }),
	];
	const sprint = { number: 4, start: "2026-12-09", review: "2026-12-17" };
	it("follows the board's order: numbers, then a stacked PR, then the author's only PBI", () => {
		const g = guessWork(
			[
				pr({ number: 1, refs: [{ number: 13, from: "branch" }] }),
				pr({ number: 2, refs: [{ number: 1, from: "body" }] }),
				pr({ number: 3, author: "beta" }),
				pr({
					number: 4,
					author: "alpha",
					state: "merged",
					openedAt: "2026-11-01",
					closedAt: "2026-11-02",
				}),
				pr({ number: 5, author: "gamma" }),
			],
			items,
			sprint
		);
		expect(Object.fromEntries(g)).toEqual({
			[`${IB}#1`]: { issueId: "T1", reason: "branch" },
			[`${IB}#2`]: { issueId: "T1", reason: "chain" },
			[`${IB}#3`]: { issueId: "P2", reason: "assignee" },
		});
	});
	it("guesses nothing from the author when they have two PBIs in progress", () => {
		const two = [...items, item({ issueId: "P4", assignees: ["beta"] })];
		expect(guessWork([pr({ number: 3, author: "beta" })], two, sprint).size).toBe(0);
	});
});

describe("syncSchoolPrs", () => {
	let headers: Record<string, string>;
	let workspaceId = "";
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
	const write = async (body: unknown) =>
		(
			await SELF.fetch("http://localhost/bot/scrum", {
				method: "POST",
				headers,
				body: JSON.stringify(body),
			})
		).json() as Promise<Json>;
	const get = async (path: string) =>
		(await SELF.fetch(`http://localhost${path}`, { headers })).json() as Promise<Json>;

	const today = jstDate(Date.now());
	const gh = (number: number, login: string, o: Record<string, unknown> = {}) => ({
		number,
		state: "open",
		title: `架空の PR ${number}`,
		body: null,
		user: { login, type: "User" },
		head: { ref: `work-${number}` },
		created_at: new Date().toISOString(),
		closed_at: null,
		merged_at: null,
		...o,
	});
	const fake = (pages: Record<string, unknown[] | number>) => {
		const calls: string[] = [];
		const f = async (url: string, init: RequestInit) => {
			const repo = /repos\/([^/]+\/[^/]+)\/pulls/.exec(url)?.[1] ?? "";
			calls.push(`${repo} ${(init.headers as Record<string, string>)["if-none-match"] ?? ""}`);
			const v = pages[repo] ?? [];
			if (typeof v === "number") return new Response("{}", { status: v });
			if ((init.headers as Record<string, string>)["if-none-match"] === `"${repo}"`)
				return new Response(null, { status: 304 });
			return new Response(JSON.stringify(url.includes("page=1") ? v : []), {
				headers: { etag: `"${repo}"` },
			});
		};
		return { f, calls };
	};

	it("reads every repository, links what it can, lists the rest by author, and lets the bot win", async () => {
		await write({
			requestId: `prs-${Date.now()}`,
			ops: [
				{ op: "sprint", number: 4, start: addDays(today, -2), review: addDays(today, 5) },
				{
					op: "pbi",
					ref: "github:12",
					sprint: 4,
					title: "架空の PBI",
					status: "作業中",
					assignees: ["alpha"],
				},
				{ op: "pbi", ref: "empty", sprint: 4, title: "跡のない PBI" },
			],
		});
		const { f, calls } = fake({
			[IB]: [
				gh(101, "Alpha", { body: "Closes #12" }),
				gh(102, "gamma"),
				gh(103, "dependabot", { user: { login: "dependabot[bot]", type: "Bot" } }),
			],
			"junhat6/laminar": [gh(7, "alpha", { state: "closed", merged_at: new Date().toISOString() })],
			"engineer-first/kobe-student-hack-2027": 404,
			"junhat6/kobe-student-hub": 403,
		});
		const [r] = (await syncSchoolPrs(env.DB, { fetch: f, force: true })).filter(
			(x) => x.workspaceId === workspaceId
		);
		expect(r.repos.find((x) => x.repo === "engineer-first/kobe-student-hack-2027")?.status).toBe(
			"unreadable"
		);
		// Refused by the rate limit: the code is kept so the reason can be read in D1.
		expect(r.repos.find((x) => x.repo === "junhat6/kobe-student-hub")?.status).toBe(
			"limited 403 left=?"
		);
		expect(r).toMatchObject({ prs: 3, linked: 2, unlinked: 1 });

		const flow = await get("/api/school/scrum/flow");
		const pbi = flow.pbis.find((p: Json) => p.ref === "github:12");
		expect(pbi.prs).toEqual({ open: 1, merged: 1, closed: 0 });
		expect(flow.pbis.find((p: Json) => p.ref === "empty")).toMatchObject({
			tasks: 0,
			prs: { open: 0, merged: 0, closed: 0 },
		});
		expect(flow.loose).toEqual([
			{ login: "gamma", repo: IB, number: 102, state: "open", title: "架空の PR 102" },
		]);

		// The bot says #101 is for nothing: that holds through the next run.
		await write({
			requestId: `prs-bot-${Date.now()}`,
			ops: [{ op: "pr", repo: IB, number: 101, state: "open", refs: [] }],
		});
		await syncSchoolPrs(env.DB, { fetch: f, force: true });
		const after = await get("/api/school/scrum/flow");
		expect(after.pbis.find((p: Json) => p.ref === "github:12").prs).toEqual({
			open: 0,
			merged: 1,
			closed: 0,
		});
		expect(after.loose.map((l: Json) => l.number)).toEqual([101, 102]);
		// The second run asks with the ETag it was given.
		expect(calls).toContain(`${IB} "${IB}"`);
	});

	it("takes the mini's push like the cron's read, and a refused cron does not undo it", async () => {
		await write({
			requestId: `push-${Date.now()}`,
			ops: [
				{ op: "sprint", number: 4, start: addDays(today, -2), review: addDays(today, 5) },
				{
					op: "pbi",
					ref: "github:12",
					sprint: 4,
					title: "架空の PBI",
					status: "作業中",
					assignees: ["alpha"],
				},
			],
		});
		const pushed = await SELF.fetch("http://localhost/bot/scrum/prs", {
			method: "POST",
			headers,
			body: JSON.stringify({
				repos: [
					{ repo: IB, prs: [gh(201, "alpha", { body: "#12" }), gh(202, "gamma")] },
					{ repo: "engineer-first/kobe-student-hack-2027", prs: [gh(3, "delta")] },
				],
			}),
		});
		expect(pushed.status).toBe(200);
		const body = (await pushed.json()) as Json;
		expect(body.repos).toEqual([
			{ repo: "engineer-first/idea-boost", prs: 2, linked: 1, unlinked: 1 },
			{ repo: "engineer-first/kobe-student-hack-2027", prs: 1, linked: 0, unlinked: 1 },
		]);
		// The cron is refused for both: their PRs and "pushed" stay; the same PR read again is one row.
		const { f } = fake({ [IB]: 403, "engineer-first/kobe-student-hack-2027": 404 });
		const [r] = (await syncSchoolPrs(env.DB, { fetch: f, force: true })).filter(
			(x) => x.workspaceId === workspaceId
		);
		expect(r.repos.find((x) => x.repo === IB)?.status).toMatch(/^limited 403/);
		const row = await env.DB.prepare(
			"SELECT status FROM school_pr_repos WHERE workspace_id = ? AND repo = ?"
		)
			.bind(workspaceId, IB)
			.first<{ status: string }>();
		expect(row?.status).toMatch(/^pushed /);
		expect(r).toMatchObject({ prs: 3, linked: 1 });
		const again = await SELF.fetch("http://localhost/bot/scrum/prs", {
			method: "POST",
			headers,
			body: JSON.stringify({ repos: [{ repo: IB, prs: [gh(201, "alpha", { body: "#12" })] }] }),
		});
		expect(((await again.json()) as Json).prs).toBe(3);
	});
});
