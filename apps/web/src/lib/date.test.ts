import { afterEach, describe, expect, it, vi } from "vitest";
import { activateLocale, resetI18nForTests } from "../i18n/runtime";
import {
	formatDate,
	formatDateTime,
	formatFullDate,
	formatRelative,
	formatShortDate,
} from "./date";

const TS = 1_700_000_000;

describe("lib/date", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		resetI18nForTests();
	});

	it("matches the toLocale calls it replaced", () => {
		// The browser's locale, not Node's: on a non-US host the two differ under jsdom.
		expect(formatDate(TS)).toBe(new Date(TS * 1000).toLocaleDateString(navigator.language));
		expect(formatDateTime(TS)).toBe(new Date(TS * 1000).toLocaleString(navigator.language));
	});

	it("builds one formatter however many dates are shown", () => {
		const Real = Intl.DateTimeFormat;
		const built = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (...args) {
			return new Real(...args);
		});
		const perDate = vi.spyOn(Date.prototype, "toLocaleDateString");
		const options = { month: "long", day: "numeric" } as const;
		for (let day = 0; day < 20; day++) formatDate(TS + day * 86400, options);
		expect(built).toHaveBeenCalledTimes(1);
		expect(perDate).not.toHaveBeenCalled();
	});

	it("keeps each locale and set of options apart", () => {
		const long = { dateStyle: "long", timeZone: "UTC" } as const;
		const short = { dateStyle: "short", timeZone: "UTC" } as const;
		for (let round = 0; round < 2; round++) {
			expect(formatDate(TS, "en-US", long)).toBe("November 14, 2023");
			expect(formatDate(TS, "tr", long)).toBe("14 Kasım 2023");
			expect(formatDate(TS, "en-US", short)).toBe("11/14/23");
			expect(formatDateTime(TS, long, "tr")).toBe("14 Kasım 2023");
			expect(formatDateTime(TS, undefined, "tr")).toBe(new Date(TS * 1000).toLocaleString("tr"));
		}
	});

	it("follows a language change", () => {
		const english = [formatShortDate("2026-03-01"), formatFullDate("2026-03-01")];
		activateLocale("tr", {});
		expect([formatShortDate("2026-03-01"), formatFullDate("2026-03-01")]).toEqual([
			"1 Mar",
			"1 Mar 2026",
		]);
		resetI18nForTests();
		expect([formatShortDate("2026-03-01"), formatFullDate("2026-03-01")]).toEqual(english);
	});

	it("doesn't throw on a date that isn't one", () => {
		expect(formatDate(Number.NaN)).toBe("Invalid Date");
		expect(formatDateTime(Number.NaN)).toBe("Invalid Date");
	});

	it("formats ISO days in UTC and leaves anything else alone", () => {
		expect(formatShortDate("2026-03-01")).toBe("Mar 1");
		expect(formatFullDate("2026-03-01")).toBe("Mar 1, 2026");
		expect(formatShortDate("soon")).toBe("soon");
	});

	it("is relative for a week, then a date", () => {
		vi.useFakeTimers();
		vi.setSystemTime(TS * 1000);
		expect(formatRelative(TS - 30)).toBe("just now");
		expect(formatRelative(TS - 120)).toBe("2m ago");
		expect(formatRelative(TS - 2 * 86400)).toBe("2d ago");
		expect(formatRelative(TS - 8 * 86400)).toBe(formatDate(TS - 8 * 86400));
	});
});
