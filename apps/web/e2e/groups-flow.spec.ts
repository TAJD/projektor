/**
 * PROJ-313: render check for the groups settings page. The groups API and access rules
 * are covered in apps/api/src/test.
 */

import { expect, test } from "./fixtures";

test("groups settings page renders the group manager UI", async ({ page }) => {
	test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");

	await page.goto("/settings/groups");
	await expect(page.getByRole("heading", { name: "Groups" })).toBeVisible({ timeout: 15_000 });
});
