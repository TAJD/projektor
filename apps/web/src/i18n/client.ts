import { options, type VNode } from "preact";
import { announceLocaleChange, applyDocumentLanguage, applyStaticTranslations } from "./dom";
import { DEFAULT_LOCALE, findLocale, LOCALE_STORAGE_KEY } from "./locales";
import { initDocumentMetadata, refreshDocumentMetadata, resetDocumentMetadata } from "./page-title";
import {
	activateLocale,
	loadCatalogFor,
	locale,
	persistLocale,
	readStoredLocale,
	t,
} from "./runtime";
import type { MessageCatalog } from "./types";

const USER_FACING_DOM_ATTRIBUTES = new Set([
	"placeholder",
	"title",
	"alt",
	"label",
	"description",
	"emptyText",
	"ariaLabel",
	"confirmLabel",
	"cancelLabel",
	"hint",
	"tooltip",
	"message",
]);

let started = false;
let initialized = false;
// The latest locale request wins. Initial load, the language menu and cross-tab
// storage events all advance this counter; a slower earlier load may still fill the
// catalog cache, but must not change the language, document or stored preference.
let localeRequest = 0;

function scheduleFrame(callback: FrameRequestCallback): number {
	if (typeof requestAnimationFrame === "function") return requestAnimationFrame(callback);
	return window.setTimeout(() => callback(performance.now()), 16);
}

function nextFrame(): Promise<void> {
	return new Promise((resolve) => {
		scheduleFrame(() => resolve());
	});
}

function removePendingMarkers(): void {
	document.documentElement.removeAttribute("data-i18n-pending");
}

/**
 * Preact deliberately skips prop diffing while hydrating, so an SSR `aria-label`,
 * `placeholder`, `title` or `alt` rendered in English would otherwise survive an
 * island's first active-locale render until some unrelated state change. Sync those
 * attributes from the hydrated vnode right after the diff instead. Text nodes do not
 * need this: Preact updates them during hydration.
 */
function isUserFacingDomAttribute(name: string): boolean {
	return name.startsWith("aria-") || USER_FACING_DOM_ATTRIBUTES.has(name);
}

function syncHydratedAttributes(vnode: VNode): void {
	const dom = (vnode as VNode & { __e?: Element | Text | null }).__e;
	if (typeof vnode.type !== "string" || !(dom instanceof Element)) return;
	const props = vnode.props as Record<string, unknown> | null;
	if (!props) return;
	for (const [name, value] of Object.entries(props)) {
		if (!isUserFacingDomAttribute(name)) continue;
		if (typeof value === "string") {
			if (dom.getAttribute(name) !== value) dom.setAttribute(name, value);
		} else if (value == null && dom.hasAttribute(name)) {
			dom.removeAttribute(name);
		}
	}
}

// Installed at import time, before the page's islands start hydrating.
function installHydrationAttributeSync(): void {
	if (typeof document === "undefined") return;
	const previous = options.diffed;
	options.diffed = (vnode) => {
		previous?.(vnode);
		// English pages hydrate from matching SSR markup, so there are no
		// translated attributes to fix until another locale is active.
		if (locale.value === DEFAULT_LOCALE) return;
		syncHydratedAttributes(vnode);
	};
}

/**
 * Applies a catalog and, on the first activation, uncovers the ready static shell.
 * Unhydrated islands are hidden per boundary by CSS for the active non-English
 * locale; this function never waits for them, so a slow or broken island cannot
 * hide the page. The counter check after the frame keeps a superseded request from
 * removing the pending guard or announcing its language.
 */
async function applyLoadedLocale(
	requestId: number,
	code: string,
	nextCatalog: MessageCatalog
): Promise<boolean> {
	activateLocale(code, nextCatalog);
	applyDocumentLanguage(code);
	applyStaticTranslations(document);
	refreshDocumentMetadata();
	if (!initialized && started) {
		// Islands that hydrated while this catalog was loading may still show their
		// English first render. Give their signal-driven re-render one frame before
		// uncovering the shell; islands that have not hydrated yet stay hidden by CSS.
		if (code !== DEFAULT_LOCALE) await nextFrame();
		if (requestId !== localeRequest) return false;
		removePendingMarkers();
		initialized = true;
	}
	announceLocaleChange(code);
	return true;
}

/** Loads `code` for whoever asked last and applies it if that request is still current. */
async function applyLocaleInPlace(code: string, persist = false): Promise<boolean> {
	const definition = findLocale(code);
	if (!definition) return false;
	const requestId = ++localeRequest;
	const nextCatalog = await loadCatalogFor(definition.code);
	if (requestId !== localeRequest || !nextCatalog) return false;
	if (persist) persistLocale(definition.code);
	return applyLoadedLocale(requestId, definition.code, nextCatalog);
}

async function finishInitial(): Promise<void> {
	if (initialized) return;
	const requestId = ++localeRequest;
	const preferred = findLocale(readStoredLocale())?.code ?? DEFAULT_LOCALE;
	let code = preferred;
	let catalog = await loadCatalogFor(code);
	if (requestId !== localeRequest) return;
	if (!catalog && code !== DEFAULT_LOCALE) {
		code = DEFAULT_LOCALE;
		catalog = await loadCatalogFor(code);
		if (requestId !== localeRequest) return;
	}
	if (!catalog) return;
	await applyLoadedLocale(requestId, code, catalog);
}

/** Changes the interface language in place and persists the choice. */
export async function setLocale(code: string): Promise<boolean> {
	return applyLocaleInPlace(code, true);
}

function onAfterSwap(): void {
	if (!initialized) return;
	document.documentElement.removeAttribute("data-i18n-pending");
	applyDocumentLanguage(locale.value);
	resetDocumentMetadata();
	applyStaticTranslations(document);
	refreshDocumentMetadata();
	announceLocaleChange(locale.value);
}

function onStorage(event: StorageEvent): void {
	if (!started) return;
	if (event.key !== LOCALE_STORAGE_KEY) return;
	const definition = findLocale(event.newValue);
	if (!definition) return;
	// The tab that owns the preference has already stored it; this tab only follows.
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
	initDocumentMetadata();
	void finishInitial();
}

/** Test helper: detach listeners and allow another initI18n() in the same document. */
export function __resetI18nClientForTests(): void {
	if (typeof window !== "undefined") {
		document.removeEventListener("astro:after-swap", onAfterSwap);
		window.removeEventListener("storage", onStorage);
		delete window.__projektorI18n;
		removePendingMarkers();
	}
	started = false;
	initialized = false;
	localeRequest = 0;
}

/** Test/helper: whether the initial locale activation has completed. */
export function isI18nInitialized(): boolean {
	return initialized;
}

installHydrationAttributeSync();
