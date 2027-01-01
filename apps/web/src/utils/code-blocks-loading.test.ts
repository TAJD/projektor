// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { drawBlocks, renderMd } from "./markdown";

const loaded = vi.hoisted(() => ({ highlighter: 0 }));
vi.mock("highlight.js/lib/core", async (original) => {
	loaded.highlighter += 1;
	return original();
});
vi.mock("highlight.js/lib/languages/ruby", () => {
	throw new Error("offline");
});

async function draw(markdown: string): Promise<HTMLElement> {
	const page = document.createElement("div");
	page.innerHTML = renderMd(markdown);
	await drawBlocks(page);
	return page;
}

describe("loading the highlighter", () => {
	it("downloads nothing for a page with no code that names a language", async () => {
		await draw("Text, `inline` and\n\n```\nplain\n```");
		expect(loaded.highlighter).toBe(0);
	});

	it("leaves code readable and copyable when a language fails to load", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const page = await draw("```ruby\nputs 1\n```\n\n```js\nlet a;\n```");
		expect(page.querySelector("code.language-ruby")?.textContent).toBe("puts 1\n");
		expect(page.querySelector("code.language-js .hljs-keyword")).not.toBeNull();
		expect(page.querySelectorAll("button")).toHaveLength(2);
	});
});
