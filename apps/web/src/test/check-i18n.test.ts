// @vitest-environment node
// Node, not jsdom: @astrojs/compiler picks its wasm URL from `document` when one
// exists, and jsdom's document makes it an http URL that fileURLToPath rejects.
import { describe, expect, it } from "vitest";
// Plain .mjs repository tool, shared with the `check:i18n` CI step. Typed by JSDoc.
import { scanSource } from "../../scripts/check-i18n.mjs";

const TSX = "src/islands/Example.tsx";
const ASTRO = "src/pages/example.astro";

describe("check-i18n — TSX islands", () => {
	it("rejects a literal JSX text node", async () => {
		const found = await scanSource(TSX, "export const A = () => <button>Save</button>;");
		expect(found).toHaveLength(1);
		expect(found[0]).toMatchObject({
			file: TSX,
			kind: "text",
			text: "Save",
			suggestedKey: "common.save",
		});
	});

	it("rejects a literal in a user-facing attribute", async () => {
		const found = await scanSource(
			TSX,
			'export const A = () => <input placeholder="Name" aria-label="Search" title="Help" />;'
		);
		expect(found.map((v: { attribute: string }) => v.attribute)).toEqual([
			"placeholder",
			"aria-label",
			"title",
		]);
		expect(found.every((v: { kind: string }) => v.kind === "attribute")).toBe(true);
	});

	it("allows t() calls, empty alt text and technical attributes", async () => {
		const source = `
			export const A = () => (
				<>
					<button aria-label={t("common.close")}>{t("common.save")}</button>
					<img alt="" src="/x.png" />
					<div role="menu" aria-hidden="true" data-testid="menu" class="x" />
					<code>JSON</code>
				</>
			);
		`;
		expect(await scanSource(TSX, source)).toEqual([]);
	});

	it("catches string branches inside a user-facing attribute", async () => {
		const found = await scanSource(
			TSX,
			'export const A = ({ open }) => <button aria-label={open ? "Close" : "Open"} />;'
		);
		expect(found.map((v: { text: string }) => v.text)).toEqual(["Close", "Open"]);
	});

	it("rejects a direct string child expression but not dynamic user content", async () => {
		const found = await scanSource(
			TSX,
			'export const A = ({ issue }) => <p>{"Save"}{issue.title}</p>;'
		);
		expect(found.map((v: { text: string }) => v.text)).toEqual(["Save"]);
	});

	it("allows technical string constants in a conditional and localized branches", async () => {
		const found = await scanSource(
			TSX,
			`export const A = ({ mode, issue }) => (
				<button aria-label={mode === "menu" ? t("common.close") : t("common.save")}>
					{issue.title}
				</button>
			);`
		);
		expect(found).toEqual([]);
	});

	it("rejects a literal error message passed to a setter", async () => {
		const found = await scanSource(
			TSX,
			'function f() { setError("Something went wrong"); setEditError(t("issueDetail.editFailed")); }'
		);
		expect(found).toHaveLength(1);
		expect(found[0]).toMatchObject({ kind: "error", text: "Something went wrong" });
	});

	it("scans JSX passed through a component prop", async () => {
		const found = await scanSource(
			TSX,
			'export const A = () => <Portal vnode={<button aria-label="Close">Save</button>} />;'
		);
		expect(found.map((v: { text: string }) => v.text)).toEqual(["Close", "Save"]);
		expect(found.map((v: { kind: string }) => v.kind)).toEqual(["attribute", "text"]);
	});

	it("keeps skipping technical JSX inside a component prop", async () => {
		const found = await scanSource(
			TSX,
			"export const A = () => <Portal vnode={<code>JSON</code>} />;"
		);
		expect(found).toEqual([]);
	});

	it("rejects literal loading text", async () => {
		const found = await scanSource(
			TSX,
			'export const A = () => <Loading text="Loading access…" />;'
		);
		expect(found).toHaveLength(1);
		expect(found[0]).toMatchObject({
			kind: "attribute",
			attribute: "text",
			text: "Loading access…",
		});
	});

	it("scans user-facing meta copy in TSX", async () => {
		const found = await scanSource(
			TSX,
			`export const A = () => (
				<>
					<meta name="description" content="Hello" />
					<meta property="og:title" content="Hello" />
					<meta name="viewport" content="width=device-width" />
				</>
			);`
		);
		expect(found.map((v: { text: string }) => v.text)).toEqual(["Hello", "Hello"]);
	});

	it("does not treat copied content as interface text", async () => {
		const found = await scanSource(
			TSX,
			'export const A = ({ href }) => <CopyButton text={href} label={t("common.copyLink")} />;'
		);
		expect(found).toEqual([]);
	});

	it("does not mistake an internal status-state setter for user-facing copy", async () => {
		const found = await scanSource(
			TSX,
			'function f() { setDraftStatus("loading"); setUpdatingStatus(true); }'
		);
		expect(found).toEqual([]);
	});
});

