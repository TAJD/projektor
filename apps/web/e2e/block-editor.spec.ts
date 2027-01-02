import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// The block editor on its test page, which only the e2e build has (see astro.config.mjs).
// All content here is made up.

const PAGES = [
	{ title: "Garden notes", slug: "garden-notes" },
	{ title: "A page with a much longer title than a narrow phone can show on one line", slug: "long" },
];

const SIMPLE = "# Tools\n\nSharpen the shears.\n\n- spade\n- rake\n";

const RICH = [
	"# Tools",
	"Sharpen the shears before the first cut.",
	"| Tool | Where |\n|---|---|\n| spade | shed |",
	"```mermaid\ngraph LR\n  A --> B\n```",
	"- [ ] oil the hinges\n- [x] sweep",
	`${"unbroken".repeat(20)} then words.`,
	"```\nconst aLongLine = 'that does not wrap and has to scroll inside its own box, not the page';\n```",
].join("\n\n");

type TestWindow = Window & {
	blockEditorInput?: { markdown: string; pages: typeof PAGES };
	blockEditor?: { markdown: () => string };
	cspViolations: string[];
	attacked?: boolean;
};

async function openEditor(page: Page, markdown: string, pages = PAGES) {
	await page.addInitScript(
		(input) => {
			const own = window as unknown as TestWindow;
			own.blockEditorInput = input;
			own.cspViolations = [];
			document.addEventListener("securitypolicyviolation", (event) => {
				own.cspViolations.push(`${event.violatedDirective} ${event.blockedURI}`);
			});
		},
		{ markdown, pages },
	);
	await page.goto("/block-editor-test/");
	const content = page.getByRole("textbox", { name: "Page content" });
	await expect(content).toBeVisible();
	return content;
}

const markdownOf = (page: Page) =>
	page.evaluate(() => (window as unknown as TestWindow).blockEditor?.markdown());

const violations = (page: Page) =>
	page.evaluate(() => (window as unknown as TestWindow).cspViolations);

const focusInEditor = (page: Page) =>
	page.evaluate(() => Boolean(document.activeElement?.closest(".be")));

/** Controls smaller than 44px, menus or content that reach past the screen. */
const layoutFaults = (page: Page) =>
	page.evaluate(() => {
		const faults: string[] = [];
		const width = document.documentElement.clientWidth;
		if (document.documentElement.scrollWidth > width) faults.push("the page scrolls sideways");
		const controls = ".be button, .be input, .be textarea, .be-menu-item, .be label:has(input)";
		for (const node of document.querySelectorAll<HTMLElement>(controls)) {
			const box = node.getBoundingClientRect();
			if (!box.width || node.matches('input[type="checkbox"]')) continue;
			const name = node.getAttribute("aria-label") ?? node.textContent?.trim() ?? node.tagName;
			if (box.width < 43.5 || box.height < 43.5)
				faults.push(`${name} is ${box.width}x${box.height}`);
		}
		for (const menu of document.querySelectorAll<HTMLElement>(".be-menu")) {
			const box = menu.getBoundingClientRect();
			if (!box.width) continue;
			if (box.left < 0 || box.right > width || box.top < 0 || box.bottom > window.innerHeight)
				faults.push(`menu at ${box.left},${box.top} to ${box.right},${box.bottom}`);
		}
		return faults;
	});

test("opens Markdown unchanged, draws tables and diagrams, and breaks no policy", async ({
	page,
}) => {
	const content = await openEditor(page, RICH);
	await expect(content.getByRole("table")).toBeVisible();
	await expect(content.locator(".be-raw svg")).toBeVisible();
	expect(await markdownOf(page)).toBe(RICH);
	expect(await layoutFaults(page)).toEqual([]);
	expect(await violations(page)).toEqual([]);
});

