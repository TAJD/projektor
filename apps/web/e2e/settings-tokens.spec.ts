/**
 * PROJ-222: E2E coverage for the Settings → API Tokens page.
 *
 * Tests:
 *  1. Navigate to /settings/tokens and confirm the page renders.
 *  2. Create a new API token via the form.
 *  3. Assert the one-time token panel appears and the token is listed in the table.
 *  4. Revoke the token and confirm it's removed from the list.
 *
 * Prerequisites: globalSetup must have written e2e/.e2e-ctx.json.
 * Target: E2E_BASE_URL pointing at a dev deployment (ENVIRONMENT=development,
 * DEV_USER_EMAIL set for the server-side auth bypass).
 */

import { type Page } from "@playwright/test";
import { expect, readCtx, test } from "./fixtures";
import type { E2EContext } from "./global-setup";

async function openTokens(page: Page, ctx: E2EContext) {
	await page.goto("/settings/tokens");
}

test.describe("Settings → API Tokens page", () => {
	test("creates a token, sees the one-time reveal and table row, then revokes it", async ({
		page,
	}) => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");

		const ctx = readCtx();
		const tokenName = `E2E Test Token ${Date.now()}`;

		await openTokens(page, ctx);

		await expect(page.getByRole("heading", { name: /API tokens/ })).toBeVisible({ timeout: 15_000 });

		// -----------------------------------------------------------------------
		// Step 1: Open the create form and submit
		// -----------------------------------------------------------------------
		const newTokenBtn = page.getByRole("button", { name: "New token", exact: true });
		await expect(newTokenBtn).toBeVisible({ timeout: 15_000 });
		await newTokenBtn.click();

		await expect(page.locator("h3", { hasText: "New API token" })).toBeVisible({ timeout: 5_000 });
		await page.locator("#tok-name").fill(tokenName);
		await page.locator("button", { hasText: "Create token" }).click();

		// -----------------------------------------------------------------------
		// Step 2: One-time token reveal panel appears
		// -----------------------------------------------------------------------
		await expect(page.locator("p", { hasText: `Token created: ${tokenName}` })).toBeVisible({
			timeout: 10_000,
		});
		const revealPanel = page.locator("div.rounded-md", {
			has: page.locator("p", { hasText: `Token created: ${tokenName}` }),
		});
		await expect(revealPanel.locator("code").first()).toBeVisible();

		await page.locator("button", { hasText: "Done" }).click();

		// -----------------------------------------------------------------------
		// Step 3: Token appears in the table
		// -----------------------------------------------------------------------
		const tokenRow = page
			.locator("tr, div.border.rounded-md")
			.filter({ hasText: tokenName, visible: true });
		await expect(tokenRow).toBeVisible({ timeout: 10_000 });
		const me = await page.request.get("/auth/me");
		const { user } = (await me.json()) as { user: { email: string } };
		await expect(tokenRow).toContainText(user.email);
		await expect(tokenRow).toContainText("Read + Write");
		// Not window.innerWidth: mobile emulation widens it to fit whatever overflows.
		const width = await page.evaluate(() => document.documentElement.scrollWidth);
		expect(width).toBeLessThanOrEqual((page.viewportSize()?.width ?? 0) + 1);

		// -----------------------------------------------------------------------
		// Step 4: Revoke the token
		// -----------------------------------------------------------------------
		await tokenRow.locator("button", { hasText: "Revoke" }).click();
		const confirm = page.getByRole("dialog", { name: "Revoke token?" });
		await expect(confirm).toContainText(tokenName);
		await confirm.getByRole("button", { name: "Yes" }).click();

		await expect(tokenRow).toHaveCount(0, { timeout: 10_000 });
	});
});
