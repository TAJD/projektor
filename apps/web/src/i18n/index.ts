/**
 * Public i18n entry point for islands and shared helpers.
 *
 * `t(key, params)` is reactive inside Preact renders: it reads the active
 * locale/catalog signals, so switching language re-renders the components that
 * actually display messages. Formatting helpers in `lib/date.ts` and
 * `formatNumber()` use the same active locale.
 */

export {
	DEFAULT_LOCALE,
	findLocale,
	getLocales,
	LOCALE_STORAGE_KEY,
	normalizeLocaleCode,
} from "./locales";
export { clearDocumentTitle, refreshDocumentTitle, setDocumentTitle } from "./page-title";
export type { MessageKey } from "./runtime";
export {
	formatNumber,
	formattingLocale,
	hasMessage,
	isCatalogLoaded,
	isHydrating,
	loadCatalogFor,
	locale,
	readStoredLocale,
	revision,
	t,
	translateInLocale,
} from "./runtime";
export type { MessageParams } from "./types";
