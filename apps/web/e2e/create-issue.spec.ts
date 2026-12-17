/**
 * PROJ-162: Create issue E2E flow.
 *
 * Tests the "New issue" modal: fill in title + priority, submit, assert the
 * issue appears in the list view, navigate to the detail page, and verify the
 * title and a status badge are visible.
 *
 * Prerequisites: globalSetup must have written e2e/.e2e-ctx.json.
 * Target: E2E_BASE_URL pointing at a dev deployment (ENVIRONMENT=development,
 * DEV_USER_EMAIL set for the server-side auth bypass, workspace must have at
 * least one project — the "E2E" project created by globalSetup satisfies this).
 */

import { type Page } from "@playwright/test";
import { expect, readCtx, test } from "./fixtures";

async function openIssues(page: Page) {
	await page.goto(`/issues?project=${readCtx().grantedProjectKey}`);
}

// Opens /issues and the "New issue" modal, returning the dialog locator.
async function openCreateDialog(page: Page) {
	await openIssues(page);

	// Wait for the island to load and for at least one project to be fetched
	// (the "New issue" button is gated on projects.length > 0).
	const newIssueBtn = page.getByRole("button", { name: "New issue", exact: true });
	await expect(newIssueBtn).toBeVisible({ timeout: 20_000 });
	await newIssueBtn.click();

	const dialog = page.locator('[role="dialog"][aria-label="Create new issue"]');
	await expect(dialog).toBeVisible({ timeout: 5_000 });
	return dialog;
}

test.describe("Create issue flow", () => {
	test("creates a new issue and views it on the detail page", async ({ page }) => {
		test.skip(
			!process.env.E2E_BASE_URL,
			"E2E_BASE_URL not set — skipping live deployment test",
		);

		const dialog = await openCreateDialog(page);
		const issueTitle = `E2E Test Issue ${test.info().project.name} ${Date.now()}`;

		const titleInput = dialog.locator('input[placeholder="Issue title"]');
		await titleInput.fill(issueTitle);

		// Change priority to "high" via the custom Select combobox.
		const priorityTrigger = dialog.locator('[aria-label="Select priority"]');
		await priorityTrigger.click();
		await page.locator('[role="option"]', { hasText: "High" }).click();

		// Submit the form.
		await dialog.locator('button[type="submit"]', { hasText: "Create issue" }).click();

		// Modal should close and the new issue should appear in the list.
		await expect(dialog).not.toBeVisible({ timeout: 10_000 });
		const issueLink = page.locator("a", { hasText: issueTitle }).first();
		await expect(issueLink).toBeVisible({ timeout: 10_000 });

		// Navigate to the detail page.
		await issueLink.click();
		await expect(page.locator("main h1")).toContainText(issueTitle, { timeout: 10_000 });

		// A status badge must be visible somewhere on the detail page.
		// IssueDetail renders statuses in a Select with an aria-label.
		await expect(
			page.locator('[aria-label^="Change status"]'),
		).toBeVisible({ timeout: 5_000 });
	});

	// PROJ-566 / CD-294: the Description caption used to *wrap* the editor. A <label>
	// with no `for` forwards clicks on its non-interactive descendants to its first
	// labelable control — the toolbar's Bold button — so clicking into the editor body
	// inserted `****` and everything typed afterwards came out bold.
	test("typing in the description does not insert markdown bold markers", async ({ page }) => {
		test.skip(
			!process.env.E2E_BASE_URL,
			"E2E_BASE_URL not set — skipping live deployment test",
		);

		const dialog = await openCreateDialog(page);

		const title = `E2E No Bold ${Date.now()}`;
		await dialog.locator('input[placeholder="Issue title"]').fill(title);

		// Wait for the real CodeMirror surface — `.cm-content` only exists once the lazy
		// chunk has landed, which distinguishes it from the loading textarea fallback.
		const content = dialog.locator(".cm-content");
		await expect(content).toBeVisible({ timeout: 20_000 });

		await content.click();
		await page.keyboard.type("hello");

		await expect(content).toHaveText("hello");
		expect(await content.innerText()).not.toContain("*");

		await dialog.locator('button[type="submit"]', { hasText: "Create issue" }).click();
		await expect(dialog).not.toBeVisible({ timeout: 10_000 });

		const issueLink = page.locator("a", { hasText: title }).first();
		await expect(issueLink).toBeVisible({ timeout: 10_000 });
		await issueLink.click();
		await expect(page.locator("main h1")).toContainText(title, { timeout: 10_000 });

		// The stored body must be the plain text. `**hello**` would render as "hello"
		// too, so assert on the rendered markup: no <strong> means no bold markers.
		const body = page.locator(".prose").first();
		await expect(body).toContainText("hello", { timeout: 10_000 });
		expect(await body.locator("strong").count()).toBe(0);
	});
});