describe("check-i18n — Astro pages", () => {
	it("rejects literal markup text and user-facing attributes", async () => {
		const found = await scanSource(
			ASTRO,
			'---\nconst x = 1;\n---\n<button aria-label="Close">Save</button>'
		);
		expect(found.map((v: { text: string }) => v.text).sort()).toEqual(["Close", "Save"]);
	});

	it("allows a data-i18n key to keep its English fallback text", async () => {
		const found = await scanSource(
			ASTRO,
			'<button data-i18n="common.save" aria-label={t("common.close")}>Save</button>'
		);
		expect(found).toEqual([]);
	});

	it("allows a data-i18n-attr declaration to keep its English fallback", async () => {
		const found = await scanSource(
			ASTRO,
			'<button aria-label="Close" data-i18n-attr="aria-label:common.close"></button>'
		);
		expect(found).toEqual([]);
	});

	it("scans meta copy but not viewport/theme/robots metadata", async () => {
		const found = await scanSource(
			ASTRO,
			`<meta name="description" content="Hello" />
			 <meta property="og:title" content="Hello" />
			 <meta name="viewport" content="width=device-width" />
			 <meta name="theme-color" content="#007a87" />
			 <meta name="robots" content="noindex" />`
		);
		expect(found.map((v: { text: string }) => v.text)).toEqual(["Hello", "Hello"]);
	});

	it("rejects a literal expression child but accepts t() and dynamic values", async () => {
		const found = await scanSource(ASTRO, '<p>{"Close"}{t("common.close")}{issue.title}</p>');
		expect(found.map((v: { text: string }) => v.text)).toEqual(["Close"]);
	});

	it("rejects literal branches inside an Astro expression", async () => {
		const found = await scanSource(ASTRO, '<button>{busy ? "Saving" : "Save"}</button>');
		expect(found.map((v: { text: string }) => v.text)).toEqual(["Saving", "Save"]);
		expect(found.every((v: { kind: string }) => v.kind === "text")).toBe(true);
	});

	it("rejects literal branches inside a user-facing Astro attribute", async () => {
		const found = await scanSource(ASTRO, '<button aria-label={busy ? "Saving" : "Save"} />');
		expect(found.map((v: { text: string }) => v.text)).toEqual(["Saving", "Save"]);
		expect(found.every((v: { kind: string }) => v.kind === "attribute")).toBe(true);
	});

	it("scans markup inside an Astro conditional expression", async () => {
		const found = await scanSource(ASTRO, "{ok && <button>Save</button>}");
		expect(found.map((v: { text: string }) => v.text)).toEqual(["Save"]);
	});

	it("scans nested markup and literal branches in Astro expressions", async () => {
		const found = await scanSource(
			ASTRO,
			'{ok ? <button>{busy ? "Saving" : "Save"}</button> : <span>Cancel</span>}'
		);
		expect(found.map((v: { text: string }) => v.text).sort()).toEqual(["Cancel", "Save", "Saving"]);
	});

	it("allows t(), user content and technical constants in Astro expressions", async () => {
		const found = await scanSource(
			ASTRO,
			`<button aria-label={t("common.save")}>{t("common.save")}</button>
			 <h1>{issue.title}</h1>
			 <button aria-label={mode === "menu" ? t("common.close") : t("common.save")} />
			 {ok && <button>{t("common.save")}</button>}`
		);
		expect(found).toEqual([]);
	});

	it("ignores inline script and style bodies", async () => {
		const found = await scanSource(
			ASTRO,
			`<script is:inline>var a = "Save";</script>
			 <style>p::after { content: "Save"; }</style>
			 <button>{t("common.save")}</button>`
		);
		expect(found).toEqual([]);
	});

	it("honours a narrow, exact allowlist entry", async () => {
		const brand = await scanSource(ASTRO, "<span>Projektor</span>");
		expect(brand).toHaveLength(1);
		const allowed = await scanSource(ASTRO, "<span>Projektor</span>", [
			{ file: ASTRO, text: "Projektor", reason: "Product name" },
		]);
		expect(allowed).toEqual([]);
	});
});
