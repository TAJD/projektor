// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { drawBlocks, renderMd } from "./markdown";

vi.mock("./code-blocks", () => {
	throw new Error("offline");
});

it("leaves code readable when the copy button fails to load", async () => {
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	const page = document.createElement("div");
	page.innerHTML = renderMd("```js\nlet a;\n```");
	await expect(drawBlocks(page)).resolves.toBeDefined();
	expect(warn).toHaveBeenCalledWith("No copy button", expect.anything());
	expect(page.querySelector("pre > code")?.textContent).toBe("let a;\n");
});
