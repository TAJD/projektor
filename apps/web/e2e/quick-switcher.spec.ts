/**
 * PROJ-1286: jump to any page or issue from anywhere.
 */

import type { APIRequestContext, Page } from "@playwright/test";
import { expect, readCtx, test, untilLive } from "./fixtures";

const button = (page: Page) => page.getByRole("button", { name: "Search", exact: true });
const dialog = (page: Page) => page.getByRole("dialog", { name: "Search pages and issues" });
const box = (page: Page) => dialog(page).getByRole("combobox");

// A word of its own per run, so that half of it finds only what this test made.
const unique = () => `zq${Date.now().toString(36)}halfword`;

async function create(request: APIRequestContext, path: string, data: Record<string, unknown>) {
	const made = await request.post(path, {
		data: { ...data, projectId: readCtx().grantedProjectId },
	});
	expect(made.status()).toBe(201);
	return (await made.json()) as { id: string; slug: string };
}

async function seed(request: APIRequestContext) {
	const word = unique();
	const wiki = await create(request, "/api/wiki", {
		title: `Switcher ${word} ${"with-a-long-unbroken-word".repeat(3)}`,
		content: "First.\n\nLast.",
	});
	const made = await create(request, "/api/issues", { title: `Ticket ${word}` });
	const issue = (await (await request.get(`/api/issues/${made.id}`)).json()) as { number: number };
	return { word, half: word.slice(0, -5), wiki, ref: `${readCtx().grantedProjectKey}-${issue.number}` };
}

const stayed = (page: Page) => page.evaluate(() => "stayed" in window);
const mark = (page: Page) => page.evaluate(() => Object.assign(window, { stayed: true }));

test.describe("Quick switcher", () => {
	test.beforeEach(() => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
	});

	test("the button finds a page by half a word, and a ref opens its issue", async ({
		page,
		request,
	}) => {
		const made = await seed(request);
		await page.goto("/help");
		await mark(page);

		await button(page).click();
		await expect(box(page)).toBeFocused();
		await box(page).fill(made.half);
		const options = dialog(page).getByRole("option");
		await expect(options).toHaveCount(2);
		await options.filter({ hasText: "Switcher" }).click();
		await expect(page).toHaveURL(`/wiki/${made.wiki.slug}`);
		await expect(dialog(page)).toBeHidden();
		await untilLive(page);
		expect(await stayed(page)).toBe(true);

		await button(page).click();
		await expect(box(page)).toHaveValue("");
		await box(page).fill(made.ref.toLowerCase());
		await expect(options.first()).toContainText(made.ref);
		await page.keyboard.press("Enter");
		await expect(page.locator("main h1")).toContainText(`Ticket ${made.word}`);
		await expect(dialog(page)).toBeHidden();
		expect(await stayed(page)).toBe(true);
	});

	test("desktop: the shortcut works from inside the wiki editor @desktop", async ({
		page,
		request,
	}) => {
		const made = await seed(request);
		await page.goto(`/wiki/${made.wiki.slug}`);
		await page.getByRole("button", { name: "Edit", exact: true }).click();
		const text = page.getByRole("textbox", { name: "Page content" });
		await text.getByText("First.").click();
		await page.keyboard.press("End");
		await page.keyboard.type(" Kept");

		await page.keyboard.press("Control+k");
		await expect(box(page)).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(dialog(page)).toBeHidden();
		await expect(text).toBeFocused();
		await page.keyboard.type(" here.");
		await expect(text).toContainText("First. Kept here.");

		await text.getByText("First.").click();
		await page.keyboard.press("Home");
		await page.keyboard.press("Shift+End");
		await page.keyboard.press("Control+k");
		await expect(box(page)).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(dialog(page)).toBeHidden();
		await expect(text).toBeFocused();
		await page.keyboard.type("Replaced.");
		await expect(text).not.toContainText("Kept here.");
		await expect(text).toContainText("Replaced.");

		// Leaving by a result publishes the edit, as any link in the app does.
		await page.keyboard.press("Control+k");
		await box(page).fill(made.ref);
		await expect(dialog(page).getByRole("option").first()).toContainText(made.ref);
		await page.keyboard.press("Enter");
		await expect(page.locator("main h1")).toContainText(`Ticket ${made.word}`);
		await expect
			.poll(async () => (await (await request.get(`/api/wiki/${made.wiki.slug}`)).json()).content)
			.toContain("Replaced.");
	});

	test("desktop: the shortcut works from a comment box, and quick capture keeps its own @desktop", async ({
		page,
		request,
	}) => {
		const made = await seed(request);
		await page.goto("/help");
		// The shortcut is bound once the projects request has answered.
		await expect(button(page)).toBeVisible();
		await page.keyboard.press("Control+k");
		await box(page).fill(made.ref);
		await expect(dialog(page).getByRole("option").first()).toContainText(made.ref);
		await page.keyboard.press("Enter");
		await untilLive(page);

		const comment = page.locator('.cm-content[aria-label="Add a comment"]');
		await page.getByRole("button", { name: "Add a comment…" }).click();
		await comment.click();
		await page.keyboard.type("one two");
		await page.keyboard.press("Control+k");
		await expect(box(page)).toBeFocused();
		await page.keyboard.press("Alt+Shift+N");
		await expect(page.getByRole("dialog")).toHaveCount(1);
		await page.keyboard.press("Escape");
		await expect(comment).toBeFocused();
		await page.keyboard.type(" three");
		await expect(comment).toHaveText("one two three");

		// Quick capture leaves its shortcut to text fields, so ask from a page with none focused.
		await page.goto("/help");
		await expect(button(page)).toBeVisible();
		await page.keyboard.press("Alt+Shift+N");
		const capture = page.getByRole("dialog", { name: "Quick capture" });
		await expect(capture).toBeVisible();
		await page.keyboard.press("Control+k");
		await expect(page.getByRole("dialog")).toHaveCount(1);
	});

	test("phone: fits the screen with full-size targets @mobile", async ({ page, request }) => {
		const made = await seed(request);
		for (const width of [390, 360]) {
			await page.setViewportSize({ width, height: 700 });
			await page.goto("/help");
			const overflow = () =>
				page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
			expect(await overflow()).toBeLessThanOrEqual(0);
			for (const control of [
				button(page),
				page.getByRole("button", { name: "Quick capture" }),
				page.locator("#app-topbar .account-menu-trigger"),
			]) {
				await expect(control).toBeInViewport({ ratio: 1 });
			}
			const brand = await page.locator("#app-topbar").getByRole("link", { name: "Projektor" }).boundingBox();
			const trigger = await button(page).boundingBox();
			expect((trigger?.x ?? 0) - ((brand?.x ?? 0) + (brand?.width ?? 0))).toBeGreaterThanOrEqual(8);
			expect(trigger?.height).toBeGreaterThanOrEqual(44);
			expect(trigger?.width).toBeGreaterThanOrEqual(44);

			await button(page).tap();
			await expect(box(page)).toBeFocused();
			await box(page).fill(made.half);
			const options = dialog(page).getByRole("option");
			await expect(options).toHaveCount(2);
			await expect(dialog(page)).toBeInViewport({ ratio: 1 });
			expect(await overflow()).toBeLessThanOrEqual(0);
			const close = dialog(page).getByRole("button", { name: "Close" });
			for (const target of [...(await options.all()), box(page), close]) {
				expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
			}
			expect(await box(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
			await options.filter({ hasText: "Ticket" }).tap();
			await expect(page.locator("main h1")).toContainText(`Ticket ${made.word}`);
			await expect(dialog(page)).toBeHidden();
		}
	});
});
