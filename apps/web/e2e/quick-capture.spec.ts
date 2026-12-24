/**
 * PROJ-1246: quick capture from any page.
 */

import type { Page } from "@playwright/test";
import { expect, test, waitForHydration } from "./fixtures";

const box = (page: Page) => page.getByRole("dialog", { name: "Quick capture" });

// The status region has no size of its own; the toast inside it is what's on screen.
const savedToast = (page: Page) =>
	page.getByRole("status").locator(".quick-capture-toast").filter({ hasText: "Saved" });

async function openHelp(page: Page) {
	await page.goto("/help");
	await waitForHydration(page, "QuickCapture");
}

async function saveAndOpen(page: Page, title: string) {
	await box(page).getByRole("textbox", { name: "Title" }).fill(title);
	await page.keyboard.press("Enter");
	await expect(box(page)).toBeHidden();
	const toast = savedToast(page);
	await expect(toast).toBeInViewport();
	await toast.getByRole("link", { name: "Add details" }).click();
	await expect(page.locator("main h1")).toContainText(title);
}

test.describe("Quick capture", () => {
	test("phone: opens fully on screen from a scrolled page and keeps the scroll position @mobile", async ({
		page,
	}) => {
		// Short enough that the help page scrolls well past the point where the top bar hides.
		await page.setViewportSize({ width: 390, height: 500 });
		await openHelp(page);
		await page.evaluate(() => window.scrollTo(0, 300));
		const bar = page.locator("#app-topbar");
		await expect(bar).toHaveClass(/topbar-hidden/);
		// Scrolling back a little reveals the bar while the page stays scrolled.
		await page.evaluate(() => window.scrollBy(0, -60));
		await expect(bar).not.toHaveClass(/topbar-hidden/);
		const before = await page.evaluate(() => window.scrollY);
		expect(before).toBeGreaterThan(0);

		await page.getByRole("button", { name: "Quick capture" }).tap();
		await expect(box(page)).toBeInViewport({ ratio: 1 });
		await expect(box(page).getByRole("textbox", { name: "Title" })).toBeFocused();
		expect(await page.evaluate(() => window.scrollY)).toBe(before);

		const title = `E2E capture phone ${test.info().project.name} ${Date.now()}`;
		await box(page).getByRole("textbox", { name: "Title" }).fill(title);
		await box(page).getByRole("button", { name: "Save" }).tap();
		await expect(box(page)).toBeHidden();
		const toast = savedToast(page);
		await expect(toast).toBeInViewport({ ratio: 1 });
		expect(await page.evaluate(() => window.scrollY)).toBe(before);

		await toast.getByRole("link", { name: "Add details" }).tap();
		await expect(page.locator("main h1")).toContainText(title);
	});

	test("desktop: the shortcut works after moving between pages and saves in place @desktop", async ({
		page,
	}) => {
		await openHelp(page);
		// A client-side navigation replaces <body> and remounts the island.
		await page.getByRole("link", { name: "My Issues", exact: true }).click();
		await expect(page).toHaveURL(/my-issues/);
		await waitForHydration(page, "QuickCapture");

		await page.keyboard.press("Alt+Shift+N");
		await expect(box(page)).toHaveCount(1);
		await box(page).getByRole("textbox", { name: "Title" }).fill("Kept after Escape");
		await page.keyboard.press("Escape");
		await expect(box(page)).toBeHidden();
		await page.keyboard.press("Alt+Shift+N");
		await expect(box(page).getByRole("textbox", { name: "Title" })).toHaveValue(
			"Kept after Escape"
		);

		const url = page.url();
		await box(page).getByRole("textbox", { name: "Title" }).fill(`E2E capture ${Date.now()}`);
		await page.keyboard.press("Enter");
		await expect(box(page)).toBeHidden();
		expect(page.url()).toBe(url);
		await page.keyboard.press("Alt+Shift+N");
		await saveAndOpen(page, `E2E capture details ${Date.now()}`);
	});

	test("desktop: keeps every letter typed straight after the first shortcut @desktop", async ({
		page,
	}) => {
		await openHelp(page);
		await expect(page.locator(".quick-capture-status")).toBeAttached();
		await page.keyboard.press("Alt+Shift+N");
		await page.keyboard.type("remember the milk", { delay: 50 });
		await expect(box(page).getByRole("textbox", { name: "Title" })).toHaveValue(
			"remember the milk"
		);
	});
});
