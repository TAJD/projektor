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
 * The contract every published catalog has to meet. Missing non-English
 * messages are allowed (they fall back to English); present messages must
 * still match the English key, syntax, text and parameter contract.
 */
function catalogProblems(code: string, catalog: MessageCatalog): string[] {
	const problems: string[] = [];
	const codeProblem = localeCodeProblem(code);
	if (codeProblem) problems.push(codeProblem);

	const keys = Object.keys(catalog).sort();
	for (const key of englishKeys) {
		if (!(key in catalog)) continue;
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
			parameters = messageParameterNames(value, codeProblem ? undefined : code);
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

function missingMessageKeys(catalog: MessageCatalog): string[] {
	return englishKeys.filter((key) => !(key in catalog));
}

const catalogs = new Map<string, MessageCatalog>();

beforeAll(async () => {
	for (const locale of productLocales) {
		catalogs.set(locale.code, await locale.load());
	}
});

describe("message catalogs", () => {
	it.each(productLocales.map((locale) => locale.code))(
		"has no invalid, unknown or mismatched messages in %s",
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

	it("accepts a partial catalog and reports its missing messages separately", () => {
		const partial: MessageCatalog = { ...en };
		delete partial["common.close"];

		expect(catalogProblems("eo", partial)).toEqual([]);
		expect(missingMessageKeys(partial)).toEqual(["common.close"]);
	});

	it("still rejects unknown, empty, malformed and mismatched entries in partial catalogs", () => {
		const partial: MessageCatalog = {
			...en,
			"common.cancel": "{broken",
			"common.save": "",
			"issues.count": "{count, plural, one {# issue} other {# issue for {wrong}}}",
			"not.a.real.key": "x",
		};
		delete partial["common.close"];
		const text = catalogProblems("eo", partial).join("\n");

		expect(text).toContain("common.save");
		expect(text).toContain("common.cancel");
		expect(text).toContain("issues.count");
		expect(text).toContain("not.a.real.key");
		expect(text).not.toContain("common.close");
	});

	it("requires every plural category the catalog language needs", () => {
		const incomplete: MessageCatalog = {
			"shared.issueCount": "{count, plural, one {# zadanie} other {# zadania}}",
		};
		const complete: MessageCatalog = {
			"shared.issueCount":
				"{count, plural, one {# zadanie} few {# zadania} many {# zadań} other {# zadania}}",
		};
		const text = catalogProblems("pl", incomplete).join("\n");

		expect(text).toContain("shared.issueCount");
		expect(text).toContain("few");
		expect(text).toContain("many");
		expect(catalogProblems("pl", complete)).toEqual([]);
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
		expect(turkishAreaKeyCount).toBeLessThanOrEqual(englishKeys.length);
	});
});
