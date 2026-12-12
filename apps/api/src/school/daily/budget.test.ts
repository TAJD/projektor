import { describe, expect, it } from "vitest";
import { AiBudgetStore, type BudgetStorage, SCHOOL_AI_DAILY_NEURONS } from "./budget";

function memory(): BudgetStorage {
	const m = new Map<string, unknown>();
	return {
		get: async <T>(k: string) => m.get(k) as T | undefined,
		put: async <T>(k: string, v: T) => {
			m.set(k, v);
		},
	};
}

describe("AI budget", () => {
	it("keeps the current board's daily limit", () => {
		expect(SCHOOL_AI_DAILY_NEURONS).toBe(4000);
	});

	it("reserves until the day's limit, then refuses", async () => {
		const b = new AiBudgetStore(memory(), 100);
		expect(await b.reserve("2026-12-14", 60)).toEqual({ ok: true, used: 60 });
		expect(await b.reserve("2026-12-14", 50)).toEqual({ ok: false, used: 60 });
		expect(await b.reserve("2026-12-14", 40)).toEqual({ ok: true, used: 100 });
	});

	it("settles with the real neurons and starts again on a new day", async () => {
		const b = new AiBudgetStore(memory(), 100);
		await b.reserve("2026-12-14", 80);
		await b.settle("2026-12-14", 80, 30);
		expect(await b.reserve("2026-12-14", 70)).toEqual({ ok: true, used: 100 });
		await b.settle("2026-12-13", 70, 0);
		expect(await b.reserve("2026-12-15", 100)).toEqual({ ok: true, used: 100 });
		await b.settle("2026-12-14", 100, 0);
		expect(await b.reserve("2026-12-15", 1)).toEqual({ ok: false, used: 100 });
	});

	it("refuses bad days and amounts", async () => {
		const b = new AiBudgetStore(memory());
		expect((await b.reserve("12/14", 1)).ok).toBe(false);
		expect((await b.reserve("2026-12-14", -1)).ok).toBe(false);
		expect((await b.reserve("2026-12-14", Number.NaN)).ok).toBe(false);
	});
});
