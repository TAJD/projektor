import { en } from "./messages/en";
import type { LocaleDefinition, TextDirection } from "./types";

export const DEFAULT_LOCALE = "en";
export const LOCALE_STORAGE_KEY = "projektor.locale";

/**
 * Locales shipped by the product. English is the source catalog, the default
 * and the fallback; every other catalog is a dynamic import so the initial
 * bundle only carries English.
 *
 * Adding a language is two steps: add `messages/<code>/` and add an entry here.
 * The language selector, `t()` fallback and `Intl` formatting pick it up.
 */
const productLocales: LocaleDefinition[] = [
	{
		code: "en",
		label: "English",
		dir: "ltr",
		load: () => en,
	},
	{
		code: "tr",
		label: "Türkçe",
		dir: "ltr",
		load: () => import("./messages/tr").then((messages) => messages.tr),
	},
];

let locales: LocaleDefinition[] = [...productLocales];

export function getLocales(): readonly LocaleDefinition[] {
	return locales;
}

export function getProductLocales(): readonly LocaleDefinition[] {
	return productLocales;
}

/**
 * Exact, case-insensitive match against a registered locale code. Returns
 * `undefined` for anything the product does not offer, which callers turn into
 * the English fallback.
 */
export function findLocale(code: string | null | undefined): LocaleDefinition | undefined {
	if (typeof code !== "string") return undefined;
	const normalized = code.trim().toLowerCase();
	if (!normalized) return undefined;
	return locales.find((locale) => locale.code.toLowerCase() === normalized);
}

export function normalizeLocaleCode(code: string | null | undefined): string | null {
	return findLocale(code)?.code ?? null;
}

/**
 * Registers a locale at runtime. Product languages are registered above; tests
 * use this to prove a new language needs no component changes.
 */
export function registerLocale(locale: LocaleDefinition): void {
	const index = locales.findIndex(
		(existing) => existing.code.toLowerCase() === locale.code.toLowerCase()
	);
	if (index === -1) locales.push(locale);
	else locales[index] = locale;
}

/** Test helper: restore the product registry after registering a demo locale. */
export function resetLocalesForTests(): void {
	locales = [...productLocales];
}

export interface LocaleBootstrapData {
	key: string;
	defaultLocale: string;
	locales: Array<{ code: string; dir: TextDirection }>;
}

/**
 * Data the pre-paint inline script needs to set `lang`/`dir` before the first
 * paint. It is derived from the registry so adding a language does not need a
 * layout edit.
 */
export function localeBootstrapData(): LocaleBootstrapData {
	return {
		key: LOCALE_STORAGE_KEY,
		defaultLocale: DEFAULT_LOCALE,
		locales: productLocales.map((locale) => ({
			code: locale.code,
			dir: locale.dir ?? "ltr",
		})),
	};
}
