import { afterEach, describe, expect, test } from "vitest";
import { activateLocale, resetI18nForTests } from "../i18n/runtime";
import { en, t, translations } from "./messages";

const placeholders = (message: string) => [...message.matchAll(/\{(\w+)/g)].map((m) => m[1]).sort();

describe("editor messages", () => {
	afterEach(() => {
		resetI18nForTests();
		translations.tr = {};
	});

	test("translations use known keys and the same placeholders", () => {
		for (const catalog of Object.values(translations))
			for (const [key, message] of Object.entries(catalog)) {
				expect(en).toHaveProperty([key]);
				expect(placeholders(message), key).toEqual(placeholders(en[key as keyof typeof en]));
			}
	});

	test("follow the interface language, with English for anything missing", () => {
		expect(t("editor.heading", { level: 2 })).toBe("Heading 2");
		translations.tr = { "editor.heading": "Başlık {level, number, integer}" };
		activateLocale("tr", {});
		expect(t("editor.heading", { level: 2 })).toBe("Başlık 2");
		expect(t("editor.bold")).toBe("Bold");
		activateLocale("de", {});
		expect(t("editor.bold")).toBe("Bold");
	});
});
