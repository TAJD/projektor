// The request queue for the school's sheet and the relay's door (made-up people and names only).
import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { ServiceCtx } from "../../services/types";
import { authHeaders, seedMember, seedToken, seedUser, seedWorkspace } from "../../test/helpers";
import {
	DailySheetQueue,
	handleSheetRelay,
	parseSheetResult,
	RELAY_PATH,
	requestSheet,
	SHEET_LEASE_MS,
	type SheetEnv,
	sheetButtonOn,
	sheetCell,
	sheetDateAllowed,
	sheetNames,
} from "./sheet";

function memoryStorage() {
	const m = new Map<string, unknown>();
	return {
		get: async <T>(k: string) => m.get(k) as T | undefined,
		put: async <T>(k: string, v: T) => {
			m.set(k, structuredClone(v));
		},
		delete: async (k: string) => m.delete(k),
	};
}
const NOW = Date.parse("2026-12-11T01:00:00Z"); // 10:00 JST
const SECRET = "s".repeat(40);
const NAMES = JSON.stringify([
	{ login: "test-mina", name: "架空 みな" },
	{ login: "test-sora", name: "架空 そら" },
]);
function fakeEnv(queue: DailySheetQueue, extra: Partial<SheetEnv> = {}): SheetEnv {
	const api = {
		sheetEnqueue: queue.enqueue.bind(queue),
		sheetStatus: queue.status.bind(queue),
		sheetClaim: queue.claim.bind(queue),
		sheetFinish: queue.finish.bind(queue),
	};
	return {
		DAILY_SHEET_ON: "1",
		DAILY_SHEET_RELAY_SECRET: SECRET,
		DAILY_SHEET_MEMBERS: NAMES,
		SCHOOL_DAILY_LIVE: { getByName: () => api },
		...extra,
	};
}
const relay = (e: SheetEnv, body: unknown, auth = `Bearer ${SECRET}`) =>
	handleSheetRelay(
		new Request(`https://laminar.example${RELAY_PATH}`, {
			method: "POST",
			headers: { authorization: auth },
			body: JSON.stringify(body),
		}),
		e
	);

describe("the sheet's cells and names", () => {
	it("joins lines with 、 and drops list marks", () => {
		expect(sheetCell("・一覧を作った。\n- 並び替え\n\n")).toBe("一覧を作った、並び替え");
	});
	it("reads the names in the sheet's order and drops bad entries", () => {
		const m = sheetNames(
			JSON.stringify([{ login: "Test-Mina", name: " 架空 みな " }, { login: "x y", name: "z" }, {}])
		);
		expect([...m]).toEqual([["test-mina", "架空 みな"]]);
		expect(sheetNames("not json").size).toBe(0);
	});
	it("shows the button only when switched on", () => {
		const e = {
			DAILY_SHEET_RELAY_SECRET: SECRET,
			DAILY_SHEET_MEMBERS: NAMES,
			SCHOOL_DAILY_LIVE: { getByName: () => ({}) },
		};
		expect(sheetButtonOn(e)).toBe(false);
		expect(sheetButtonOn({ ...e, DAILY_SHEET_ON: "1" })).toBe(true);
		expect(sheetButtonOn({ ...e, DAILY_SHEET_ON: "1", DAILY_SHEET_MEMBERS: undefined })).toBe(
			false
		);
	});
	it("allows today and up to 7 days back", () => {
		expect(sheetDateAllowed("2026-12-11", NOW)).toBe(true);
		expect(sheetDateAllowed("2026-12-04", NOW)).toBe(true);
		expect(sheetDateAllowed("2026-12-03", NOW)).toBe(false);
		expect(sheetDateAllowed("2026-12-12", NOW)).toBe(false);
	});
	it("keeps only the known shape of the relay's result", () => {
		const r = parseSheetResult({ ok: true, firstRow: 20, cells: ["A20", "=1"], gid: -1, x: 1 });
		expect(r).toMatchObject({ ok: true, firstRow: 20, cells: ["A20"] });
		expect(r?.gid).toBeUndefined();
		expect(parseSheetResult({ ok: "yes" })).toBeNull();
	});
});

describe("the request queue", () => {
	it("hands out the oldest request once, and one taken but never answered becomes unknown", async () => {
		let now = NOW;
		let n = 0;
		const q = new DailySheetQueue(
			memoryStorage(),
			() => now,
			() => `job-${++n}`
		);
		const row = { login: "test-mina", absent: false, yesterday: "a", today: "b", blockers: "" };
		const first = await q.enqueue("req-0001", "2026-12-11", [row], "u");
		expect(await q.enqueue("req-0001", "2026-12-11", [row], "u")).toEqual(first);
		// A newer request for the same day replaces the one not yet taken.
		await q.enqueue("req-0002", "2026-12-11", [row], "u");
		expect((await q.status({ id: "job-1" })).job?.state).toBe("superseded");
		const taken = await q.claim();
		expect(taken?.id).toBe("job-2");
		expect(await q.claim()).toBeNull();
		now += SHEET_LEASE_MS + 1;
		expect((await q.status({ date: "2026-12-11" })).job?.state).toBe("unknown");
		expect(await q.finish("job-2", { ok: true })).toBe(false);
	});
});

