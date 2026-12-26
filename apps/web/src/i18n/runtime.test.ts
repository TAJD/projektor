import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLocale } from "./client";
import {
	getLocales,
	getProductLocales,
	LOCALE_STORAGE_KEY,
	registerLocale,
	resetLocalesForTests,
} from "./locales";
import type { MessageKey } from "./messages/en";
import { formatNumber, readStoredLocale, resetI18nForTests, t, translateInLocale } from "./runtime";

const ESPERANTO = "eo";

function registerTestLocale(messages: Record<string, string>) {
	registerLocale({
		code: ESPERANTO,
		label: "Esperanto",
		load: () => messages,
	});
}

beforeEach(() => {
	localStorage.clear();
	document.body.innerHTML = "";
	document.documentElement.removeAttribute("lang");
	document.documentElement.removeAttribute("dir");
	document.documentElement.removeAttribute("data-locale");
	resetLocalesForTests();
	resetI18nForTests();
});

afterEach(() => {
	resetLocalesForTests();
	resetI18nForTests();
});

describe("runtime locale selection", () => {
	it("loads a locale added only through the registry, with no component changes", async () => {
		registerTestLocale({ "common.save": "Konservi" });
		expect(getProductLocales().some((locale) => locale.code === ESPERANTO)).toBe(false);
		expect(getLocales().some((locale) => locale.code === ESPERANTO)).toBe(true);

		expect(await setLocale(ESPERANTO)).toBe(true);
		expect(t("common.save")).toBe("Konservi");
		expect(document.documentElement.lang).toBe(ESPERANTO);
		expect(document.documentElement.getAttribute("data-locale")).toBe(ESPERANTO);
		expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe(ESPERANTO);
	});

	it("falls back to English for missing messages and malformed translations", async () => {
		registerTestLocale({
			"common.save": "{broken",
			"common.cancel": "Nuligi {missing}",
		});
		await setLocale(ESPERANTO);
		expect(t("common.save")).toBe("Save");
		expect(t("common.cancel")).toBe("Nuligi ");
		expect(t("common.delete")).toBe("Delete");
	});

	it("never shows a raw key for an unknown message key", () => {
		expect(t("does.not.exist" as MessageKey)).toBe("");
	});

	it("rejects unsupported locale choices and ignores unsupported stored values", async () => {
		expect(readStoredLocale()).toBe("en");
		localStorage.setItem(LOCALE_STORAGE_KEY, "not-a-locale");
		expect(readStoredLocale()).toBe("en");
		expect(await setLocale("not-a-locale")).toBe(false);
		expect(document.documentElement.lang).not.toBe("not-a-locale");
	});

	it("persists the preference and restores English on request", async () => {
		expect(await setLocale("tr")).toBe(true);
		expect(readStoredLocale()).toBe("tr");
		expect(document.documentElement.lang).toBe("tr");
		expect(t("common.save")).toBe("Kaydet");

		expect(await setLocale("en")).toBe(true);
		expect(readStoredLocale()).toBe("en");
		expect(document.documentElement.lang).toBe("en");
		expect(t("common.save")).toBe("Save");
	});

	it("applies the active catalog to static data-i18n markup without touching user content", async () => {
		document.body.innerHTML = `
			<span data-i18n="common.save">Save</span>
			<button aria-label="Close" data-i18n-attr="aria-label:common.close"></button>
			<p data-i18n="not.a.real.key">Keep this</p>
			<p>User content</p>
		`;
		await setLocale("tr");
		expect(document.querySelector("[data-i18n='common.save']")?.textContent).toBe("Kaydet");
		expect(document.querySelector("button")?.getAttribute("aria-label")).toBe("Kapat");
		expect(document.querySelector("[data-i18n='not.a.real.key']")?.textContent).toBe("Keep this");
		expect(document.querySelectorAll("p")[1]?.textContent).toBe("User content");
	});
});

describe("locale-aware plural and number messages", () => {
	it("uses English plural forms and grouping", async () => {
		expect(await setLocale("en")).toBe(true);
		expect(t("shared.issueCount", { count: 1 })).toBe("1 issue");
		expect(t("shared.issueCount", { count: 2 })).toBe("2 issues");
		expect(formatNumber(1250)).toBe("1,250");
	});

	it("uses Turkish plural wording and thousands separator", async () => {
		expect(await setLocale("tr")).toBe(true);
		expect(t("shared.issueCount", { count: 1 })).toBe("1 iş");
		expect(t("shared.issueCount", { count: 2 })).toBe("2 iş");
		expect(t("shared.issueCount", { count: 1250 })).toBe("1.250 iş");
		expect(formatNumber(1250)).toBe("1.250");
	});
});

describe("English fallback uses English plural rules", () => {
	it("selects English plural branches for a missing catalog", async () => {
		registerLocale({ code: "ja", label: "日本語", load: () => ({}) });
		expect(await setLocale("ja")).toBe(true);

		expect(t("shared.issueCount", { count: 0 })).toBe("0 issues");
		expect(t("shared.issueCount", { count: 1 })).toBe("1 issue");
		expect(t("shared.issueCount", { count: 2 })).toBe("2 issues");
		expect(translateInLocale("ja", "shared.issueCount", { count: 0 })).toBe("0 issues");
		expect(translateInLocale("ja", "shared.issueCount", { count: 1 })).toBe("1 issue");
		expect(translateInLocale("ja", "shared.issueCount", { count: 2 })).toBe("2 issues");
	});

	it("selects English plural branches for a malformed translation", async () => {
		registerLocale({
			code: "fr",
			label: "Français",
			load: () => ({
				"shared.issueCount": "{count, plural, one {# problème}}",
			}),
		});
		expect(await setLocale("fr")).toBe(true);

		expect(t("shared.issueCount", { count: 0 })).toBe("0 issues");
		expect(t("shared.issueCount", { count: 1 })).toBe("1 issue");
		expect(t("shared.issueCount", { count: 2 })).toBe("2 issues");
		expect(translateInLocale("fr", "shared.issueCount", { count: 1 })).toBe("1 issue");
	});

	it("formats fallback numbers for the active locale, not the template locale", async () => {
		registerLocale({ code: "fr", label: "Français", load: () => ({}) });
		expect(await setLocale("fr")).toBe(true);

		const expected = `${new Intl.NumberFormat("fr").format(1250)} issues`;
		expect(t("shared.issueCount", { count: 1250 })).toBe(expected);
		expect(translateInLocale("fr", "shared.issueCount", { count: 1250 })).toBe(expected);
	});
});
