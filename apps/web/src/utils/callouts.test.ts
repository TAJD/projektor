// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __resetI18nClientForTests, initI18n, setLocale } from "../i18n/client";
import { renderMd, renderMdWithWikilinks } from "./markdown";

const parse = (html: string) => {
	const div = document.createElement("div");
	div.innerHTML = html;
	return div;
};
const render = (md: string) => parse(renderMd(md));

describe("callouts", () => {
	it.each([
		["NOTE", "note", "Note"],
		["TIP", "tip", "Tip"],
		["IMPORTANT", "important", "Important"],
		["WARNING", "warning", "Warning"],
		["CAUTION", "caution", "Caution"],
	])("draws [!%s] as a labelled box", (marker, kind, label) => {
		const div = render(`> [!${marker}]\n> Water the plants.`);
		const box = div.querySelector(`.callout.callout-${kind}`);
		expect(box?.getAttribute("role")).toBe("note");
		expect(box?.querySelector(".callout-title")?.textContent).toBe(label);
		expect(box?.querySelector("p:not(.callout-title)")?.textContent).toBe("Water the plants.");
		expect(div.querySelector("blockquote")).toBeNull();
		expect(div.textContent).not.toContain("[!");
	});

	it.each([
		["a lower case marker", "> [!note]\n> text"],
		["spaces after the marker", "> [!NOTE]  \n> text"],
		["a blank line after the marker", "> [!NOTE]\n>\n> text"],
		["no space after >", ">[!NOTE]\n>text"],
	])("accepts %s", (_, md) => {
		const box = render(md).querySelector(".callout-note");
		expect(box?.querySelector("p:not(.callout-title)")?.textContent).toBe("text");
		expect(box?.querySelector("br, p:empty")).toBeNull();
	});

	it.each([
		"> [!NOTE] on the same line",
		"> first\n> [!NOTE]",
		"> [!DANGER]\n> text",
		"> \\[!NOTE]\n> text",
		"> `[!NOTE]`\n> text",
		"> **[!NOTE]**\n> text",
		"> - [!NOTE]",
		"> [!NOTE]\n> ===",
	])("leaves %j an ordinary quote", (md) => {
		const div = render(md);
		expect(div.querySelector(".callout")).toBeNull();
		expect(div.querySelector("blockquote")).not.toBeNull();
	});

	it("keeps the Markdown inside working", () => {
		const div = render(
			"> [!TIP]\n> - one with `code`\n> - [a link](/x) and [a ref][r]\n>\n> ```js\n> water();\n> ```\n\n[r]: /y"
		);
		const box = div.querySelector(".callout-tip");
		expect(box?.querySelectorAll("li")).toHaveLength(2);
		expect(box?.querySelector("li code")?.textContent).toBe("code");
		expect([...(box?.querySelectorAll("a") ?? [])].map((a) => a.getAttribute("href"))).toEqual([
			"/x",
			"/y",
		]);
		expect(box?.querySelector("pre code")?.textContent).toBe("water();\n");
	});

	it("leaves a diagram inside for drawBlocks", () => {
		const div = render("> [!NOTE]\n> ```mermaid\n> graph LR\n> ```");
		expect(div.querySelector(".callout pre.mermaid")?.textContent).toBe("graph LR");
	});

	it("draws them on wiki pages, with wikilinks inside", () => {
		const div = parse(
			renderMdWithWikilinks("> [!NOTE]\n> See [[Garden]].", [{ title: "Garden", slug: "garden" }])
		);
		expect(div.querySelector(".callout a")?.getAttribute("href")).toBe("/wiki/garden");
	});

	it.each([
		"> [!NOTE]\n> <script>alert(1)</script>",
		'> [!NOTE]\n> <img src="x" onerror="alert(1)">',
		"> [!NOTE]\n> [go](javascript:alert(1))",
		'> [!NOTE]<img src="x" onerror="alert(1)">',
	])("sanitizes %j", (md) => {
		const html = renderMd(md);
		expect(html).not.toMatch(/<script|onerror=|javascript:/i);
	});
});

describe("callout labels", () => {
	beforeEach(() => initI18n());
	afterEach(async () => {
		await setLocale("en");
		__resetI18nClientForTests();
		document.body.innerHTML = "";
	});

	it("are in the chosen language", async () => {
		await setLocale("tr");
		const title = render("> [!NOTE]\n> text").querySelector(".callout-title");
		expect(title?.textContent).toBe("Not");
	});

	it("follow a language change on a page already drawn", async () => {
		const div = render("> [!WARNING]\n> text");
		document.body.append(div);
		await setLocale("tr");
		expect(div.querySelector(".callout-title")?.textContent).toBe("Uyarı");
	});
});
