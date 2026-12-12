import { describe, expect, it } from "vitest";
import { putInSheet, SHEET_WAIT_MS, sheetLink } from "./sheet";

const ID = "a".repeat(30);
const clock = () => {
	let t = 0;
	return {
		now: () => t,
		sleep: async (ms: number) => {
			t += ms;
		},
	};
};

describe("管理簿へ入れる", () => {
	it("waits for the relay, then links the first row it wrote", async () => {
		const states = ["working", "done"];
		const r = await putInSheet("2026-12-11", {
			...clock(),
			post: async () => ({ job: { id: "j", state: "pending" }, skipped: 1 }),
			get: async () => {
				const state = states.shift() ?? "done";
				return {
					job: {
						id: "j",
						state,
						result:
							state === "done"
								? {
										ok: true,
										tab: "DS管理簿",
										firstRow: 30,
										lastRow: 35,
										spreadsheetId: ID,
										gid: 7,
									}
								: undefined,
					},
				};
			},
		});
		expect(r.ok).toBe(true);
		expect(r.text).toBe(
			"管理簿に入れました（DS管理簿 の 30〜35 行目）（管理簿に名前の無い 1 人は入れていません）"
		);
		expect(r.link).toBe(`https://docs.google.com/spreadsheets/d/${ID}/edit?gid=7#gid=7&range=A30`);
	});

	it("stops waiting after a while and says the request is left", async () => {
		const c = clock();
		const r = await putInSheet("2026-12-11", {
			...c,
			post: async () => ({ job: { id: "j", state: "pending" } }),
			get: async () => ({ job: { id: "j", state: "pending" } }),
		});
		expect(r.ok).toBe(false);
		expect(c.now()).toBeGreaterThanOrEqual(SHEET_WAIT_MS);
		expect(r.text).toContain("頼みを置きました");
	});

	it("shows the relay's message when it failed, and builds no link from a bad id", async () => {
		const r = await putInSheet("2026-12-11", {
			...clock(),
			post: async () => ({
				job: { id: "j", state: "failed", result: { ok: false, message: "見出しが違います" } },
			}),
			get: async () => ({ job: null }),
		});
		expect(r).toEqual({ ok: false, text: "見出しが違います" });
		expect(sheetLink({ ok: true, spreadsheetId: "../x", gid: 1, firstRow: 2 })).toBeNull();
	});
});
