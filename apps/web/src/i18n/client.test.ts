import { h, hydrate, options, type VNode } from "preact";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __resetI18nClientForTests, initI18n, isI18nInitialized, setLocale } from "./client";
import { LOCALE_STORAGE_KEY, registerLocale, resetLocalesForTests } from "./locales";
import { en } from "./messages/en";
import { resetDocumentMetadata } from "./page-title";
import { isCatalogLoaded, locale, resetI18nForTests, t } from "./runtime";
import type { MessageCatalog } from "./types";

const TR_CATALOG: MessageCatalog = {
	...en,
	"common.save": "Kaydet",
	"account.loading": "Hesap yükleniyor",
};

function deferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

function registerSlowTurkish() {
	const load = deferred<MessageCatalog>();
	registerLocale({
		code: "tr",
		label: "Türkçe",
		dir: "ltr",
		load: () => load.promise,
	});
	return load;
}

async function waitUntil(predicate: () => boolean): Promise<void> {
	for (let i = 0; i < 100; i++) {
		if (predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	expect(predicate()).toBe(true);
}

async function settle(): Promise<void> {
	await Promise.resolve();
	await new Promise((resolve) => setTimeout(resolve, 30));
}

function dispatchStorage(newValue: string): void {
	window.dispatchEvent(
		new StorageEvent("storage", { key: LOCALE_STORAGE_KEY, newValue, storageArea: localStorage })
	);
}

function saveText(): string | null {
	return document.querySelector('[data-i18n="common.save"]')?.textContent ?? null;
}

beforeEach(() => {
	__resetI18nClientForTests();
	resetDocumentMetadata();
	resetI18nForTests();
	resetLocalesForTests();
	localStorage.clear();
	const root = document.documentElement;
	for (const name of [
		"lang",
		"dir",
		"data-locale",
		"data-i18n-pending",
		"data-page-title-key",
		"data-page-description-key",
	]) {
		root.removeAttribute(name);
	}
	document.head.innerHTML = "<title>Test</title>";
	document.body.innerHTML = '<span data-i18n="common.save">Save</span>';
});

afterEach(() => {
	__resetI18nClientForTests();
	resetLocalesForTests();
	resetI18nForTests();
	resetDocumentMetadata();
	localStorage.clear();
	document.body.innerHTML = "";
});

describe("i18n client — independent shell", () => {
	it("uncovers the translated shell without waiting for an unhydrated island", async () => {
		registerLocale({
			code: "tr",
			label: "Türkçe",
			dir: "ltr",
			load: () => TR_CATALOG,
		});
		localStorage.setItem(LOCALE_STORAGE_KEY, "tr");
		const root = document.documentElement;
		root.setAttribute("data-locale", "tr");
		root.setAttribute("data-i18n-pending", "");
		const island = document.createElement("astro-island");
		island.setAttribute("ssr", "");
		island.innerHTML = "<p>Loading projects…</p>";
		document.body.append(island);

		initI18n();
		await waitUntil(isI18nInitialized);

		expect(root.hasAttribute("data-i18n-pending")).toBe(false);
		expect(root.lang).toBe("tr");
		expect(root.getAttribute("data-locale")).toBe("tr");
		expect(saveText()).toBe("Kaydet");
		// The shell is ready even though this island never hydrated.
		expect(island.hasAttribute("ssr")).toBe(true);
		expect(island.textContent).toContain("Loading projects…");
	});

	it("translates text and accessibility attributes while an island hydrates", async () => {
		registerLocale({
			code: "tr",
			label: "Türkçe",
			dir: "ltr",
			load: () => TR_CATALOG,
		});
		expect(await setLocale("tr")).toBe(true);
		const root = document.createElement("div");
		root.innerHTML = '<button aria-label="Loading account"><span>Save</span></button>';
		document.body.append(root);

		hydrate(
			h("button", { "aria-label": t("account.loading") }, h("span", null, t("common.save"))),
			root
		);

		expect(root.querySelector("button")?.getAttribute("aria-label")).toBe("Hesap yükleniyor");
		expect(root.querySelector("button span")?.textContent).toBe("Kaydet");
	});

	it("skips hydrated attribute syncing while English is active", () => {
		const button = document.createElement("button");
		button.setAttribute("aria-label", "About Groups");
		const vnode = {
			type: "button",
			props: { "aria-label": "Gruplar hakkında" },
			__e: button,
		} as unknown as VNode;
		expect(options.diffed).toBeDefined();

		options.diffed?.(vnode);
		expect(button.getAttribute("aria-label")).toBe("About Groups");

		locale.value = "tr";
		options.diffed?.(vnode);
		expect(button.getAttribute("aria-label")).toBe("Gruplar hakkında");
	});
});

describe("i18n client — latest request wins", () => {
	it("does not let a slow initial catalog override a newer cross-tab preference", async () => {
		const turkish = registerSlowTurkish();
		localStorage.setItem(LOCALE_STORAGE_KEY, "tr");
		const root = document.documentElement;
		root.setAttribute("data-locale", "tr");
		root.setAttribute("data-i18n-pending", "");

		initI18n();
		// Another tab stores English while the first catalog is still loading.
		localStorage.setItem(LOCALE_STORAGE_KEY, "en");
		dispatchStorage("en");
		await waitUntil(() => isI18nInitialized() && locale.value === "en");

		expect(root.hasAttribute("data-i18n-pending")).toBe(false);
		expect(root.lang).toBe("en");
		expect(saveText()).toBe("Save");

		turkish.resolve(TR_CATALOG);
		await settle();

		expect(locale.value).toBe("en");
		expect(root.lang).toBe("en");
		expect(root.getAttribute("data-locale")).toBe("en");
		expect(saveText()).toBe("Save");
		expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");
		expect(isCatalogLoaded("tr")).toBe(true);
	});

	it("applies only the latest menu request and never persists the stale one", async () => {
		const turkish = registerSlowTurkish();
		initI18n();
		await waitUntil(isI18nInitialized);

		const slow = setLocale("tr");
		const fast = setLocale("en");
		expect(await fast).toBe(true);
		expect(locale.value).toBe("en");
		expect(saveText()).toBe("Save");
		expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");

		turkish.resolve(TR_CATALOG);
		expect(await slow).toBe(false);
		await settle();

		expect(locale.value).toBe("en");
		expect(document.documentElement.lang).toBe("en");
		expect(saveText()).toBe("Save");
		expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");
		expect(isCatalogLoaded("tr")).toBe(true);
	});

	it("lets a newer storage event supersede a slow menu selection", async () => {
		const turkish = registerSlowTurkish();
		initI18n();
		await waitUntil(isI18nInitialized);

		const slow = setLocale("tr");
		localStorage.setItem(LOCALE_STORAGE_KEY, "en");
		dispatchStorage("en");
		await settle();

		turkish.resolve(TR_CATALOG);
		expect(await slow).toBe(false);
		await settle();

		expect(locale.value).toBe("en");
		expect(document.documentElement.lang).toBe("en");
		expect(saveText()).toBe("Save");
		expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");
	});

	it("lets a newer menu selection supersede a slow storage event", async () => {
		const turkish = registerSlowTurkish();
		initI18n();
		await waitUntil(isI18nInitialized);

		localStorage.setItem(LOCALE_STORAGE_KEY, "tr");
		dispatchStorage("tr");
		expect(await setLocale("en")).toBe(true);
		expect(locale.value).toBe("en");
		expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");

		turkish.resolve(TR_CATALOG);
		await settle();

		expect(locale.value).toBe("en");
		expect(document.documentElement.lang).toBe("en");
		expect(saveText()).toBe("Save");
		expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");
	});
});
