// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderMd, renderMdWithWikilinks, stripFrontmatter, stripLeadingTitle } from "./markdown";

// PROJ-488 (R6): frontmatter is metadata, not prose — the rendered view drops it.
describe("stripFrontmatter", () => {
	it("removes a leading YAML frontmatter block", () => {
		const md = "---\ntype: runbook\ntags: [ops]\n---\n# Heading\n\nBody.";
		expect(stripFrontmatter(md)).toBe("# Heading\n\nBody.");
	});

	it("is CRLF-tolerant", () => {
		expect(stripFrontmatter("---\r\ntype: adr\r\n---\r\nBody.")).toBe("Body.");
	});

	it("leaves content without a leading frontmatter block untouched", () => {
		const md = "# Heading\n\nBody.\n\n---\n";
		expect(stripFrontmatter(md)).toBe(md);
	});

	it("does not strip a block that isn't at the very start", () => {
		const md = "Intro.\n\n---\ntype: runbook\n---\n";
		expect(stripFrontmatter(md)).toBe(md);
	});
});

describe("renderMd — XSS sanitization", () => {
	it("strips <script> tags", () => {
		const html = renderMd("hello <script>alert(1)</script> world");
		expect(html).not.toContain("<script");
		expect(html).not.toContain("alert(1)");
		expect(html).toContain("hello");
		expect(html).toContain("world");
	});

	it("removes inline event handlers", () => {
		const html = renderMd('<img src="x" onerror="alert(1)">');
		expect(html.toLowerCase()).not.toContain("onerror");
		expect(html).not.toContain("alert(1)");
	});

	it("removes a div with an onclick handler attribute", () => {
		const html = renderMd('<div onclick="steal()">click</div>');
		expect(html.toLowerCase()).not.toContain("onclick");
		expect(html).not.toContain("steal()");
	});

	it("neutralizes javascript: hrefs", () => {
		const html = renderMd('<a href="javascript:alert(1)">x</a>');
		expect(html.toLowerCase()).not.toContain("javascript:");
	});

	it("strips a malicious SVG onload payload", () => {
		const html = renderMd('<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>');
		expect(html.toLowerCase()).not.toContain("javascript:");
		expect(html).not.toContain("alert(1)");
	});

	it("strips an <iframe> injection", () => {
		const html = renderMd('<iframe src="https://evil.example"></iframe>');
		expect(html.toLowerCase()).not.toContain("<iframe");
	});
});

// PROJ-605: wrapping in a div (not `display: block` on <table> itself) keeps the
// table's own display: table intact, so consumers' CSS can size the wrapper for
// scroll without shrinking a narrow table to content width.
describe("renderMd — table rendering (PROJ-605)", () => {
	it("wraps a rendered table in a .table-scroll div", () => {
		const html = renderMd("| A | B |\n| --- | --- |\n| 1 | 2 |\n");
		const wrapStart = html.indexOf('<div class="table-scroll">');
		expect(wrapStart).toBeGreaterThan(-1);
		const tableStart = html.indexOf("<table", wrapStart);
		expect(tableStart).toBeGreaterThan(wrapStart);
		const closeTableEnd = html.indexOf("</table>") + "</table>".length;
		expect(html.slice(closeTableEnd).trim()).toBe("</div>");
	});
});

describe("renderMd — legitimate markdown still renders", () => {
	it("renders bold and italic", () => {
		const html = renderMd("**bold** and _italic_");
		expect(html).toContain("<strong>bold</strong>");
		expect(html).toContain("<em>italic</em>");
	});

	it("renders a safe link with its href intact", () => {
		const html = renderMd("[example](https://example.com)");
		expect(html).toContain('href="https://example.com"');
		expect(html).toContain(">example</a>");
	});

	it("renders fenced code blocks", () => {
		const html = renderMd("```\nconst x = 1;\n```");
		expect(html).toContain("<code");
		expect(html).toContain("const x = 1;");
	});

	it("renders lists", () => {
		const html = renderMd("- one\n- two");
		expect(html).toContain("<ul>");
		expect(html).toContain("<li>one</li>");
		expect(html).toContain("<li>two</li>");
	});
});

