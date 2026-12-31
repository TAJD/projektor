// The fixture's own tests: opening a page returns only once its islands can be used.
import type { Page } from "@playwright/test";
import { expect, readCtx, test, untilLive } from "./fixtures";

// Component chunks only. The page's own module scripts hold back the load event, which
// would hide how late the islands are.
async function delayIslandScripts(page: Page) {
	await page.context().route(/\/_astro\/[A-Z](?![^/]*astro_type_script)[^/]*\.js/, async (route) => {
		await new Promise((resolve) => setTimeout(resolve, 2_000));
		await route.continue();
	});
}

const issues = () => `/issues?project=${readCtx().grantedProjectKey}`;

// The sidebar is a closed drawer on a phone. Its button is plain script, not an island.
async function showSidebar(page: Page) {
	const menu = page.getByRole("button", { name: "Open navigation menu" });
	if (await menu.isVisible()) await menu.click();
}

test.describe("Opening a page", () => {
	test.afterEach(async ({ page }) => {
		await page.context().unrouteAll({ behavior: "wait" });
	});

	test("a button works as soon as goto returns, however late the island scripts are", async ({
		page,
	}) => {
		await delayIslandScripts(page);
		await page.goto(issues());
		// Server-rendered and enabled, so a click lands whether or not it does anything yet.
		await showSidebar(page);
		const help = page.getByRole("button", { name: "About Groups" });
		await help.click();
		await expect(help).toHaveAttribute("aria-expanded", "true");
	});

	test("Back returns only once the router has swapped the page in", async ({ page }) => {
		await page.goto(issues());
		await showSidebar(page);
		await page.getByRole("link", { name: "My Issues", exact: true }).click();
		await untilLive(page);
		await page.context().route(/\/issues\/?\?/, async (route) => {
			await new Promise((resolve) => setTimeout(resolve, 2_000));
			await route.continue();
		});
		await page.goBack();
		expect(await page.title()).toMatch(/^Issues /);
	});

	test("a followed link is live once untilLive returns", async ({ page }) => {
		await delayIslandScripts(page);
		await page.goto("/help");
		await showSidebar(page);
		await page.getByRole("link", { name: "My Issues", exact: true }).click();
		await untilLive(page);
		expect(await page.title()).toBe("My Issues — Projektor");
		expect(await page.locator("astro-island[ssr]").count()).toBe(0);
	});

	test("an unrelated rejection does not fail the wait", async ({ page }) => {
		await delayIslandScripts(page);
		await page.addInitScript(() => {
			Promise.reject(new DOMException("Transition was aborted", "InvalidStateError"));
		});
		await page.goto(issues());
		expect(await page.locator("astro-island[ssr]").count()).toBe(0);
	});

	test("an island whose script fails to load is named", async ({ page }) => {
		await page.context().route(/\/_astro\/QuickCapture\..*\.js/, (route) => route.abort());
		await expect(page.goto(issues())).rejects.toThrow(/QuickCapture.*failed to hydrate/);
	});

	test("an island that throws while rendering is named", async ({ page }) => {
		await page.context().route(/\/_astro\/QuickCapture\..*\.js/, (route) =>
			route.fulfill({
				contentType: "text/javascript",
				body: "export function QuickCapture() { throw new Error('broken on purpose') }",
			})
		);
		await expect(page.goto(issues())).rejects.toThrow(/QuickCapture.*broken on purpose/);
	});

	test("waiting for one island ignores another that failed", async ({ page }) => {
		await page.context().route(/\/_astro\/QuickCapture\..*\.js/, (route) => route.abort());
		await page.context().route(/\/_astro\/AccountMenu\..*\.js/, async (route) => {
			await new Promise((resolve) => setTimeout(resolve, 3_000));
			await route.continue();
		});
		await page.goto(issues(), { waitUntil: "domcontentloaded" });
		await untilLive(page, "AccountMenu");
		await expect(page.locator(".account-menu-trigger")).toBeEnabled();
	});
});
