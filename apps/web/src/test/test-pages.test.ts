// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findTestPages } from "../../scripts/assert-no-test-pages.mjs";
import { testPages } from "../../scripts/test-pages.mjs";

const made: string[] = [];

function site(files: Record<string, string>) {
	const dir = mkdtempSync(join(tmpdir(), "site-"));
	made.push(dir);
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, name)), { recursive: true });
		writeFileSync(join(dir, name), text);
	}
	return dir;
}

afterEach(() => {
	vi.unstubAllEnvs();
	for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function routes() {
	const added: string[] = [];
	testPages().hooks["astro:config:setup"]({
		injectRoute: ({ pattern }: { pattern: string }) => added.push(pattern),
	});
	return added;
}

describe("browser-test pages", () => {
	it("are routed only in a browser-test build", () => {
		vi.stubEnv("BLOCK_EDITOR_TEST_PAGE", "");
		expect(routes()).toEqual([]);
		vi.stubEnv("BLOCK_EDITOR_TEST_PAGE", "1");
		expect(routes()).toEqual(["/block-editor-test"]);
	});

	it("are found in a built site", () => {
		const page = site({ "block-editor-test/index.html": "<p></p>" });
		expect(findTestPages(page)).toHaveLength(1);
		const chunk = site({ "_astro/index.abc.js": 'e("div","be-toolbar")' });
		expect(findTestPages(chunk)).toEqual([expect.stringContaining('"be-toolbar"')]);
		expect(findTestPages(site({ "index.html": "<p>home</p>" }))).toEqual([]);
	});

	// The markers are only a check while the editor still contains them.
	it("are recognised by strings the sources hold", () => {
		const read = (file: string) => readFileSync(join(__dirname, "..", file), "utf8");
		expect(read("test-pages/block-editor.astro")).toContain("block-editor-host");
		expect(read("block-editor/toolbar.ts")).toContain("be-toolbar");
		expect(read("block-editor/messages.ts")).toContain("editor.blockActions");
	});
});
