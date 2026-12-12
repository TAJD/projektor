import { describe, expect, it } from "vitest";
import {
	isSchoolDay,
	jstDate,
	jstStartUnix,
	type KnownDays,
	previousSchoolDay,
	schoolDaysIn,
	sprintDay,
	validDate,
} from "./calendar";

const known = (rows: Record<string, boolean>): KnownDays =>
	new Map(Object.entries(rows).map(([d, school]) => [d, { school, event: null }]));

describe("school calendar", () => {
	it("treats weekdays as school days unless a row says otherwise", () => {
		const k = known({ "2026-12-14": false, "2026-12-12": true });
		expect(isSchoolDay(k, "2026-12-11")).toBe(true); // Fri
		expect(isSchoolDay(k, "2026-12-13")).toBe(false); // Sun
		expect(isSchoolDay(k, "2026-12-12")).toBe(true); // Sat, marked as a school day
		expect(isSchoolDay(k, "2026-12-14")).toBe(false); // Mon, marked as a day off
	});

	it("finds the previous school day across weekends and days off", () => {
		const k = known({ "2026-12-11": false });
		expect(previousSchoolDay(k, "2026-12-14")).toBe("2026-12-10");
	});

	it("counts a sprint's days in school days", () => {
		const k = known({ "2026-12-09": false });
		const sprint = { startDate: jstStartUnix("2026-12-07"), endDate: jstStartUnix("2026-12-18") };
		expect(schoolDaysIn(k, "2026-12-07", "2026-12-18")).toHaveLength(9);
		// The start day is day 0 (planning, the last sprint's review); 1..n follow it.
		expect(sprintDay(k, sprint, "2026-12-07")).toEqual({ day: 0, total: 8 });
		expect(sprintDay(k, sprint, "2026-12-10")).toEqual({ day: 2, total: 8 });
		expect(sprintDay(k, sprint, "2026-12-18")).toEqual({ day: 8, total: 8 });
		expect(sprintDay(k, sprint, "2026-12-09")).toBeNull();
		expect(sprintDay(k, { startDate: null, endDate: null }, "2026-12-10")).toBeNull();
	});

	it("uses JST dates", () => {
		expect(jstDate(Date.parse("2026-12-11T15:30:00Z"))).toBe("2026-12-12");
		expect(validDate("2026-02-30")).toBe(false);
		expect(validDate("2026-02-28")).toBe(true);
	});
});
