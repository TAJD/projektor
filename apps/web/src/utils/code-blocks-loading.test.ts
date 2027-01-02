// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { drawBlocks, renderMd } from "./markdown";

const loaded = vi.hoisted(() => ({ copyButton: 0, highlighter: 0 }));
vi.mock("./code-blocks", async (original) => {
	loaded.copyButton += 1;
	return original();
});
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

describe("loading code blocks", () => {
	it("downloads nothing for a page with no code block", async () => {
		await draw("Text and `inline` code.");
		expect(loaded).toEqual({ copyButton: 0, highlighter: 0 });
	});

	it("downloads no highlighter for code that names no language", async () => {
		await draw("```\nplain\n```");
		expect(loaded).toEqual({ copyButton: 1, highlighter: 0 });
	});

	it("leaves code readable and copyable when a language fails to load", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const page = await draw("```ruby\nputs 1\n```\n\n```js\nlet a;\n```");
		expect(page.querySelector("code.language-ruby")?.textContent).toBe("puts 1\n");
		expect(page.querySelector("code.language-js .hljs-keyword")).not.toBeNull();
		expect(page.querySelectorAll("button")).toHaveLength(2);
	});
});
