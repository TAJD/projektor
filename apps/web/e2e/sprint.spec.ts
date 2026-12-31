/**
 * PROJ-164: Sprint planning E2E flow.
 *
 * Tests the full sprint lifecycle:
 *  1. Navigate to /sprints and create a new sprint.
 *  2. Assert the sprint appears in the sprint list.
 *  3. Follow "View issues →" to /issues filtered by that sprint.
 *  4. Assert the sprint banner shows the sprint name.
 *  5. Start the sprint from the banner.
 *  6. Return to /sprints and complete the sprint.
 *  7. Assert the completion summary panel appears.
 *
 * Prerequisites: globalSetup must have written e2e/.e2e-ctx.json.
 * Target: E2E_BASE_URL pointing at a dev deployment (ENVIRONMENT=development,
 * DEV_USER_EMAIL set for the server-side auth bypass).
 */

import { type Page } from "@playwright/test";
import { expect, readCtx, test } from "./fixtures";
import type { E2EContext } from "./global-setup";

function uniqueSprintName(): string {
	return `E2E Test Sprint ${test.info().project.name} ${Date.now()}`;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Navigate to /sprints for a given project.
 */
async function openSprints(page: Page, ctx: E2EContext, projectId: string) {
	await page.goto(`/sprints?projectId=${encodeURIComponent(projectId)}`);
}

function sprintRow(page: Page, name: string) {
	return page
		.getByTestId("sprint-row")
		.filter({ has: page.getByRole("link", { name, exact: true }) });
}

async function createSprint(page: Page, name: string) {
	await page.getByRole("button", { name: "New sprint", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "New sprint" });
	await expect(dialog.getByLabel("Name")).toBeFocused();
	await dialog.getByLabel("Name").fill(name);
	await dialog.getByRole("button", { name: "Create sprint" }).click();
	await expect(dialog).toBeHidden();
	await expect(sprintRow(page, name)).toBeVisible();
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe("Sprint planning flow", () => {
	test("creates a sprint, verifies it, filters issues by sprint, verifies the banner, and completes the sprint", async ({
		page,
	}) => {
		test.skip(
			!process.env.E2E_BASE_URL,
			"E2E_BASE_URL not set — skipping live deployment test",
		);

		const ctx = readCtx();
		const projectId = ctx.grantedProjectId;
		const SPRINT_NAME = uniqueSprintName();

		// -----------------------------------------------------------------------
		// Step 1: Navigate to /sprints
		// -----------------------------------------------------------------------
		await openSprints(page, ctx, projectId);

		// SprintManager renders an h1 immediately (before any async data).
		await expect(page.locator("h1", { hasText: "Sprints" })).toBeVisible({ timeout: 15_000 });

		// -----------------------------------------------------------------------
		// Step 2: Create a new sprint
		// -----------------------------------------------------------------------
		await createSprint(page, SPRINT_NAME);

		// -----------------------------------------------------------------------
		// Step 4: Navigate to /issues filtered by this sprint
		// -----------------------------------------------------------------------
		// Each sprint card links to the sprint's readable URL.
		const viewIssuesLink = sprintRow(page, SPRINT_NAME).getByRole("link", {
			name: "View issues",
			exact: true,
		});
		await expect(viewIssuesLink).toBeVisible({ timeout: 5_000 });

		await viewIssuesLink.click();

		await expect(page).toHaveURL(
			new RegExp(`/projects/${ctx.grantedProjectKey}/sprints/\\d+/${SPRINT_NAME.toLowerCase().replaceAll(" ", "-")}/?$`),
			{ timeout: 10_000 }
		);

		// -----------------------------------------------------------------------
		// Step 5: Verify the sprint banner appears with the sprint name
		// -----------------------------------------------------------------------
		// IssueList reads sprintId from URL params on mount, fetches the sprint
		// detail, then renders the banner.  Wait generously for the async fetch.
		await expect(page.getByRole("combobox", { name: "Sprint", exact: true })).toContainText(
			SPRINT_NAME,
			{ timeout: 15_000 }
		);

		// -----------------------------------------------------------------------
		// Step 6: Start the sprint from the banner
		// -----------------------------------------------------------------------
		await page.getByRole("button", { name: "Start sprint" }).click();
		await expect(page.getByRole("button", { name: "Complete sprint" })).toBeVisible();

		// -----------------------------------------------------------------------
		// Step 7: Return to /sprints and complete the sprint
		// -----------------------------------------------------------------------
		await openSprints(page, ctx, projectId);
		await expect(page.locator("h1", { hasText: "Sprints" })).toBeVisible({ timeout: 15_000 });

		// The sprint is now active → "Complete sprint" button should appear.
		const completeBtn = sprintRow(page, SPRINT_NAME).getByRole("button", {
			name: "Complete sprint",
		});
		await expect(completeBtn).toBeVisible({ timeout: 10_000 });
		await completeBtn.click();

		// A confirmation row appears: "Mark complete?" + "Yes, complete" + "Cancel".
		const confirmBtn = page.locator("button", { hasText: "Yes, complete" });
		await expect(confirmBtn).toBeVisible({ timeout: 5_000 });
		await confirmBtn.click();

		// -----------------------------------------------------------------------
		// Step 8: Verify the completion summary panel
		// -----------------------------------------------------------------------
		// CompletionSummaryPanel renders: "Sprint complete: <name>"
		await expect(
			page.locator("h3", { hasText: `Sprint complete: ${SPRINT_NAME}` }),
		).toBeVisible({ timeout: 10_000 });
	});

	test("opens a sprint from its name, edits it and deletes it", async ({ page }) => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");

		const ctx = readCtx();
		const name = uniqueSprintName();
		const renamed = `${name} renamed`;
		await openSprints(page, ctx, ctx.grantedProjectId);
		await createSprint(page, name);

		await page.getByRole("link", { name, exact: true }).click();
		await expect(page).toHaveURL(new RegExp(`/projects/${ctx.grantedProjectKey}/sprints/\\d+/`));
		await expect(page.getByRole("button", { name: `Delete sprint ${name}` })).toBeVisible();

		await openSprints(page, ctx, ctx.grantedProjectId);
		await sprintRow(page, name).getByRole("button", { name: `Edit sprint ${name}` }).click();
		const form = page.getByRole("dialog", { name: `Edit ${name}` });
		await form.getByLabel("Name").fill(renamed);
		await form.getByLabel("Start date").fill("2026-12-30");
		await form.getByLabel("End date").fill("2026-12-20");
		await expect(form.getByText("End date can't be before the start date")).toBeVisible();
		await form.getByLabel("End date").fill("2026-12-31");
		await form.getByRole("button", { name: "Save" }).click();
		await expect(form).toBeHidden();
		const dates = sprintRow(page, renamed).getByTestId("sprint-dates");
		await expect(dates).toContainText("Dec 30, 2026");
		await page.reload();
		await expect(dates).toContainText("Dec 30, 2026");

		await sprintRow(page, renamed).getByRole("button", { name: `Delete sprint ${renamed}` }).click();
		const confirm = page.getByRole("dialog", { name: "Delete sprint?" });
		await expect(confirm).toContainText("No issues are in this sprint.");
		await confirm.getByRole("button", { name: "Delete sprint" }).click();
		await expect(confirm).toBeHidden();
		await expect(sprintRow(page, renamed)).toHaveCount(0);
	});
});

// PROJ-1320: a field dropdown arriving under a pressed "New sprint" moved the button, so no
// click fired.
test("shows New sprint only once the field dropdowns above it are there", async ({
	page,
	request,
}) => {
	test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");

	const ctx = readCtx();
	const label = `Team ${uniqueSprintName()}`;
	const created = await request.post("/api/custom-fields", {
		data: {
			key: `team_${Date.now()}`,
			label,
			type: "select",
			options: ["A"],
			appliesTo: "sprint",
			projectId: ctx.grantedProjectId,
		},
	});
	expect(created.ok()).toBe(true);
	const { id } = (await created.json()) as { id: string };

	let release = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));
	await page.route(/\/api\/custom-fields\?/, async (route) => {
		await held;
		await route.fallback();
	});
	// Everything else the button needs has arrived once these have.
	const others = [/\/api\/sprints\?/, /\/projects\?writable=true/].map((url) =>
		page.waitForResponse(url)
	);
	await openSprints(page, ctx, ctx.grantedProjectId);
	for (const response of await Promise.all(others)) await response.finished();
	await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));
	const button = page.getByRole("button", { name: "New sprint", exact: true });
	await expect(button).toHaveCount(0);

	release();
	await expect(page.getByRole("combobox", { name: label, exact: true })).toBeVisible();
	await button.click();
	await expect(page.getByRole("dialog", { name: "New sprint" })).toBeVisible();

	expect((await request.delete(`/api/custom-fields/${id}`)).ok()).toBe(true);
});

