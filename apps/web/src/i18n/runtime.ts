import { signal } from "@preact/signals";
import { formatMessage, formatNumberValue } from "./format";
import { DEFAULT_LOCALE, findLocale, LOCALE_STORAGE_KEY, normalizeLocaleCode } from "./locales";
import { en, type MessageKey } from "./messages/en";
import type { MessageCatalog, MessageParams } from "./types";

export type { MessageKey } from "./messages/en";

/**
 * `locale` and `catalog` describe the language the next client render should
 * use. During hydration they stay on English so the first client render matches
 * the statically built HTML; `hydrating` is a plain flag (not a signal) so
 * turning it off does not by itself schedule work.
 */
export const locale = signal<string>(DEFAULT_LOCALE);
export const catalog = signal<MessageCatalog>(en);
export const revision = signal(0);

let hydrating = true;
const loadedCatalogs = new Map<string, MessageCatalog>([[DEFAULT_LOCALE, en]]);
const loadingCatalogs = new Map<string, Promise<MessageCatalog | null>>();

function warn(message: string): void {
	const env = (import.meta as { env?: { DEV?: boolean } }).env;
	if (env?.DEV) console.warn(`[i18n] ${message}`);
}

export function isHydrating(): boolean {
	return hydrating;
}

/**
 * Starts a navigation hydration window. The replacement page's islands render
 * English first (matching their static HTML), then the selected locale is
 * applied once every island has hydrated.
 */
export function beginHydration(): void {
	hydrating = true;
}

/**
 * Ends a navigation hydration window. Signals already hold the selected locale,
 * so a non-English locale needs one revision bump to re-render islands after
 * hydration; English needs no extra render.
 */
export function endHydration(): void {
	if (!hydrating) return;
	const needsRender = locale.value !== DEFAULT_LOCALE;
	hydrating = false;
	if (needsRender) revision.value++;
}

/**
 * Applies a locale/catalog pair once it is safe to render it. Keeps the signal
 * writes in one tick and avoids a second render for the default English case.
 */
export function activateLocale(code: string, nextCatalog: MessageCatalog): void {
	const wasHydrating = hydrating;
	const localeChanged = locale.value !== code;
	const catalogChanged = catalog.value !== nextCatalog;
	hydrating = false;
	if (localeChanged) locale.value = code;
	if (catalogChanged) catalog.value = nextCatalog;
	if (wasHydrating && !localeChanged && !catalogChanged && code !== DEFAULT_LOCALE) {
		revision.value++;
	}
}

export function hasMessage(key: string): key is MessageKey {
	return Object.hasOwn(en, key);
}

/** Locale for `Intl` formatting inside Preact renders (tracks signals). */
export function formattingLocale(): string {
	revision.value;
	const current = locale.value;
	return hydrating ? DEFAULT_LOCALE : current;
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
	return formatNumberValue(value, formattingLocale(), options);
}

/**
 * The one translation entry point. Missing catalogue entries fall back to the
 * English source message; a malformed translation falls back to the English
 * message with locale-aware number formatting. Unknown keys render nothing
 * (never the key) and warn in development.
 */
export function t(key: MessageKey, params?: MessageParams): string {
	revision.value;
	const currentLocale = locale.value;
	const currentCatalog = catalog.value;
	const english = en[key];
	if (english === undefined) {
		warn(`Unknown message key "${String(key)}"`);
		return "";
	}
	const targetLocale = hydrating ? DEFAULT_LOCALE : currentLocale;
	const message = hydrating ? english : (currentCatalog[key] ?? english);
	try {
		return formatMessage(message, params ?? {}, targetLocale);
	} catch (error) {
		if (message !== english) {
			try {
				return formatMessage(english, params ?? {}, targetLocale);
			} catch {}
		}
		warn(`Could not format "${key}": ${(error as Error).message}`);
		return "";
	}
}

/**
 * Formats a message in a specific locale without the hydration guard. Used by
 * the static DOM applier, where the target locale is the stored preference and
 * the page is already committed.
 */
export function translateInLocale(code: string, key: MessageKey, params?: MessageParams): string {
	const english = en[key];
	if (english === undefined) {
		warn(`Unknown message key "${String(key)}"`);
		return "";
	}
	const current = loadedCatalogs.get(code) ?? en;
	const message = current[key] ?? english;
	try {
		return formatMessage(message, params ?? {}, code);
	} catch {
		try {
			return formatMessage(english, params ?? {}, code);
		} catch {
			return "";
		}
	}
}

export function isCatalogLoaded(code: string): boolean {
	return loadedCatalogs.has(code);
}

/** Loads (and caches) a locale's catalog. Resolves to null on failure. */
export async function loadCatalogFor(code: string): Promise<MessageCatalog | null> {
	const canonical = normalizeLocaleCode(code);
	if (!canonical) return null;
	const cached = loadedCatalogs.get(canonical);
	if (cached) return cached;
	const inFlight = loadingCatalogs.get(canonical);
	if (inFlight) return inFlight;
	const definition = findLocale(canonical);
	if (!definition) return null;
	const promise = Promise.resolve()
		.then(() => definition.load())
		.then((next) => {
			if (!next || typeof next !== "object") return null;
			loadedCatalogs.set(canonical, next);
			return next;
		})
		.catch(() => null)
		.finally(() => loadingCatalogs.delete(canonical));
	loadingCatalogs.set(canonical, promise);
	return promise;
}

export function readStoredLocale(): string {
	if (typeof window === "undefined") return DEFAULT_LOCALE;
	try {
		return normalizeLocaleCode(window.localStorage.getItem(LOCALE_STORAGE_KEY)) ?? DEFAULT_LOCALE;
	} catch {
		return DEFAULT_LOCALE;
	}
}

export function persistLocale(code: string): void {
	if (typeof window === "undefined") return;
	try {
		// safe-ls: interface language is cosmetic; no API request depends on it and
		// an unreadable/unsupported value falls back to English.
		window.localStorage.setItem(LOCALE_STORAGE_KEY, code);
	} catch {}
}

/** Resets the module-level state between tests. */
export function resetI18nForTests(): void {
	hydrating = true;
	locale.value = DEFAULT_LOCALE;
	catalog.value = en;
	revision.value++;
	loadedCatalogs.clear();
	loadedCatalogs.set(DEFAULT_LOCALE, en);
	loadingCatalogs.clear();
}
