/**
 * PROJ-61: Playwright E2E for the kanban board: the columns stack on a phone.
 *
 * Drag on the board, by mouse and by touch, is in touch-drag.spec.ts (PROJ-1192).
 *
 * Prerequisites: globalSetup must have written e2e/.e2e-ctx.json.
 * Target: E2E_BASE_URL pointing at a dev deployment (ENVIRONMENT=development,
 * DEV_USER_EMAIL set for the server-side auth bypass).
 */

import { type Page } from "@playwright/test";
import { expect, readCtx, test } from "./fixtures";

/**
 * Open /issues with the board view preference already in localStorage,
 * so the Preact island reads it on its first render.
 */
async function openBoard(page: Page) {
	await page.addInitScript(() => {
		localStorage.setItem("issues-view", "board");
	});
	await page.goto(`/issues?project=${readCtx().grantedProjectKey}`);

	// Wait for the board columns to render.  The island shows "Loading issues…"
	// while fetching, so we wait for the aria-labelled sections to appear.
	await page.waitForSelector('[aria-label="Todo column"]', { timeout: 15_000 });
}

test.describe("Board – mobile layout", { tag: "@mobile" }, () => {
	test("columns stack vertically at 375 px", async ({ page }) => {
		test.skip(
			!process.env.E2E_BASE_URL,
			"E2E_BASE_URL not set — skipping live deployment test",
		);

		await openBoard(page);

		// The stacked phone layout applies below 640px.
		const innerWidth = await page.evaluate(() => window.innerWidth);
		expect(innerWidth).toBeLessThan(640);

		const todo = await page.locator('[aria-label="Todo column"]').boundingBox();
		const inProgress = await page.locator('[aria-label="In Progress column"]').boundingBox();
		expect(todo).not.toBeNull();
		expect(inProgress).not.toBeNull();
		if (!todo || !inProgress) return;
		expect(inProgress.y).toBeGreaterThanOrEqual(todo.y + todo.height);
		expect(Math.abs(inProgress.x - todo.x)).toBeLessThanOrEqual(1);
		expect(todo.x + todo.width).toBeLessThanOrEqual(innerWidth + 1);
	});
});
