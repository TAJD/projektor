import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { assigneeInitials } from "../islands/board-utils";
import {
	formatDate,
	formatDateTime,
	formatFullDate,
	formatRelative,
	formatShortDate,
} from "../lib/date";
import { localeLower, localeUpper } from "../utils/locale-text";
import { setLocale } from "./client";
import { resetLocalesForTests } from "./locales";
import { resetI18nForTests } from "./runtime";

const TS = 1_700_000_000;
let languageSpy: MockInstance;

beforeEach(async () => {
	languageSpy = vi.spyOn(navigator, "language", "get").mockReturnValue("en-US");
	resetLocalesForTests();
	resetI18nForTests();
	await setLocale("tr");
});

afterEach(() => {
	vi.useRealTimers();
	languageSpy.mockRestore();
	resetLocalesForTests();
	resetI18nForTests();
});

describe("locale-aware date and relative time", () => {
	it("formats dates with the selected locale", () => {
		expect(formatDate(TS, { month: "short", day: "numeric", year: "numeric" })).toBe(
			new Date(TS * 1000).toLocaleDateString("tr", {
				month: "short",
				day: "numeric",
				year: "numeric",
			})
		);
		expect(formatDateTime(TS, { dateStyle: "medium" })).toBe(
			new Date(TS * 1000).toLocaleString("tr", { dateStyle: "medium" })
		);
	});

	it("keeps day-only ISO dates on the same calendar day in UTC and localizes them", () => {
		expect(formatShortDate("2026-03-01")).toBe(
			new Date("2026-03-01T00:00:00Z").toLocaleDateString("tr", {
				month: "short",
				day: "numeric",
				timeZone: "UTC",
			})
		);
		expect(formatFullDate("2026-03-01")).toBe(
			new Date("2026-03-01T00:00:00Z").toLocaleDateString("tr", {
				month: "short",
				day: "numeric",
				year: "numeric",
				timeZone: "UTC",
			})
		);
		expect(formatShortDate("not-a-date")).toBe("not-a-date");
	});

	it("uses Turkish relative wording", () => {
		vi.useFakeTimers();
		vi.setSystemTime(TS * 1000);
		expect(formatRelative(TS - 30)).toBe("az önce");
		expect(formatRelative(TS - 180)).toBe("3 dakika önce");
		expect(formatRelative(TS - 60)).toBe("1 dakika önce");
		expect(formatRelative(TS - 2 * 86400)).toBe("2 gün önce");
	});

	it("keeps the existing English output", async () => {
		await setLocale("en");
		vi.useFakeTimers();
		vi.setSystemTime(TS * 1000);
		expect(formatRelative(TS - 180)).toBe("3m ago");
		expect(formatShortDate("2026-03-01")).toBe("Mar 1");
		expect(formatFullDate("2026-03-01")).toBe("Mar 1, 2026");
	});

	it("uses the browser's regional English locale for timestamps", async () => {
		await setLocale("en");
		languageSpy.mockReturnValue("en-GB");
		const dateOptions = { dateStyle: "short" } as const;
		const dateTimeOptions = { dateStyle: "short", timeStyle: "medium" } as const;

		expect(formatDate(TS, dateOptions)).toBe(
			new Date(TS * 1000).toLocaleDateString("en-GB", dateOptions)
		);
		expect(formatDateTime(TS, dateTimeOptions)).toBe(
			new Date(TS * 1000).toLocaleString("en-GB", dateTimeOptions)
		);
		expect(formatDateTime(TS, dateTimeOptions)).not.toBe(
			new Date(TS * 1000).toLocaleString("en-US", dateTimeOptions)
		);
	});

	it("uses the selected language when the browser language differs", async () => {
		await setLocale("en");
		languageSpy.mockReturnValue("de-DE");
		const options = { dateStyle: "short" } as const;

		expect(formatDateTime(TS, options)).toBe(new Date(TS * 1000).toLocaleString("en", options));
	});

	it("keeps the browser region when it matches the selected non-English language", async () => {
		languageSpy.mockReturnValue("tr-TR");
		const options = { dateStyle: "short" } as const;

		expect(formatDateTime(TS, options)).toBe(new Date(TS * 1000).toLocaleString("tr-TR", options));
	});
});

describe("locale-aware text casing", () => {
	it("uses Turkish casing for i/İ and ı/I", async () => {
		expect(localeUpper("i")).toBe("İ");
		expect(localeLower("I")).toBe("ı");
		expect(localeUpper("ı")).toBe("I");
		expect(localeLower("İ")).toBe("i");
		expect(assigneeInitials("ilker ışık")).toBe("İI");
	});

	it("uses English casing when English is active", async () => {
		await setLocale("en");
		expect(localeUpper("i")).toBe("I");
		expect(localeLower("I")).toBe("i");
		expect(assigneeInitials("ilker ışık")).toBe("II");
	});
});