test("is written in, rearranged and left by keyboard alone", async ({ page }) => {
	const content = await openEditor(page, SIMPLE);
	const status = page.locator(".be").getByRole("status");
	await page.getByRole("button", { name: "Bold" }).focus();
	await page.keyboard.press("Tab");
	await expect(content).toBeFocused();

	// A new block after the heading, from the "/" menu.
	await page.keyboard.press("End");
	await page.keyboard.press("Enter");
	await page.keyboard.type("/quote");
	const menu = page.getByRole("listbox", { name: "Insert a block" });
	await expect(menu.getByRole("option", { name: "Quote" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await page.keyboard.press("Enter");
	await expect(menu).toBeHidden();
	await page.keyboard.type("Ask [[gard");
	await expect(
		page.getByRole("listbox", { name: "Link to a page" }).getByRole("option"),
	).toHaveText(/Garden notes/);
	await page.keyboard.press("Enter");
	expect(await markdownOf(page)).toContain("> Ask [[Garden notes]]");

	await page.keyboard.press("Alt+Shift+ArrowDown");
	await expect(status).toHaveText("Block moved to position 3 of 4.");
	expect(await markdownOf(page)).toBe(
		"# Tools\n\nSharpen the shears.\n\n> Ask [[Garden notes]]\n\n- spade\n- rake\n",
	);

	// The toolbar: one tab stop, arrows within it, and the block menu.
	await page.keyboard.press("Alt+F10");
	await expect(page.getByRole("button", { name: "Bold" })).toBeFocused();
	await page.keyboard.press("End");
	await page.keyboard.press("Enter");
	await expect(page.getByRole("menuitem", { name: "Move up" })).toBeFocused();
	await page.keyboard.press("End");
	await page.keyboard.press("Enter");
	await expect(status).toHaveText("Block deleted.");
	expect(await markdownOf(page)).toBe(SIMPLE);

	await content.focus();
	await page.keyboard.press("Escape");
	await expect(status).toHaveText("Press Tab to leave the editor.");
	await page.keyboard.press("Tab");
	expect(await focusInEditor(page)).toBe(false);
	expect(await violations(page)).toEqual([]);
});

test("Home reaches the start of the page straight after a click (PROJ-1369)", async ({ page }) => {
	const content = await openEditor(page, SIMPLE);
	// Held still, so that the press always counts as straight after.
	await page.clock.setFixedTime(new Date());
	await content.getByText("Tools").click();
	await expect(content).toBeFocused();
	// The editor checks the caret 20 ms after focus. This timer is set later, so it ends later.
	await page.evaluate(() => new Promise((done) => setTimeout(done, 20)));
	await page.keyboard.press("Home");
	await page.keyboard.type("Old ");
	expect(await markdownOf(page)).toContain("# Old Tools\n");
});

test("makes a link from the toolbar and refuses a javascript: one", async ({ page }) => {
	const content = await openEditor(page, "Read the manual.\n");
	await content.getByText("Read the manual.").dblclick({ position: { x: 5, y: 5 } });
	await page.getByRole("button", { name: "Link" }).click();
	const address = page.getByRole("textbox", { name: "Link address" });
	await address.fill("javascript:alert(1)");
	await address.press("Enter");
	await expect(page.getByRole("alert")).toContainText("web or email address");
	await address.fill("https://example.com/manual");
	await address.press("Enter");
	expect(await markdownOf(page)).toBe("[Read](https://example.com/manual) the manual.\n");
});

test("pasted rich text keeps its formatting and loses anything that runs", async ({ page }) => {
	const content = await openEditor(page, "");
	await content.focus();
	await content.evaluate((node) => {
		const data = new DataTransfer();
		data.setData(
			"text/html",
			'<h2>Pasted</h2><p onclick="window.attacked=true"><b>bold</b> <a href="javascript:window.attacked=true">go</a>' +
				'<img src="x" onerror="window.attacked=true"><script>window.attacked=true</script></p>',
		);
		node.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
	});
	await expect(content.getByRole("heading", { name: "Pasted" })).toBeVisible();
	const markdown = await markdownOf(page);
	expect(markdown).toContain("## Pasted\n\n**bold** go");
	expect(markdown).not.toMatch(/javascript|onerror|onclick|attacked/);
	expect(await page.evaluate(() => (window as unknown as TestWindow).attacked)).toBeUndefined();
});

/** A paste with only text/plain on the clipboard, into the focused text. */
const pasteText = (page: Page, text: string) =>
	page.evaluate((text) => {
		const data = new DataTransfer();
		data.setData("text/plain", text);
		document.activeElement?.dispatchEvent(
			new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
		);
	}, text);

const PLAN = "## Plan\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |";

test("reads pasted plain Markdown as Markdown, and Ctrl+Shift+V as text", async ({ page }) => {
	const content = await openEditor(page, "");
	await content.focus();
	await pasteText(page, PLAN);
	await expect(content.getByRole("heading", { name: "Plan" })).toBeVisible();
	await expect(content.getByRole("table")).toBeVisible();
	expect(await markdownOf(page)).toBe(PLAN.replace("|---|---|", "| --- | --- |"));
	await page.keyboard.press("ControlOrMeta+z");
	expect(await markdownOf(page)).toBe("");

	// Shift is still down when the browser delivers the paste.
	await page.keyboard.down("Shift");
	await pasteText(page, "## Plan");
	await page.keyboard.up("Shift");
	await expect(content.getByRole("heading")).toHaveCount(0);
	await expect(content).toContainText("## Plan");
});

/** Where the top bar, the toolbar and the caret's line are on screen. */
const positions = (page: Page) =>
	page.evaluate(() => {
		const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
		const range = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null;
		const node = range?.startContainer;
		const line = (node instanceof Element ? node : node?.parentElement)?.getBoundingClientRect();
		return {
			topbar: box(".app-topbar").bottom,
			toolbar: box(".be-toolbar").top,
			toolbarBottom: box(".be-toolbar").bottom,
			line: line ? { top: line.top, bottom: line.bottom } : null,
			menu: document.querySelector(".be-menu[role=listbox]")?.getBoundingClientRect().toJSON(),
		};
	});

const LONG = Array.from({ length: 60 }, (_, i) => `Row ${i + 1} of the bed.`).join("\n\n");

test("the toolbar takes the top bar's place when it hides", async ({ page }) => {
	await openEditor(page, LONG);
	await page.mouse.move(100, 300);
	await page.evaluate(() => window.scrollTo(0, 600));
	// The bar slides; wait for both to arrive.
	await expect.poll(async () => (await positions(page)).toolbar).toBe(0);
	await page.evaluate(() => window.scrollTo(0, 500));
	await expect.poll(async () => (await positions(page)).topbar).toBe(60);
	await expect.poll(async () => (await positions(page)).toolbar).toBe(60);
});

test.describe("the line being typed on a 390px screen @mobile", () => {
	test.use({ viewport: { width: 390, height: 844 } });

	test("stays below the toolbar, clear of the / menu", async ({ page }) => {
		const content = await openEditor(page, LONG);
		// Scrolled so that the tapped paragraph is just under the toolbar's place.
		await content.getByText("Row 20 of the bed.").evaluate((node) => {
			window.scrollTo(0, window.scrollY + node.getBoundingClientRect().top - 10);
		});
		await expect.poll(async () => (await positions(page)).toolbar).toBe(0);
		await content.focus();
		await content.getByText("Row 20 of the bed.").evaluate((node) => {
			window.getSelection()?.collapse(node.firstChild, 0);
		});
		await page.keyboard.press("End");
		await page.keyboard.press("Enter");
		await page.keyboard.type("/");
		expect(await markdownOf(page)).toContain("Row 20 of the bed.\n\n/\n\nRow 21");
		await expect(page.getByRole("listbox", { name: "Insert a block" })).toBeVisible();
		await expect
			.poll(async () => {
				const at = await positions(page);
				const line = at.line!;
				const covered = at.menu.top < line.bottom - 1 && at.menu.bottom > line.top + 1;
				return line.top >= at.toolbarBottom - 1 && !covered && at.menu.top >= at.toolbarBottom - 1;
			})
			.toBe(true);
		expect(await layoutFaults(page)).toEqual([]);
	});
});

const BEDS = "| Crop | Row |\n|---|---:|\n| leek | 1 |\n| kale | 2 |";

test("edits a table, adds rows and gets around it by keyboard alone", async ({ page }) => {
	const content = await openEditor(page, BEDS);
	await expect(content.getByRole("columnheader", { name: "Crop" })).toBeVisible();
	await content.focus();

	// The table is all there is: arrows still get the caret in front of it.
	await page.keyboard.press("ArrowUp");
	await page.keyboard.type("Above");
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("End");
	await page.keyboard.type("!");
	await page.keyboard.press("Tab");
	await page.keyboard.press("Tab");
	await page.keyboard.press("End");
	await page.keyboard.type("s");
	await page.keyboard.press("Enter");
	await page.keyboard.press("End");
	await page.keyboard.type("|x");
	expect(await markdownOf(page)).toBe(
		"Above\n\n| Crop! | Row |\n|---|---:|\n| leeks | 1 |\n| kale\\|x | 2 |",
	);

	await page.keyboard.press("Alt+F10");
	await page.keyboard.press("End");
	await expect(page.getByRole("button", { name: "Table actions" })).toBeFocused();
	await page.keyboard.press("Enter");
	await page.keyboard.press("ArrowDown");
	await expect(page.getByRole("menuitem", { name: "Add row below" })).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(page.locator(".be").getByRole("status")).toHaveText("Row added.");

	// The new row is under the caret's; out past it, and out of the editor.
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("ArrowDown");
	await page.keyboard.type("Below");
	expect(await markdownOf(page)).toContain("| kale\\|x | 2 |\n|  |  |\n\nBelow");
	await page.keyboard.press("Escape");
	await page.keyboard.press("Tab");
	expect(await focusInEditor(page)).toBe(false);
	expect(await violations(page)).toEqual([]);
});

const LINKS = [
	{ title: "Depth chart", slug: "depth-chart" },
	{ title: "Deploy log", slug: "deploy-log" },
];

for (const [row, cell, awayKey] of [
	["header", "columnheader", "ArrowUp"],
	["last", "cell", "ArrowDown"],
] as const) {
	test(`an open page menu gets the keys before the table, in the ${row} row`, async ({ page }) => {
		const content = await openEditor(page, "Above.\n\n| h |\n|---|\n| x |\n\nBelow.", LINKS);
		const text = row === "header" ? "h" : "x";
		const menu = page.getByRole("listbox");
		const selected = menu.getByRole("option", { selected: true });
		const ask = async () => {
			await page.keyboard.type(" [[dep");
			await expect(selected).toContainText("Depth chart");
		};
		await content.getByRole(cell, { name: text }).click();
		await page.keyboard.press("End");

		await ask();
		// With two choices, either arrow moves to the other one.
		await page.keyboard.press(awayKey);
		await expect(selected).toContainText("Deploy log");
		await page.keyboard.press("Enter");
		await expect(menu).toBeHidden();

		await ask();
		await page.keyboard.press("Tab");
		await expect(menu).toBeHidden();

		await ask();
		await page.keyboard.press("Escape");
		await expect(menu).toBeHidden();
		await page.keyboard.type("!");

		const filled = `${text} [[Deploy log]] [[Depth chart]] [[dep!`;
		expect(await markdownOf(page)).toBe(
			`Above.\n\n| ${row === "header" ? filled : "h"} |\n|---|\n| ${row === "last" ? filled : "x"} |\n\nBelow.`,
		);
	});
}

const WIDE = [
	`| ${Array.from({ length: 8 }, (_, i) => `Heading ${i + 1}`).join(" | ")} |`,
	`|${"---|".repeat(7)}:-:|`,
	`| ${Array.from({ length: 8 }, (_, i) => `cell ${i + 1}`).join(" | ")} |`,
].join("\n");

test("a wide table scrolls in its own box, by touch @mobile", async ({ page, isMobile }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const content = await openEditor(page, WIDE);
	const box = content.locator(".tableWrapper");
	const overflow = () => box.evaluate((node) => node.scrollWidth - node.clientWidth);
	expect(await overflow()).toBeGreaterThan(0);
	expect(await layoutFaults(page)).toEqual([]);

	const first = content.getByRole("cell", { name: "cell 1" });
	if (isMobile) await first.tap();
	else await first.click();
	// Tab across to the last column: the box follows the caret, the page stays.
	await expect(page.getByRole("button", { name: "Table actions" })).toBeVisible();
	for (let i = 0; i < 7; i++) await page.keyboard.press("Tab");
	// Tab selects the cell's text; End puts the caret after it.
	await page.keyboard.press("End");
	await page.keyboard.type("!");
	await expect
		.poll(() =>
			content.getByRole("cell", { name: "cell 8!" }).evaluate((node) => {
				const own = node.getBoundingClientRect();
				return own.left >= 0 && own.right <= document.documentElement.clientWidth;
			}),
		)
		.toBe(true);

	const trigger = page.getByRole("button", { name: "Table actions" });
	if (isMobile) await trigger.tap();
	else await trigger.click();
	expect(await layoutFaults(page)).toEqual([]);
	const add = page.getByRole("menuitem", { name: "Add column right" });
	if (isMobile) await add.tap();
	else await add.click();
	expect(await markdownOf(page)).toContain("| cell 8! |  |");
	expect(await layoutFaults(page)).toEqual([]);
	expect(await violations(page)).toEqual([]);
});

test.describe("by touch on a phone @mobile", () => {
	test("rearranges and formats with taps, with controls and menus on screen", async ({
		page,
	}) => {
		const content = await openEditor(page, RICH);
		await content.getByText("Sharpen the shears").tap();
		await page.getByRole("button", { name: "Block actions" }).tap();
		await expect(page.getByRole("menu")).toBeVisible();
		expect(await layoutFaults(page)).toEqual([]);
		await page.getByRole("menuitem", { name: "Move up" }).tap();
		await expect(page.locator(".be").getByRole("status")).toContainText("position 1 of");
		expect(await markdownOf(page)).toMatch(/^Sharpen the shears/);

		await page.getByRole("button", { name: "Link" }).tap();
		expect(await layoutFaults(page)).toEqual([]);
		await page.getByRole("button", { name: "Cancel" }).tap();

		await content.getByRole("button", { name: "Edit Markdown" }).first().tap();
		await expect(content.getByRole("textbox", { name: "Block Markdown" })).toBeFocused();
		expect(await layoutFaults(page)).toEqual([]);
		await content.getByRole("button", { name: "Done" }).tap();

		await content.getByRole("checkbox").first().tap();
		expect(await markdownOf(page)).toContain("- [x] oil the hinges");
		expect(await violations(page)).toEqual([]);
	});

	test("keeps the suggestion menus on screen at the foot of a page", async ({ page }) => {
		const filler = Array.from({ length: 30 }, (_, i) => `Row ${i + 1} of the bed.`).join("\n\n");
		const content = await openEditor(page, `${filler}\n\nThe last row ends here`);
		await content.getByText("The last row ends here").tap();
		await page.keyboard.press("End");
		await page.keyboard.type(" /");
		const blocks = page.getByRole("listbox", { name: "Insert a block" });
		await expect(blocks.getByRole("option", { name: "Diagram" })).toBeAttached();
		await expect.poll(() => layoutFaults(page)).toEqual([]);
		await page.keyboard.press("Backspace");
		await page.keyboard.type("[[");
		const pages = page.getByRole("listbox", { name: "Link to a page" });
		await expect(pages.getByRole("option")).toHaveCount(2);
		await expect.poll(() => layoutFaults(page)).toEqual([]);
		await pages.getByRole("option", { name: /much longer title/ }).tap();
		expect(await markdownOf(page)).toContain("[[A page with a much longer title");
	});
});
