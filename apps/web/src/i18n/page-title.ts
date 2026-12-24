import { type MessageKey, t } from "./runtime";
import type { MessageParams } from "./types";

let currentTitle: { key: MessageKey; params?: MessageParams } | null = null;

/**
 * Sets a translated document title and remembers it so switching language can
 * re-render it. Static page titles use `data-i18n` on <title> instead; this is
 * for islands that replace the title after loading data.
 */
export function setDocumentTitle(key: MessageKey, params?: MessageParams): void {
	currentTitle = { key, params };
	if (typeof document !== "undefined") document.title = t(key, params);
}

export function refreshDocumentTitle(): void {
	if (!currentTitle || typeof document === "undefined") return;
	document.title = t(currentTitle.key, currentTitle.params);
}

/** Navigation replaces the page, so an old page's dynamic title is stale. */
export function clearDocumentTitle(): void {
	currentTitle = null;
}
