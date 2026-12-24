import { describe, expect, it } from "vitest";
import { messageParameterNames } from "./format";
import { en, enAreas } from "./messages/en";
import { tr, trAreas } from "./messages/tr";

const englishKeys = Object.keys(en).sort();

describe("message catalogs", () => {
	it("keeps English and Turkish key sets identical", () => {
		expect(Object.keys(tr).sort()).toEqual(englishKeys);
	});

	it("gives every area a key prefix and never lets two areas collide", () => {
		for (const [area, messages] of Object.entries(enAreas)) {
			for (const key of Object.keys(messages)) {
				expect(key.startsWith(`${area}.`), `${area}: ${key} must start with "${area}."`).toBe(true);
			}
		}
		for (const [area, messages] of Object.entries(trAreas)) {
			for (const key of Object.keys(messages)) {
				expect(key.startsWith(`${area}.`), `${area}: ${key} must start with "${area}."`).toBe(true);
			}
		}
		const englishAreaKeyCount = Object.values(enAreas).reduce<number>(
			(total, messages) => total + Object.keys(messages).length,
			0
		);
		const turkishAreaKeyCount = Object.values(trAreas).reduce<number>(
			(total, messages) => total + Object.keys(messages).length,
			0
		);
		expect(englishAreaKeyCount).toBe(englishKeys.length);
		expect(turkishAreaKeyCount).toBe(englishKeys.length);
	});

	it("has non-empty messages and matching placeholders in both languages", () => {
		for (const key of englishKeys) {
			const english = en[key as keyof typeof en];
			const turkish = tr[key as keyof typeof tr];
			expect(english.trim(), key).not.toBe("");
			expect(turkish.trim(), key).not.toBe("");
			expect(messageParameterNames(english), `${key} (en)`).toEqual(messageParameterNames(turkish));
		}
	});
});
