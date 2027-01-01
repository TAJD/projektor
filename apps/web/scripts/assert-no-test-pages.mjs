// Fails a build that ships the block editor's test page, or the editor itself, which
// nothing else loads yet. Usage: node assert-no-test-pages.mjs [built-site-dir]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TEST_PAGE_ROUTE, testPagesWanted } from "./test-pages.mjs";

// Strings that survive minification: the page's element id and the editor's class and
// message keys.
const MARKERS = ["block-editor-host", "be-toolbar", "editor.blockActions"];

export function findTestPages(dist) {
	const found = [];
	if (existsSync(join(dist, TEST_PAGE_ROUTE))) found.push(TEST_PAGE_ROUTE);
	for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile() || !/\.(html|js|css)$/.test(entry.name)) continue;
		const path = join(entry.parentPath, entry.name);
		const text = readFileSync(path, "utf8");
		const marker = MARKERS.find((m) => text.includes(m));
		if (marker) found.push(`${path} contains "${marker}"`);
	}
	return found;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const here = dirname(fileURLToPath(import.meta.url));
	const dist = process.argv[2] ?? join(here, "..", "dist");
	if (testPagesWanted() && !process.argv[2]) {
		console.log("assert-no-test-pages: skipped, this is a browser-test build");
	} else {
		const found = findTestPages(dist);
		if (found.length) {
			console.error(`assert-no-test-pages: FAIL\n  ${found.join("\n  ")}`);
			process.exit(1);
		}
		console.log("assert-no-test-pages: OK");
	}
}
