// School-day arithmetic for the daily. A date with a row in school_days is a school day
// when school = 1; a date with no row falls back to "weekdays are school days" (never
// claim a day off we don't know about). Pure functions, shared by the service and tests.

const DAY_MS = 86_400_000;
const JST_MS = 9 * 3_600_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type KnownDays = ReadonlyMap<string, { school: boolean; event: string | null }>;

export function validDate(value: unknown): value is string {
	if (typeof value !== "string" || !DATE.test(value)) return false;
	const t = Date.parse(`${value}T00:00:00Z`);
	return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value;
}

/** The JST calendar date of a moment (ms since epoch). */
export function jstDate(ms: number): string {
	return new Date(ms + JST_MS).toISOString().slice(0, 10);
}

/** The JST date of a unix-seconds timestamp (sprint start/end dates are stored that way). */
export function jstDateOfUnix(seconds: number): string {
	return jstDate(seconds * 1000);
}

/** Unix seconds at 00:00 JST of a date. */
export function jstStartUnix(date: string): number {
	return Math.floor((Date.parse(`${date}T00:00:00Z`) - JST_MS) / 1000);
}

export function addDays(date: string, n: number): string {
	return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

export function isSchoolDay(known: KnownDays, date: string): boolean {
	const row = known.get(date);
	if (row) return row.school;
	const w = new Date(`${date}T00:00:00Z`).getUTCDay();
	return w !== 0 && w !== 6;
}

/** The nearest school day strictly before `date`, looking back at most 60 days. */
export function previousSchoolDay(known: KnownDays, date: string): string | null {
	let d = date;
	for (let i = 0; i < 60; i++) {
		d = addDays(d, -1);
		if (isSchoolDay(known, d)) return d;
	}
	return null;
}

/** School days in [from, to], both inclusive, in order. Capped at 200 days of span. */
export function schoolDaysIn(known: KnownDays, from: string, to: string): string[] {
	const out: string[] = [];
	let d = from;
	for (let i = 0; i < 200 && d <= to; i++, d = addDays(d, 1))
		if (isSchoolDay(known, d)) out.push(d);
	return out;
}

/**
 * Where `date` falls in a sprint, counted in school days: day N of M. The start (planning) day
 * is day 0, the same day as the last sprint's review; the school days after it up to the end
 * are 1..M. The Sprint page's burndown counts the same way (apps/api/src/school/scrum/flow.ts).
 * Null when the sprint has no dates or `date` is not a school day inside it.
 */
export function sprintDay(
	known: KnownDays,
	sprint: { startDate: number | null; endDate: number | null },
	date: string
): { day: number; total: number } | null {
	if (sprint.startDate == null || sprint.endDate == null) return null;
	const start = jstDateOfUnix(sprint.startDate);
	const days = schoolDaysIn(known, addDays(start, 1), jstDateOfUnix(sprint.endDate));
	if (date === start) return { day: 0, total: days.length };
	const i = days.indexOf(date);
	return i < 0 ? null : { day: i + 1, total: days.length };
}
