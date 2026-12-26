import { DEFAULT_LOCALE, getProductLocales } from "../apps/web/src/i18n/locales.ts";

/**
 * Lists untranslated message keys per registered non-English locale. This is an
 * informational CI report: missing translations fall back to English and do not
 * fail the run. Unknown keys, malformed messages and bad placeholders are still
 * caught by the web test suite.
 */
async function main(): Promise<void> {
	const locales = getProductLocales();
	const source = locales.find((locale) => locale.code === DEFAULT_LOCALE);
	if (!source) throw new Error(`No locale definition for ${DEFAULT_LOCALE}`);
	const english = await source.load();
	const englishKeys = Object.keys(english).sort();
	const otherLocales = locales
		.filter((locale) => locale.code !== DEFAULT_LOCALE)
		.sort((a, b) => a.code.localeCompare(b.code));

	if (otherLocales.length === 0) {
		console.log("i18n: no additional locales registered.");
		return;
	}

	let total = 0;
	for (const locale of otherLocales) {
		const catalog = await locale.load();
		const missing = englishKeys.filter((key) => !(key in catalog));
		total += missing.length;
		if (missing.length === 0) {
			console.log(`i18n: ${locale.code}: no missing keys (${englishKeys.length} keys)`);
			continue;
		}
		console.log(
			`i18n: ${locale.code}: ${missing.length} missing key${missing.length === 1 ? "" : "s"} ` +
				`(English fallback is used at runtime):`
		);
		for (const key of missing) console.log(`  ${key}`);
	}
	console.log(
		`i18n: ${total} missing translation${total === 1 ? "" : "s"} across ${otherLocales.length} locale` +
			`${otherLocales.length === 1 ? "" : "s"}.`
	);
}

main().catch((error) => {
	console.error(`report-missing-translations: ${(error as Error).message}`);
	process.exitCode = 1;
});
