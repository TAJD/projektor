import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyBrandToDocument, type BrandConfig, resetBrandForTests } from "../utils/brand";
import { setLocale } from "./client";
import { resetLocalesForTests } from "./locales";
import {
	initDocumentMetadata,
	resetDocumentMetadata,
	setDocumentMetaText,
	setDocumentTitle,
} from "./page-title";
import { resetI18nForTests } from "./runtime";

const DEFAULT_BRAND: BrandConfig = {
	name: "Projektor",
	mark: "P",
	accent: null,
	onAccent: null,
	logoUrl: null,
};

const ACME: BrandConfig = { ...DEFAULT_BRAND, name: "Acme" };

function meta(attr: "name" | "property", key: string): string | null | undefined {
	return document.head.querySelector(`meta[${attr}="${key}"]`)?.getAttribute("content");
}

function setupPage(
	titleKey: string,
	descriptionKey: string,
	ogUrl = "https://example.test/"
): void {
	document.documentElement.dataset.pageTitleKey = titleKey;
	document.documentElement.dataset.pageDescriptionKey = descriptionKey;
	document.head.innerHTML = `
		<meta name="description" content="">
		<meta property="og:title" content="">
		<meta property="og:description" content="">
		<meta property="og:url" content="${ogUrl}">
	`;
}

beforeEach(async () => {
	localStorage.clear();
	resetBrandForTests();
	resetLocalesForTests();
	resetI18nForTests();
	document.body.innerHTML = "";
	document.head.innerHTML = "";
	setupPage("pages.issues.title", "pages.meta.description");
	resetDocumentMetadata();
	initDocumentMetadata();
	await setLocale("en");
});

afterEach(() => {
	localStorage.clear();
	resetBrandForTests();
	resetLocalesForTests();
	resetI18nForTests();
});

describe("document metadata", () => {
	it("keeps the brand in the title and meta tags across language changes", async () => {
		applyBrandToDocument(ACME);

		expect(document.title).toBe("Issues — Acme");
		expect(meta("name", "description")).toBe("Acme — project management for humans and agents.");
		expect(meta("property", "og:title")).toBe("Issues — Acme");
		expect(meta("property", "og:description")).toBe(
			"Acme — project management for humans and agents."
		);

		await setLocale("tr");
		expect(document.title).toBe("İşler — Acme");
		expect(meta("name", "description")).toBe("Acme — insanlar ve ajanlar için proje yönetimi.");
		expect(meta("property", "og:title")).toBe("İşler — Acme");

		await setLocale("en");
		expect(document.title).toBe("Issues — Acme");
		expect(meta("name", "description")).toBe("Acme — project management for humans and agents.");
	});

	it("applies a brand that arrives after the language change", async () => {
		await setLocale("tr");
		expect(document.title).toBe("İşler — Projektor");

		applyBrandToDocument({ ...DEFAULT_BRAND, name: "Acme Tracker" });

		expect(document.title).toBe("İşler — Acme Tracker");
		expect(meta("property", "og:title")).toBe("İşler — Acme Tracker");
		expect(meta("name", "description")).toBe(
			"Acme Tracker — insanlar ve ajanlar için proje yönetimi."
		);
	});

	it("replaces page-specific metadata on a client-side navigation without losing the brand", async () => {
		applyBrandToDocument(ACME);
		await setLocale("tr");
		setDocumentTitle("pages.issueTitle", { ref: "PROJ-7", title: "Projektor notes" });
		expect(document.title).toBe("PROJ-7 - Projektor notes");

		setupPage("pages.help.title", "pages.meta.description", "https://example.test/help");
		resetDocumentMetadata();

		expect(document.title).toBe("Yardım — Acme");
		expect(meta("property", "og:title")).toBe("Yardım — Acme");
		expect(meta("name", "description")).toBe("Acme — insanlar ve ajanlar için proje yönetimi.");
		expect(meta("property", "og:url")).toBe("https://example.test/help");
	});

	it("never substitutes the brand inside a user-entered issue title", async () => {
		applyBrandToDocument(ACME);
		setDocumentTitle("pages.issueTitle", { ref: "PROJ-7", title: "Projektor notes" });

		expect(document.title).toBe("PROJ-7 - Projektor notes");
		await setLocale("tr");
		expect(document.title).toBe("PROJ-7 - Projektor notes");
		applyBrandToDocument({ ...DEFAULT_BRAND, name: "Acme Tracker" });
		expect(document.title).toBe("PROJ-7 - Projektor notes");
	});

	it("leaves page-provided social metadata alone when the brand or language changes", async () => {
		applyBrandToDocument(ACME);
		setDocumentMetaText("og:title", "Projektor notes");
		setDocumentMetaText("og:description", "Notes from Projektor");

		expect(meta("property", "og:title")).toBe("Projektor notes");
		expect(meta("property", "og:description")).toBe("Notes from Projektor");

		await setLocale("tr");
		expect(meta("property", "og:title")).toBe("Projektor notes");
		expect(meta("property", "og:description")).toBe("Notes from Projektor");
	});

	it("uses the brand parameter on the standalone shared page", async () => {
		setupPage("share.pageTitle", "share.meta.description", "https://example.test/share/tok");
		resetDocumentMetadata();
		applyBrandToDocument({ ...DEFAULT_BRAND, name: "Acme Tracker" });
		await setLocale("tr");
		setDocumentTitle("share.documentTitle", {
			title: "Projektor migration",
			brand: "Projektor",
		});

		expect(document.title).toBe("Projektor migration — Acme Tracker");
		expect(meta("property", "og:title")).toBe("Paylaşıldı — Acme Tracker");
		expect(meta("name", "description")).toBe("Acme Tracker üzerinden paylaşıldı.");

		applyBrandToDocument({ ...DEFAULT_BRAND, name: "Beta" });
		expect(document.title).toBe("Projektor migration — Beta");
		expect(meta("name", "description")).toBe("Beta üzerinden paylaşıldı.");
	});
});