describe("renderMd — mermaid code blocks", () => {
	it('renders a ```mermaid fence as a <pre class="mermaid"> placeholder', () => {
		const html = renderMd("```mermaid\ngraph TD\n    A --> B\n```");
		expect(html).toContain('<pre class="mermaid">');
		expect(html).toContain("graph TD");
		expect(html).toContain("A --&gt; B");
	});

	it("does not treat other languages as mermaid", () => {
		const html = renderMd("```js\nconst x = 1;\n```");
		expect(html).not.toContain('class="mermaid"');
		expect(html).toContain("<code");
	});

	it("survives DOMPurify sanitization intact", () => {
		const html = renderMd("```mermaid\ngraph TD\n    A[<script>alert(1)</script>] --> B\n```");
		expect(html).toContain('<pre class="mermaid">');
		expect(html).not.toContain("<script");
	});
});

describe("renderMermaidDiagrams", () => {
	// Every import that draws registers a theme observer on documentElement; one left
	// connected redraws into a later test's mock, so all of them are tracked.
	beforeEach(() => {
		vi.stubGlobal(
			"MutationObserver",
			class extends MutationObserver {
				constructor(callback: MutationCallback) {
					super(callback);
					observers.push(this);
				}
			}
		);
	});

	it("hydrates pre.mermaid nodes via mermaid.run", async () => {
		const run = vi.fn().mockResolvedValue(undefined);
		const initialize = vi.fn();
		vi.doMock("mermaid", () => ({ default: { initialize, run } }));
		vi.resetModules();
		const { renderMermaidDiagrams: renderWithMock } = await import("./markdown");

		const container = document.createElement("div");
		container.innerHTML = '<pre class="mermaid">graph TD\nA --> B</pre>';
		document.body.appendChild(container);

		await renderWithMock(container);

		expect(initialize).toHaveBeenCalled();
		expect(initialize).toHaveBeenCalledWith({ startOnLoad: false, theme: "neutral" });
		expect(run).toHaveBeenCalledTimes(1);
		expect(run.mock.calls[0][0].nodes).toHaveLength(1);

		vi.doUnmock("mermaid");
		vi.resetModules();
	});

	const observers: MutationObserver[] = [];

	async function withMermaid(run: ReturnType<typeof vi.fn>, initialize = vi.fn()) {
		vi.doMock("mermaid", () => ({ default: { initialize, run } }));
		vi.resetModules();
		const mod = await import("./markdown");
		const container = document.createElement("div");
		container.innerHTML = '<pre class="mermaid">graph TD\nA --> B</pre>';
		document.body.appendChild(container);
		return { render: mod.renderMermaidDiagrams, container, initialize };
	}

	afterEach(() => {
		for (const observer of observers.splice(0)) observer.disconnect();
		vi.unstubAllGlobals();
		document.documentElement.removeAttribute("data-theme");
		document.body.innerHTML = "";
		vi.doUnmock("mermaid");
		vi.resetModules();
		vi.restoreAllMocks();
	});

	it("uses mermaid's dark theme when the app theme is dark", async () => {
		document.documentElement.setAttribute("data-theme", "dark");
		const { render, container, initialize } = await withMermaid(vi.fn());
		await render(container);
		expect(initialize).toHaveBeenCalledWith({ startOnLoad: false, theme: "dark" });
	});

	it("re-draws from the original source when the theme is toggled", async () => {
		const run = vi.fn().mockImplementation(async ({ nodes }: { nodes: HTMLElement[] }) => {
			nodes[0].innerHTML = "<svg></svg>";
		});
		const { render, container, initialize } = await withMermaid(run);
		await render(container);
		await render(container);
		expect(run).toHaveBeenCalledTimes(1);

		document.documentElement.setAttribute("data-theme", "dark");
		await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
		expect(initialize).toHaveBeenLastCalledWith({ startOnLoad: false, theme: "dark" });
		expect(container.querySelector("pre.mermaid")?.getAttribute("data-mermaid-src")).toBe(
			"graph TD\nA --> B"
		);
	});

	it("leaves diagrams inside a display:none ancestor unrendered until they are shown", async () => {
		const run = vi.fn().mockImplementation(async ({ nodes }: { nodes: HTMLElement[] }) => {
			nodes[0].innerHTML = "<svg></svg>";
		});
		const { render, container } = await withMermaid(run);
		container.style.display = "none";
		await render(container);
		expect(run).not.toHaveBeenCalled();

		container.style.display = "";
		await render(container);
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("serialises overlapping renders so a second call never resets a node mid-draw", async () => {
		let active = 0;
		let overlapped = false;
		const run = vi.fn().mockImplementation(async () => {
			active++;
			if (active > 1) overlapped = true;
			await new Promise((r) => setTimeout(r, 5));
			active--;
		});
		const { render, container } = await withMermaid(run);
		const first = render(container);
		await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
		document.documentElement.setAttribute("data-theme", "dark");
		const second = render(container);
		await Promise.all([first, second]);
		expect(overlapped).toBe(false);
		expect(run).toHaveBeenCalledTimes(2);
	});

	it("keeps the source, shows a note and warns when a diagram fails to render", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const run = vi.fn().mockRejectedValue(new Error("Parse error on line 2\nExpecting 'X'"));
		const { render, container } = await withMermaid(run);

		await expect(render(container)).resolves.toBeUndefined();

		expect(container.querySelector("pre.mermaid")?.textContent).toBe("graph TD\nA --> B");
		const note = container.querySelector(".mermaid-error");
		expect(note?.textContent).toBe("Diagram failed to render: Parse error on line 2");
		expect(warn).toHaveBeenCalled();
	});

	it("still draws the diagram after one that fails", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const run = vi
			.fn()
			.mockRejectedValueOnce(new Error("Parse error"))
			.mockImplementation(async ({ nodes }: { nodes: HTMLElement[] }) => {
				nodes[0].innerHTML = "<svg></svg>";
			});
		const { render, container } = await withMermaid(run);
		container.insertAdjacentHTML("beforeend", '<pre class="mermaid">graph TD\nC --> D</pre>');

		await render(container);

		const [broken, drawn] = container.querySelectorAll("pre.mermaid");
		expect(broken.textContent).toBe("graph TD\nA --> B");
		expect(drawn.querySelector("svg")).not.toBeNull();
	});

	it("shows the same note when the mermaid chunk fails to load", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.doMock("mermaid", () => {
			throw new Error("Failed to fetch dynamically imported module");
		});
		vi.resetModules();
		const { renderMermaidDiagrams: render } = await import("./markdown");
		const container = document.createElement("div");
		container.innerHTML = '<pre class="mermaid">graph TD\nA --> B</pre>';

		await expect(render(container)).resolves.toBeUndefined();

		expect(container.querySelector(".mermaid-error")?.textContent).toContain(
			"Diagram failed to render"
		);
		expect(container.querySelector("pre.mermaid")?.textContent).toBe("graph TD\nA --> B");
	});

	it("does nothing (no import) when there are no mermaid blocks", async () => {
		const run = vi.fn();
		vi.doMock("mermaid", () => ({ default: { initialize: vi.fn(), run } }));
		vi.resetModules();
		const { renderMermaidDiagrams: renderWithMock } = await import("./markdown");

		const container = document.createElement("div");
		container.innerHTML = "<p>no diagrams here</p>";

		await renderWithMock(container);

		expect(run).not.toHaveBeenCalled();

		vi.doUnmock("mermaid");
		vi.resetModules();
	});
});

