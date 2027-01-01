// Pages that exist only for browser tests. A normal build has no route to them, so neither
// the page nor anything only it imports is built. assert-no-test-pages.mjs proves it.
export const TEST_PAGE_ROUTE = "/block-editor-test";
export const testPagesWanted = () => process.env.BLOCK_EDITOR_TEST_PAGE === "1";

export function testPages() {
	return {
		name: "projektor:test-pages",
		hooks: {
			"astro:config:setup": ({ injectRoute }) => {
				if (!testPagesWanted()) return;
				injectRoute({ pattern: TEST_PAGE_ROUTE, entrypoint: "./src/test-pages/block-editor.astro" });
			},
		},
	};
}
