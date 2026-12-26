import { afterEach, describe, expect, it, vi } from "vitest";
import {
	formatDate,
	formatDateTime,
	formatFullDate,
	formatRelative,
	formatShortDate,
} from "./date";

const TS = 1_700_000_000;

describe("lib/date", () => {
	afterEach(() => vi.useRealTimers());

	it("matches the toLocale calls it replaced", () => {
		// The browser's locale, not Node's: on a non-US host the two differ under jsdom.
		expect(formatDate(TS)).toBe(new Date(TS * 1000).toLocaleDateString(navigator.language));
		expect(formatDateTime(TS)).toBe(new Date(TS * 1000).toLocaleString(navigator.language));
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
