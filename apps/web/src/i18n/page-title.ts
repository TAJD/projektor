import { BRAND_APPLIED_EVENT, getBrandName } from "../utils/brand";
import { en, type MessageKey } from "./messages/en";
import { locale, translateInLocale } from "./runtime";
import type { MessageParams } from "./types";

export type DocumentMetaProperty = "og:title" | "og:description" | "og:url";

type TextSource =
	| { kind: "message"; key: MessageKey; params?: MessageParams }
	| { kind: "text"; text: string };

let titleSource: TextSource | null = null;
const metaSources = new Map<DocumentMetaProperty, TextSource>();
let staticTitleKey: MessageKey | null = null;
let staticDescriptionKey: MessageKey | null = null;
let staticOgUrl: string | null = null;
let listening = false;

function asMessageKey(value: string | undefined): MessageKey | null {
	return value && Object.hasOwn(en, value) ? (value as MessageKey) : null;
}

function readStaticMetadata(): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	staticTitleKey = asMessageKey(root.dataset.pageTitleKey);
	staticDescriptionKey = asMessageKey(root.dataset.pageDescriptionKey);
}

function captureStaticOgUrl(): void {
	if (typeof document === "undefined") return;
	staticOgUrl =
		document.head
			.querySelector<HTMLMetaElement>('meta[property="og:url"]')
			?.getAttribute("content") ?? null;
}

function renderSource(source: TextSource): string {
	if (source.kind === "text") return source.text;
	// The brand is always resolved here rather than frozen into the call that set
	// the title, so a brand fetched before or after a language change wins without
	// touching user-supplied text inside `params`.
	return translateInLocale(locale.value, source.key, {
		...(source.params ?? {}),
		brand: getBrandName(),
	});
}

function staticText(key: MessageKey | null): string | undefined {
	return key ? translateInLocale(locale.value, key, { brand: getBrandName() }) : undefined;
}

function setMeta(attr: "name" | "property", key: string, value: string | undefined): void {
	if (value === undefined) return;
	let element = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
	if (!element) {
		element = document.createElement("meta");
		element.setAttribute(attr, key);
		document.head.appendChild(element);
	}
	element.setAttribute("content", value);
}

/**
 * Renders the document title and social metadata from the active locale, the
 * current brand and the page's own metadata. This is the only place that writes
 * `<title>` or these meta tags, so a language change, a brand fetch and a
 * client-side navigation cannot overwrite each other's work.
 */
export function refreshDocumentMetadata(): void {
	if (typeof document === "undefined") return;
	readStaticMetadata();

	const title = titleSource ? renderSource(titleSource) : staticText(staticTitleKey);
	if (title !== undefined) document.title = title;

	setMeta("name", "description", staticText(staticDescriptionKey));

	const ogTitleSource = metaSources.get("og:title");
	setMeta(
		"property",
		"og:title",
		ogTitleSource ? renderSource(ogTitleSource) : staticText(staticTitleKey)
	);

	const ogDescriptionSource = metaSources.get("og:description");
	setMeta(
		"property",
		"og:description",
		ogDescriptionSource ? renderSource(ogDescriptionSource) : staticText(staticDescriptionKey)
	);

	const ogUrlSource = metaSources.get("og:url");
	if (ogUrlSource) setMeta("property", "og:url", renderSource(ogUrlSource));
	else if (staticOgUrl !== null) setMeta("property", "og:url", staticOgUrl);
}

/**
 * Reads the page's static metadata keys and starts listening for brand changes.
 * Dynamic title/meta overrides that were set before this call are kept; call
 * `resetDocumentMetadata` when a client-side navigation swaps in a new page.
 */
export function initDocumentMetadata(): void {
	if (typeof document === "undefined") return;
	attachBrandListener();
	captureStaticOgUrl();
	refreshDocumentMetadata();
}

/** Clears page-specific overrides after a client-side navigation and re-reads the new page. */
export function resetDocumentMetadata(): void {
	if (typeof document === "undefined") return;
	titleSource = null;
	metaSources.clear();
	captureStaticOgUrl();
	refreshDocumentMetadata();
}

/** Sets a translated document title and remembers it for later refreshes. */
export function setDocumentTitle(key: MessageKey, params?: MessageParams): void {
	titleSource = { kind: "message", key, params };
	refreshDocumentMetadata();
}

/** Sets a composed, user-data document title (for example a sprint name and key). */
export function setDocumentTitleText(text: string): void {
	titleSource = { kind: "text", text };
	refreshDocumentMetadata();
}

/** Sets a page-specific social metadata value (user data; never brand-substituted). */
export function setDocumentMetaText(property: DocumentMetaProperty, content: string): void {
	metaSources.set(property, { kind: "text", text: content });
	refreshDocumentMetadata();
}

/** Legacy title-only helpers; full metadata is refreshed through the functions above. */
export function refreshDocumentTitle(): void {
	refreshDocumentMetadata();
}

/** Clears a page's dynamic title. Navigation should use `resetDocumentMetadata`. */
export function clearDocumentTitle(): void {
	titleSource = null;
	refreshDocumentMetadata();
}

function attachBrandListener(): void {
	if (typeof document === "undefined" || listening) return;
	document.addEventListener(BRAND_APPLIED_EVENT, refreshDocumentMetadata);
	listening = true;
}

// A brand fetch can finish before or after initI18n; listening from module load
// makes either order work. The initial refresh in initDocumentMetadata (or the
// first title setter) renders the current brand.
attachBrandListener();