describe("renderMd — link card placeholders (PROJ-1036)", () => {
	it("marks a paragraph that is only a bare URL", () => {
		const div = document.createElement("div");
		div.innerHTML = renderMd("https://example.com/a?b=1&c=2");
		const card = div.querySelector<HTMLElement>("[data-link-card]");
		expect(card?.dataset.linkCard).toBe("https://example.com/a?b=1&c=2");
		expect(card?.querySelector("a")?.getAttribute("href")).toBe("https://example.com/a?b=1&c=2");
	});

	it("marks an angle-bracket autolink too", () => {
		expect(renderMd("<https://example.com>")).toContain("data-link-card");
	});

	it.each([
		"see https://example.com for more",
		"[Example](https://example.com)",
		"- https://example.com",
		"`https://example.com`",
		"mailto:me@example.com",
	])("leaves %j as an ordinary link or text", (md) => {
		expect(renderMd(md)).not.toContain("data-link-card");
	});
});

describe("stripLeadingTitle", () => {
	it("drops a leading # heading that repeats the page title (case-insensitive)", () => {
		expect(stripLeadingTitle("# Launch plan\n\nBody", "Launch Plan").trim()).toBe("Body");
	});
	it("keeps a leading heading that differs from the title", () => {
		expect(stripLeadingTitle("# Overview\n\nBody", "Launch plan")).toBe("# Overview\n\nBody");
	});
	it("keeps ## headings and bodies without a heading", () => {
		expect(stripLeadingTitle("## Launch plan\nx", "Launch plan")).toBe("## Launch plan\nx");
		expect(stripLeadingTitle("Body", "Launch plan")).toBe("Body");
	});
	it("handles a title-only body", () => {
		expect(stripLeadingTitle("# Launch plan", "Launch plan")).toBe("");
	});
});

