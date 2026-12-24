import { announceLocaleChange, applyDocumentLanguage, applyStaticTranslations } from "./dom";
import { DEFAULT_LOCALE, findLocale, LOCALE_STORAGE_KEY } from "./locales";
import { clearDocumentTitle, refreshDocumentTitle } from "./page-title";
import {
	activateLocale,
	beginHydration,
	endHydration,
	isCatalogLoaded,
	loadCatalogFor,
	locale,
	persistLocale,
	readStoredLocale,
	t,
} from "./runtime";

const HYDRATION_FALLBACK_MS = 2000;

let started = false;
let initialized = false;
let cancelHydrationWait: (() => void) | null = null;

function scheduleFrame(callback: FrameRequestCallback): number {
	if (typeof requestAnimationFrame === "function") return requestAnimationFrame(callback);
	return window.setTimeout(() => callback(performance.now()), 16);
}

function cancelFrame(handle: number): void {
	if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(handle);
	else window.clearTimeout(handle);
}

function nextFrame(): Promise<void> {
	return new Promise((resolve) => {
		scheduleFrame(() => resolve());
	});
}

/**
 * Waits until the page's Preact islands have finished hydrating. Astro keeps an
 * `ssr` attribute on each island until hydration completes; new islands hydrate
 * asynchronously, so this polls for the last one and has a short fallback so a
 * broken island can never hide the page or block a language change forever.
 */
function waitForHydration(callback: () => void): void {
	cancelHydrationWait?.();
	let finished = false;
	let waitingStarted = false;
	let animation = 0;
	let fallback = 0;

	const cleanup = () => {
		if (animation) cancelFrame(animation);
		if (fallback) clearTimeout(fallback);
		document.removeEventListener("astro:page-load", start);
		window.removeEventListener("load", start);
	};

	const finish = () => {
		if (finished) return;
		finished = true;
		cleanup();
		cancelHydrationWait = null;
		callback();
	};

	const poll = () => {
		if (finished) return;
		if (!document.querySelector("astro-island[ssr]")) {
			finish();
			return;
		}
		animation = scheduleFrame(poll);
	};

	const start = () => {
		if (finished || waitingStarted) return;
		waitingStarted = true;
		fallback = window.setTimeout(finish, HYDRATION_FALLBACK_MS);
		poll();
	};

	document.addEventListener("astro:page-load", start);
	window.addEventListener("load", start);
	if (document.readyState === "complete") start();

	cancelHydrationWait = () => {
		finished = true;
		cleanup();
	};
}

function removePendingMarkers(): void {
	document.documentElement.removeAttribute("data-i18n-pending");
	document.documentElement.removeAttribute("data-i18n-hydrating");
}

async function finishInitial(): Promise<void> {
	if (initialized) return;
	const stored = readStoredLocale();
	const storedDefinition = findLocale(stored);
	const preferred = storedDefinition?.code ?? DEFAULT_LOCALE;
	const loaded =
		preferred === DEFAULT_LOCALE
			? await loadCatalogFor(DEFAULT_LOCALE)
			: await loadCatalogFor(preferred);
	const code = loaded ? preferred : DEFAULT_LOCALE;
	const catalog = loaded ?? (await loadCatalogFor(DEFAULT_LOCALE));
	if (!catalog) return;
	activateLocale(code, catalog);
	applyDocumentLanguage(code);
	applyStaticTranslations(document);
	refreshDocumentTitle();
	if (code !== DEFAULT_LOCALE) await nextFrame();
	removePendingMarkers();
	initialized = true;
	announceLocaleChange(code);
}

async function applyLocaleInPlace(code: string): Promise<boolean> {
	const definition = findLocale(code);
	if (!definition) return false;
	const nextCatalog = await loadCatalogFor(definition.code);
	if (!nextCatalog) return false;
	activateLocale(definition.code, nextCatalog);
	if (typeof document !== "undefined") {
		applyDocumentLanguage(definition.code);
		applyStaticTranslations(document);
		refreshDocumentTitle();
		announceLocaleChange(definition.code);
	}
	return true;
}

/** Changes the interface language in place and persists the choice. */
export async function setLocale(code: string): Promise<boolean> {
	const definition = findLocale(code);
	if (!definition) return false;
	if (!isCatalogLoaded(definition.code)) {
		const catalog = await loadCatalogFor(definition.code);
		if (!catalog) return false;
	}
	persistLocale(definition.code);
	return applyLocaleInPlace(definition.code);
}

function onAfterSwap(): void {
	if (!initialized) return;
	const current = locale.value;
	beginHydration();
	clearDocumentTitle();
	document.documentElement.removeAttribute("data-i18n-pending");
	if (current !== DEFAULT_LOCALE) {
		document.documentElement.setAttribute("data-i18n-hydrating", "");
	} else {
		document.documentElement.removeAttribute("data-i18n-hydrating");
	}
	applyDocumentLanguage(current);
	applyStaticTranslations(document);
	void waitForHydration(async () => {
		endHydration();
		await nextFrame();
		applyDocumentLanguage(locale.value);
		applyStaticTranslations(document);
		refreshDocumentTitle();
		removePendingMarkers();
		announceLocaleChange(locale.value);
	});
}

function onStorage(event: StorageEvent): void {
	if (!initialized) return;
	if (event.key !== LOCALE_STORAGE_KEY) return;
	const definition = findLocale(event.newValue);
	if (!definition) return;
	void applyLocaleInPlace(definition.code);
}

declare global {
	interface Window {
		__projektorI18n?: {
			t: typeof t;
			getLocale: () => string;
		};
	}
}

/**
 * Wires the client runtime once per document. The static layouts call this
 * from a module script; island modules call `t()` directly.
 */
export function initI18n(): void {
	if (typeof window === "undefined" || started) return;
	started = true;
	window.__projektorI18n = {
		t,
		getLocale: () => locale.value,
	};
	const stored = readStoredLocale();
	if (stored !== DEFAULT_LOCALE) void loadCatalogFor(stored);
	document.addEventListener("astro:after-swap", onAfterSwap);
	window.addEventListener("storage", onStorage);
	waitForHydration(() => {
		void finishInitial();
	});
}

/** Test/helper: whether the initial locale activation has completed. */
export function isI18nInitialized(): boolean {
	return initialized;
}
