/**
 * The daily's Workers AI budget per day, in neurons (same scheme and limit as the current board's daily).
 *
 * The account is on Workers Paid: past the free Workers AI allowance (10,000 neurons a day, reset at
 * 00:00 UTC) calls are billed instead of failing. So every call reserves its estimate first and is
 * refused when the day's total would pass the limit; afterwards it is settled with the real neurons.
 * A failure whose cost is unknown keeps the estimate (never counts less than was used).
 * One object for the whole deployment (SCHOOL_AI_BUDGET_NAME); an object handles one call at a time,
 * so presses at the same moment cannot reserve past the limit.
 */
export const SCHOOL_AI_BUDGET_NAME = "school-daily-ai";
/** The current board lets its daily use up to 4,000 of the 8,000 neurons it keeps for itself. */
export const SCHOOL_AI_DAILY_NEURONS = 4000;

type Usage = { day: string; used: number };
export interface BudgetStorage {
	get<T>(key: string): Promise<T | undefined>;
	put<T>(key: string, value: T): Promise<void>;
}
const valid = (n: unknown): n is number =>
	typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1_000_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class AiBudgetStore {
	constructor(
		private storage: BudgetStorage,
		private limit = SCHOOL_AI_DAILY_NEURONS
	) {}
	private async usage(day: string): Promise<Usage> {
		const saved = await this.storage.get<Usage>("usage");
		return saved?.day === day ? saved : { day, used: 0 };
	}
	/** Reserve the estimate. False (nothing reserved) when the day's total would pass the limit. */
	async reserve(day: string, estimate: number): Promise<{ ok: boolean; used: number | null }> {
		if (!DAY.test(day) || !valid(estimate)) return { ok: false, used: null };
		const usage = await this.usage(day);
		if (usage.used + estimate > this.limit) return { ok: false, used: usage.used };
		usage.used += estimate;
		await this.storage.put("usage", usage);
		return { ok: true, used: usage.used };
	}
	/** Settle with the real neurons. A settle after the day changed is not carried into the new day. */
	async settle(day: string, estimate: number, actual: number): Promise<void> {
		if (!DAY.test(day) || !valid(estimate) || !valid(actual)) return;
		const usage = await this.storage.get<Usage>("usage");
		if (usage?.day !== day) return;
		usage.used = Math.max(0, usage.used - estimate + actual);
		await this.storage.put("usage", usage);
	}
}
