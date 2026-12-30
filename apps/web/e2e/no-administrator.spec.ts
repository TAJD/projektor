import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// The test server has administrators, so the answer that says it has none is stubbed.
async function showsHowToAddOne(page: Page) {
	await page.route("**/auth/me", async (route) => {
		const response = await route.fetch();
		await route.fulfill({ response, json: { ...(await response.json()), needsAdministrator: true } });
	});
	await page.goto("/");

	await expect(page.getByRole("heading", { name: "No administrator yet" })).toBeVisible();
	await expect(page.getByText(/INSERT OR IGNORE INTO deployment_admins/)).toBeVisible();
	const width = await page.evaluate(() => document.documentElement.scrollWidth);
	expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
}

test.describe("an instance with no administrator", () => {
	test("says how to add one @desktop", async ({ page }) => {
		await showsHowToAddOne(page);
	});

	test.describe("on a phone", () => {
		test.use({ viewport: { width: 390, height: 844 } });

		test("says how to add one @mobile", async ({ page }) => {
			await showsHowToAddOne(page);
		});
	});
});
