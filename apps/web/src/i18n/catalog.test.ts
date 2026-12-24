import { beforeAll, describe, expect, it } from "vitest";
import { messageParameterNames } from "./format";
import { getProductLocales } from "./locales";
import { en, enAreas } from "./messages/en";
import { trAreas } from "./messages/tr";
import type { MessageCatalog } from "./types";

const productLocales = getProductLocales();
const englishKeys = Object.keys(en).sort();
const englishParameters = new Map(
	englishKeys.map((key) => [key, messageParameterNames(en[key as keyof typeof en])])
);

function localeCodeProblem(code: string): string | null {
	if (!code || code.trim() !== code) return `${JSON.stringify(code)} is not a locale code`;
	try {
		Intl.getCanonicalLocales(code);
	} catch {
		return `${JSON.stringify(code)} is not a locale code`;
	}
	return null;
}

/**
 * The contract every published catalog has to meet. Kept separate so the
 * product catalogs and the deliberately broken examples below go through the
 * same checks.
 */
function catalogProblems(code: string, catalog: MessageCatalog): string[] {
	const problems: string[] = [];
	const codeProblem = localeCodeProblem(code);
	if (codeProblem) problems.push(codeProblem);

	const keys = Object.keys(catalog).sort();
	for (const key of englishKeys) {
		if (!(key in catalog)) {
			problems.push(`${code}: missing message ${key}`);
			continue;
		}
		const value = catalog[key];
		if (typeof value !== "string") {
			problems.push(`${code} ${key}: must be a string`);
			continue;
		}
		if (value.trim() === "") {
			problems.push(`${code} ${key}: empty message`);
			continue;
		}
		let parameters: string[];
		try {
			parameters = messageParameterNames(value);
		} catch (error) {
			problems.push(`${code} ${key}: ${(error as Error).message}`);
			continue;
		}
		const expected = englishParameters.get(key) ?? [];
		if (JSON.stringify(parameters) !== JSON.stringify(expected)) {
			problems.push(
				`${code} ${key}: parameters [${parameters.join(", ")}] differ from English [${expected.join(", ")}]`
			);
		}
	}
	for (const key of keys) {
		if (!(key in en)) problems.push(`${code}: unknown message ${key}`);
	}
	return problems;
}

const catalogs = new Map<string, MessageCatalog>();

beforeAll(async () => {
	for (const locale of productLocales) {
		catalogs.set(locale.code, await locale.load());
	}
});

describe("message catalogs", () => {
	it.each(productLocales.map((locale) => locale.code))(
		"meets the English key, text, syntax and parameter contract in %s",
		(code) => {
			expect(catalogProblems(code, catalogs.get(code) ?? {})).toEqual([]);
		}
	);

	it("has a valid locale code and a native label for every product language", () => {
		for (const locale of productLocales) {
			expect(localeCodeProblem(locale.code), locale.code).toBeNull();
			expect(locale.label.trim(), `${locale.code} label`).not.toBe("");
		}
	});

	it("flags a broken sample code, syntax and parameter set", () => {
		const problems = catalogProblems("not_a_locale", {
			...en,
			"common.save": "{broken",
			"issues.count": "{count, plural, one {# issue} other {# issue for {wrong}}}",
		});
		const text = problems.join("\n");
		expect(text).toContain("not_a_locale");
		expect(text).toContain("common.save");
		expect(text).toContain("issues.count");
	});

	it("accepts a valid additional catalog built from the English keys", () => {
		expect(catalogProblems("eo", { ...en })).toEqual([]);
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
});
