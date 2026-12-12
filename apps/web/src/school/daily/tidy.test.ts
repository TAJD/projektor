import { describe, expect, it } from "vitest";
import { activityText, addItems, createTidy, TIDY_MIN_GAP_MS, TIDY_QUIET_MS } from "./tidy";

// Made-up speech only.
function clock() {
	let t = 0;
	const timers: { at: number; fn: () => void; id: number }[] = [];
	let id = 0;
	return {
		now: () => t,
		setTimer: (fn: () => void, ms: number) => {
			timers.push({ at: t + ms, fn, id: ++id });
			return id;
		},
		clearTimer: (x: unknown) => {
			const i = timers.findIndex((tm) => tm.id === x);
			if (i >= 0) timers.splice(i, 1);
		},
		async advance(ms: number) {
			t += ms;
			for (;;) {
				const due = timers.filter((tm) => tm.at <= t).sort((a, b) => a.at - b.at)[0];
				if (!due) break;
				timers.splice(timers.indexOf(due), 1);
				due.fn();
				await Promise.resolve();
				await Promise.resolve();
			}
		},
	};
}

describe("tidy", () => {
	it("waits for a pause, then sends the whole turn", async () => {
		const c = clock();
		const sent: string[] = [];
		const tidy = createTidy({ run: async (_k, t) => void sent.push(t), fail: () => {}, ...c });
		tidy.add("a", "昨日は一覧を作りました");
		await c.advance(TIDY_QUIET_MS - 1);
		tidy.add("a", "今日はテストを書きます");
		await c.advance(TIDY_QUIET_MS - 1);
		expect(sent).toEqual([]);
		await c.advance(1);
		expect(sent).toEqual(["昨日は一覧を作りました\n今日はテストを書きます"]);
	});

	it("keeps a gap between tidies of the same turn, and finishes at once on leaving", async () => {
		const c = clock();
		const sent: string[] = [];
		const tidy = createTidy({ run: async (_k, t) => void sent.push(t), fail: () => {}, ...c });
		tidy.add("a", "一");
		await c.advance(TIDY_QUIET_MS);
		tidy.add("a", "二");
		await c.advance(TIDY_QUIET_MS);
		expect(sent).toHaveLength(1);
		await c.advance(TIDY_MIN_GAP_MS - TIDY_QUIET_MS);
		expect(sent).toEqual(["一", "一\n二"]);
		tidy.add("a", "三");
		tidy.finish("a");
		await c.advance(0);
		expect(sent.at(-1)).toBe("一\n二\n三");
		tidy.finish("a");
		await c.advance(TIDY_MIN_GAP_MS);
		expect(sent).toHaveLength(3);
	});

	it("falls back to the raw lines once the AI fails", async () => {
		const c = clock();
		const raw: [string, string[]][] = [];
		const tidy = createTidy({
			run: async () => {
				throw new Error("ai_daily_limit");
			},
			fail: (k, lines) => void raw.push([k, lines]),
			...c,
		});
		tidy.add("a", "一");
		await c.advance(TIDY_QUIET_MS);
		expect(tidy.failed).toBe(true);
		expect(raw).toEqual([["a", ["一"]]]);
		tidy.add("b", "二");
		expect(raw.at(-1)).toEqual(["b", ["二"]]);
	});

	it("writes the trace for the AI and adds only new memo items", () => {
		expect(
			activityText(
				[{ ref: "PBL-3", title: "予約 API", change: "status:in_review" }],
				[{ ref: "PBL-4", title: "エラー表示", status: "in_progress" }]
			)
		).toBe("PBL-3 予約 API: status:in_review\n担当: PBL-4 エラー表示（in_progress）");
		expect(addItems("資料を金曜までに出す", ["資料を金曜までに出す", "教室は 3 階"])).toBe(
			"資料を金曜までに出す\n教室は 3 階"
		);
		expect(addItems("", ["一"])).toBe("一");
		expect(addItems("一", [])).toBe("一");
	});
});
