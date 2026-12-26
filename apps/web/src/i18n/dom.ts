import { findLocale } from "./locales";
import { hasMessage, locale, translateInLocale } from "./runtime";

/**
 * Astro's output is static, so static markup is built in English and carries
 * the message key it should show:
 *
 *   <h1 data-i18n="pages.issues.heading">Issues</h1>
 *   <button aria-label="Open" data-i18n-attr="aria-label:shell.open">
 *
 * The applier replaces the text/attributes of those leaf elements only; it
 * never walks arbitrary text, so user content is never translated.
 */
export function applyStaticTranslations(root: ParentNode = document): void {
	const code = locale.value;
	root.querySelectorAll<HTMLElement>("[data-i18n]").forEach((element) => {
		const key = element.getAttribute("data-i18n")?.trim();
		if (!key || !hasMessage(key)) return;
		element.textContent = translateInLocale(code, key);
	});
	root.querySelectorAll<HTMLElement>("[data-i18n-attr]").forEach((element) => {
		const spec = element.getAttribute("data-i18n-attr");
		if (!spec) return;
		for (const pair of spec.split(";")) {
			const [attribute, key] = pair.split(":").map((part) => part.trim());
			if (!attribute || !key || !hasMessage(key)) continue;
			element.setAttribute(attribute, translateInLocale(code, key));
		}
	});
}

export function applyDocumentLanguage(code: string): void {
	const definition = findLocale(code);
	document.documentElement.lang = definition?.code ?? code;
	document.documentElement.dir = definition?.dir ?? "ltr";
	document.documentElement.setAttribute("data-locale", definition?.code ?? code);
}

/** Fired after an in-place language change or a navigation has settled. */
export function announceLocaleChange(code: string): void {
	document.dispatchEvent(new CustomEvent("projektor:locale-changed", { detail: { locale: code } }));
}