describe("the relay's door", () => {
	it("is 404 without the secrets, 401 with a wrong passphrase", async () => {
		const q = new DailySheetQueue(memoryStorage(), () => NOW);
		expect(
			(await relay(fakeEnv(q, { DAILY_SHEET_RELAY_SECRET: "short" }), { op: "claim" })).status
		).toBe(404);
		expect(
			(await relay(fakeEnv(q, { DAILY_SHEET_MEMBERS: undefined }), { op: "claim" })).status
		).toBe(404);
		expect((await relay(fakeEnv(q), { op: "claim" }, `Bearer ${"t".repeat(40)}`)).status).toBe(401);
		expect((await relay(fakeEnv(q), { op: "claim", extra: 1 })).status).toBe(400);
	});

	it("gives the relay the sheet's names, never logins, and takes the result back", async () => {
		const q = new DailySheetQueue(
			memoryStorage(),
			() => NOW,
			() => "job-1"
		);
		const e = fakeEnv(q);
		await q.enqueue(
			"req-0001",
			"2026-12-11",
			[
				{ login: "test-sora", absent: true, yesterday: "", today: "", blockers: "" },
				{ login: "test-gone", absent: false, yesterday: "x", today: "", blockers: "" },
			],
			"u"
		);
		const claimed = (await (await relay(e, { op: "claim" })).json()) as {
			job: { id: string; rows: Record<string, unknown>[] };
		};
		expect(claimed.job.rows).toEqual([
			{ name: "架空 そら", absent: true, yesterday: "", today: "", blockers: "" },
		]);
		const done = await relay(e, {
			op: "finish",
			id: claimed.job.id,
			result: { ok: true, tab: "DS管理簿", firstRow: 30, lastRow: 31 },
		});
		expect(await done.json()).toEqual({ ok: true, accepted: true });
		expect((await q.status({ id: "job-1" })).job?.state).toBe("done");
	});

	it("is mounted on the Worker and stays 404 until the secrets are set", async () => {
		const res = await SELF.fetch(`http://localhost${RELAY_PATH}`, { method: "POST", body: "{}" });
		expect(res.status).toBe(404);
	});
});

describe("asking from the end screen", () => {
	let wsId: string;
	let slug: string;
	let owner: { id: string; token: string };
	beforeEach(async () => {
		({ id: wsId, slug } = await seedWorkspace());
		const u = await seedUser(`owner-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(wsId, u.id, "owner");
		owner = { id: u.id, token: await seedToken(wsId, u.id) };
	});
	const call = (path: string, body: unknown) =>
		SELF.fetch(`http://localhost/api/school/daily${path}`, {
			method: "PUT",
			headers: authHeaders(owner.token, slug),
			body: JSON.stringify(body),
		});
	const ctx = (role = "owner") =>
		({ db: env.DB, workspaceId: wsId, userId: owner.id, role }) as unknown as ServiceCtx;

	it("makes the day's rows from what is saved, in the sheet's order, leaving out members without a name", async () => {
		for (const [i, id] of ["gh:test-sora", "gh:test-mina", "gh:test-ren"].entries())
			expect(
				(
					await call(`/members/${encodeURIComponent(id)}`, {
						position: i,
						callNames: [id.slice(3)],
					})
				).status
			).toBe(200);
		await call(`/entries/2026-12-11/${encodeURIComponent("gh:test-mina")}`, {
			rev: 0,
			fields: { yesterday: "・一覧を作った\n・試験を書いた", today: "並び替え" },
		});
		await call(`/entries/2026-12-11/${encodeURIComponent("gh:test-sora")}`, {
			rev: 0,
			fields: { absent: true, today: "休みの文" },
		});
		const q = new DailySheetQueue(
			memoryStorage(),
			() => NOW,
			() => "job-1"
		);
		const r = await requestSheet(
			ctx(),
			fakeEnv(q),
			{ requestId: "req-0001", date: "2026-12-11" },
			NOW
		);
		expect(r).toMatchObject({ job: { id: "job-1", state: "pending" }, skipped: 1 });
		const job = await q.claim();
		expect(job?.rows).toEqual([
			{
				login: "test-mina",
				absent: false,
				yesterday: "一覧を作った、試験を書いた",
				today: "並び替え",
				blockers: "",
			},
			{ login: "test-sora", absent: true, yesterday: "", today: "", blockers: "" },
		]);
		// Off until the relay is switched: no request, even with everything else set.
		await expect(
			requestSheet(
				ctx(),
				fakeEnv(q, { DAILY_SHEET_ON: undefined }),
				{ requestId: "req-0009", date: "2026-12-11" },
				NOW
			)
		).rejects.toThrow();
		await expect(
			requestSheet(ctx("viewer"), fakeEnv(q), { requestId: "req-0002", date: "2026-12-11" }, NOW)
		).rejects.toThrow();
		await expect(
			requestSheet(ctx(), fakeEnv(q), { requestId: "req-0003", date: "2026-11-01" }, NOW)
		).rejects.toThrow();
	});
});