describe("renderMd — blocks it does not know (PROJ-1303)", () => {
	const parse = (md: string) => {
		const div = document.createElement("div");
		div.innerHTML = renderMd(md);
		return div;
	};

	it("shows an unknown fence as a plain code block", () => {
		const div = parse("```kanban\ntodo: <b>water plants</b>\n```");
		expect(div.querySelector("pre > code")?.textContent).toBe("todo: <b>water plants</b>\n");
		expect(div.querySelector("pre")?.className).toBe("");
		expect(div.querySelector("b")).toBeNull();
	});

	it.each([
		'```mermaid\n<img src="x" onerror="alert(1)">\n```',
		'```kanban\n<img src="x" onerror="alert(1)">\n```',
	])("keeps markup inside %j as text", (md) => {
		const div = parse(md);
		expect(div.querySelector("img")).toBeNull();
		expect(div.textContent).toContain('onerror="alert(1)"');
	});

	it("does not let a bare URL break out of the link card's attribute", () => {
		const div = parse('<https://example.com/"onmouseover="alert(1)>');
		expect(div.querySelector("[data-link-card]")).not.toBeNull();
		expect(div.querySelector("[onmouseover]")).toBeNull();
	});
});

describe("renderMdWithWikilinks", () => {
	const pages = [{ title: "New title", slug: "page-1" }];
	const links = [{ text: "Old title", slug: "page-1" }];
	const parse = (md: string) => {
		const div = document.createElement("div");
		div.innerHTML = renderMdWithWikilinks(md, pages, links);
		return div;
	};

	it.each([
		["[[Old title]]", "Old title"],
		["[[old TITLE|the page]]", "the page"],
		["[[New title]]", "New title"],
	])("opens the page for %s", (md, label) => {
		const a = parse(md).querySelector("a");
		expect(a?.getAttribute("href")).toBe("/wiki/page-1");
		expect(a?.textContent).toBe(label);
	});

	// Backticks that Markdown doesn't pair must not hide the link between them.
	it.each([
		"- stray ` tick\n- see [[New title]]\n- stray ` tick",
		"| a | b | c |\n|---|---|---|\n| a ` | [[New title]] | b ` |",
		"\\` [[New title]] \\`",
		"# a `\n[[New title]] `b`",
	])("resolves a link between unpaired backticks: %j", (md) => {
		expect(parse(md).querySelector("a")?.getAttribute("href")).toBe("/wiki/page-1");
	});

	it.each([
		["a table", "| [[New title\\|label]] | x |\n|---|---|", "th a"],
		["a table row", "| a | b |\n|---|---|\n| [[New title\\|label]] | x |", "td a"],
		["a table, with a bare pipe", "| a | b |\n|---|---|\n| [[New title|label]] | x |", "td a"],
		["a callout", "> [!NOTE]\n> [[New title|label]]", ".callout a"],
		["a heading", "## About [[New title|label]]", "h2 a"],
		["bold text", "**see [[New title|label]]**", "strong a"],
	])("resolves a link in %s", (_where, md, selector) => {
		const a = parse(md).querySelector(selector);
		expect(a?.getAttribute("href")).toBe("/wiki/page-1");
		expect(a?.textContent).toBe("label");
	});

	it.each([
		"    [[New title|label]]",
		"Run `[[New title|label]]`.",
		"```\n| [[New title|label]] |\n```",
	])("leaves a link in code as written: %j", (md) => {
		expect(parse(md).querySelector("code")?.textContent?.trim()).toContain("[[New title|label]]");
		expect(parse(md).querySelector("a")).toBeNull();
	});

	it("formats a link's label as Markdown", () => {
		expect(parse("[[New title|**bold**]]").querySelector("a strong")?.textContent).toBe("bold");
	});

	it.each(["see http://example.com", "user@example.com"])(
		"keeps an address in a title part of the one link: %s",
		(title) => {
			const div = parse(`[[${title}]]`);
			expect([...div.querySelectorAll("a")].map((a) => a.textContent)).toEqual(["+"]);
		}
	);

	it("does not run script from a link's title or label", () => {
		const div = parse('[[<img src=x onerror="alert(1)">|<script>alert(2)</script>]]');
		expect(div.querySelector("[onerror], script")).toBeNull();
	});

	it("offers to create a page no link leads to", () => {
		const div = parse("[[Nowhere]]");
		expect(div.querySelector(".wiki-link-broken a")?.getAttribute("href")).toBe(
			"?createTitle=Nowhere"
		);
	});
});
