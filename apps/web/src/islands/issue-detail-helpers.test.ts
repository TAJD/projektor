import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLocale } from "../i18n/client";
import { resetLocalesForTests } from "../i18n/locales";
import { resetI18nForTests } from "../i18n/runtime";
import { formatBytes } from "./issue-detail-helpers";

beforeEach(async () => {
	localStorage.clear();
	resetLocalesForTests();
	resetI18nForTests();
	await setLocale("en");
});

afterEach(() => {
	localStorage.clear();
	resetLocalesForTests();
	resetI18nForTests();
});

describe("formatBytes", () => {
	it("preserves the unit thresholds and one-decimal precision in English", () => {
		expect(formatBytes(1023)).toBe("1023 B");
		expect(formatBytes(1024)).toBe("1.0 KB");
		expect(formatBytes(1536)).toBe("1.5 KB");
		expect(formatBytes(2 * 1024 * 1024)).toBe("2.0 MB");
	});

	it("uses the Turkish decimal separator without changing the units", async () => {
		await setLocale("tr");
		expect(formatBytes(1023)).toBe("1023 B");
		expect(formatBytes(1024)).toBe("1,0 KB");
		expect(formatBytes(1536)).toBe("1,5 KB");
		expect(formatBytes(2 * 1024 * 1024)).toBe("2,0 MB");
	});
});
