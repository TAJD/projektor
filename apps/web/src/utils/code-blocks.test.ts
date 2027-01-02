// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetI18nClientForTests, initI18n, setLocale } from "../i18n/client";
import { drawBlocks, renderMd, renderMdWithWikilinks } from "./markdown";

const writeText = vi.fn(async (_text: string) => {});

beforeEach(() => {
	writeText.mockClear();
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});

afterEach(() => {
	vi.useRealTimers();
	document.body.innerHTML = "";
});

const fence = (lang: string, source: string) => `\`\`\`${lang}\n${source}\n\`\`\``;

async function draw(markdown: string, render = renderMd): Promise<HTMLElement> {
	const page = document.body.appendChild(document.createElement("div"));
	page.innerHTML = render(markdown);
	await drawBlocks(page);
	return page;
}

const code = (page: Element) => page.querySelector("pre > code") as HTMLElement;
const copy = (page: Element) => page.querySelector("button") as HTMLButtonElement;

describe("colouring", () => {
	it.each([
		["ts", "const a = 1;"],
		["BASH", 'echo "$HOME"'],
		["sh", "ls # files"],
		["yml", "a: true"],
		["dockerfile", "FROM node\nRUN echo hi"],
		["html", '<p class="a">hi</p>'],
		["c#", "var a = 1;"],
	])("colours %s without changing its text", async (lang, source) => {
		const page = await draw(fence(lang, source));
		expect(code(page).querySelector("[class^='hljs-']")).not.toBeNull();
		expect(code(page).textContent).toBe(`${source}\n`);
	});

	it.each(["", "text", "nonsense", "constructor", "__proto__"])(
		"leaves a block marked '%s' plain",
		async (lang) => {
			const page = await draw(fence(lang, "const a = 1;"));
			expect(code(page).children).toHaveLength(0);
			expect(copy(page)).not.toBeNull();
		}
	);

	it("colours code in lists, quotes and callouts", async () => {
		const page = await draw(
			"- item\n\n  ```js\n  let a = 1;\n  ```\n\n> ```js\n> let b = 2;\n> ```\n\n> [!TIP]\n> ```js\n> let c = 3;\n> ```"
		);
		expect(page.querySelectorAll("code .hljs-keyword")).toHaveLength(3);
		expect(page.querySelectorAll("button")).toHaveLength(3);
	});

	it("does a block once however often the page is drawn", async () => {
		const page = await draw(fence("js", "let a = 1;"));
		const coloured = code(page).innerHTML;
		await Promise.all([drawBlocks(page), drawBlocks(page)]);
		expect(code(page).innerHTML).toBe(coloured);
		expect(page.querySelectorAll("button")).toHaveLength(1);
	});

	// Colouring is one task that cannot be broken up, and a very long one freezes the page.
	it("leaves a very long block plain", async () => {
		const source = "let a = 1;\n".repeat(3000);
		const page = await draw(fence("js", source.trimEnd()));
		expect(code(page).children).toHaveLength(0);
		expect(copy(page)).not.toBeNull();
	});

	it("keeps markup in code as text", async () => {
		const source = "<img src=x onerror=alert(1)></code></pre><script>alert(2)</script>";
		for (const lang of ["html", "js", "md", ""]) {
			const page = await draw(fence(lang, source));
			expect(page.querySelector("img, script, [onerror]")).toBeNull();
			expect(code(page).textContent).toBe(`${source}\n`);
		}
	});

	it("leaves a diagram alone", async () => {
		const page = document.body.appendChild(document.createElement("div"));
		page.innerHTML = renderMd(fence("mermaid", "graph LR\n  A --> B"));
		page.style.display = "none";
		await drawBlocks(page);
		expect(page.querySelector("button")).toBeNull();
	});
});

describe("copy button", () => {
	it("copies exactly the source", async () => {
		const source = 'all:\n\techo "&amp; <b>"  \n\n\tdone';
		const page = await draw(fence("make", source));
		copy(page).click();
		expect(writeText).toHaveBeenCalledWith(source);
	});

	it("is a named button that says it copied, then resets", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const page = document.body.appendChild(document.createElement("div"));
		page.innerHTML = renderMd(fence("", "a"));
		await drawBlocks(page);
		const status = page.querySelector("[role='status']") as HTMLElement;
		expect(copy(page).type).toBe("button");
		expect(copy(page).textContent).toBe("Copy");
		expect(status.textContent).toBe("");
		copy(page).click();
		await vi.advanceTimersByTimeAsync(0);
		expect(status.textContent).toBe("Copied");
		expect(copy(page).textContent).toBe("Copied");
		await vi.advanceTimersByTimeAsync(2000);
		expect(status.textContent).toBe("");
		expect(copy(page).textContent).toBe("Copy");
	});

	it("does not claim to have copied when the browser refuses", async () => {
		writeText.mockRejectedValueOnce(new Error("denied"));
		const page = await draw(fence("", "a"));
		copy(page).click();
		await Promise.resolve();
		expect(copy(page).textContent).toBe("Copy");
	});

	it("is labelled in the reader's language and follows a change", async () => {
		initI18n();
		await setLocale("tr");
		const page = await draw(fence("", "a"));
		expect(copy(page).textContent).toBe("Kopyala");
		await setLocale("en");
		expect(copy(page).textContent).toBe("Copy");
		__resetI18nClientForTests();
		localStorage.clear();
	});
});

describe("wiki links and code", () => {
	const shell = "if [[ -f x ]]; then echo; fi";

	it.each([
		fence("bash", shell),
		`~~~\n${shell}\n~~~`,
		`- item\n\n  \`\`\`\n  ${shell}\n  \`\`\``,
		`> \`\`\`\n> ${shell}\n> \`\`\``,
		`- \`\`\`\n  ${shell}\n  \`\`\``,
		`Run \`${shell}\` first.`,
		`\`\`\`\n${shell}`,
	])("leaves [[ ]] in code as written: %j", async (markdown) => {
		const page = await draw(markdown, (md) => renderMdWithWikilinks(md, []));
		expect(page.querySelector("code")?.textContent?.trim()).toBe(shell);
	});

	it("still resolves links around code", async () => {
		const page = await draw("[[One]] `a` [[One|two]]\n\n```\nx\n```\n\n[[One]]", (md) =>
			renderMdWithWikilinks(md, [{ title: "One", slug: "one" }])
		);
		expect(page.querySelectorAll("a[href='/wiki/one']")).toHaveLength(3);
	});
});