// PROJ-421: sprint list mobile layout regression coverage. SprintManager was
// audited and found already responsive (flex-wrap throughout, no fixed
// widths) — these tests lock that behaviour in rather than leaving it
// unverified.
test.describe("Sprint list — mobile layout (375×812)", () => {
	test("header row and sprint cards fit the viewport with no horizontal scroll", { tag: "@mobile" }, async ({
		page,
	}) => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");

		const ctx = readCtx();
		const projectId = ctx.grantedProjectId;
		await openSprints(page, ctx, projectId);

		const innerWidth = await page.evaluate(() => window.innerWidth);
		expect(innerWidth).toBeLessThan(640);

		const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
		expect(scrollWidth).toBeLessThanOrEqual(innerWidth);

		const countLabel = page.locator("p", { hasText: /sprints?/i }).first();
		const newSprintBtn = page.getByRole("button", { name: "New sprint", exact: true });
		await expect(countLabel).toBeVisible();
		await expect(newSprintBtn).toBeVisible();

		const labelBox = await countLabel.boundingBox();
		const btnBox = await newSprintBtn.boundingBox();
		if (!labelBox || !btnBox) throw new Error("boundingBox() returned null");
		const apart =
			btnBox.y >= labelBox.y + labelBox.height ||
			btnBox.x >= labelBox.x + labelBox.width ||
			labelBox.y >= btnBox.y + btnBox.height ||
			labelBox.x >= btnBox.x + btnBox.width;
		expect(apart).toBe(true);
		expect(btnBox.x + btnBox.width).toBeLessThanOrEqual(innerWidth);
	});
});
