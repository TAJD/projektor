/**
 * PROJ-222: E2E coverage for the My Issues page.
 *
 * Tests:
 *  1. Create an issue assigned to the dev-bypass user via the API.
 *  2. Navigate to /my-issues and confirm the issue appears grouped under its project.
 *  3. Mark the issue done, confirm it disappears from the default (open-only) view.
 *  4. Toggle "Include done" and confirm it reappears.
 *
 * Prerequisites: globalSetup must have written e2e/.e2e-ctx.json.
 * Target: E2E_BASE_URL pointing at a dev deployment (ENVIRONMENT=development,
 * DEV_USER_EMAIL set for the server-side auth bypass).
 */

import { type Page } from "@playwright/test";
import { expect, readCtx, test } from "./fixtures";
import type { E2EContext } from "./global-setup";

function uniqueIssueTitle(): string {
	return `E2E my-issues test issue ${test.info().project.name} ${Date.now()}`;
}

async function openMyIssues(page: Page, ctx: E2EContext) {
	await page.goto("/my-issues");
}

test.describe("My Issues page", () => {
	test("shows an issue assigned to the current user, respects the done filter", async ({
		page,
		request,
	}) => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");

		const ctx = readCtx();
		const ISSUE_TITLE = uniqueIssueTitle();

		// Resolve the dev-bypass user id via /auth/me.
		const meRes = await request.get("/auth/me", {
			headers: { "X-Workspace-Slug": ctx.workspaceSlug },
		});
		expect(meRes.ok()).toBe(true);
		const me = (await meRes.json()) as { user: { id: string } };

		// Find a "done" status to move the issue to later.
		const statusesRes = await request.get("/api/task-statuses", {
			headers: { "X-Workspace-Slug": ctx.workspaceSlug },
		});
		const statuses = (await statusesRes.json()) as Array<{ id: string; category: string }>;
		const doneStatus = statuses.find((s) => s.category === "done");
		expect(doneStatus).toBeTruthy();

		// Create an issue assigned to the current (dev-bypass) user.
		const createRes = await request.post("/api/issues", {
			headers: { "X-Workspace-Slug": ctx.workspaceSlug },
			data: {
				projectId: ctx.grantedProjectId,
				title: ISSUE_TITLE,
				priority: "medium",
				assigneeId: me.user.id,
			},
		});
		expect(createRes.status()).toBe(201);
		const issue = (await createRes.json()) as { id: string };

		// -----------------------------------------------------------------------
		// Step 1: Issue appears on /my-issues by default (open)
		// -----------------------------------------------------------------------
		await openMyIssues(page, ctx);
		await expect(page.locator("h1", { hasText: "My Issues" })).toBeVisible({ timeout: 15_000 });

		const issueEntry = page.getByText(ISSUE_TITLE).locator("visible=true").first();
		await expect(issueEntry).toBeVisible({ timeout: 15_000 });

		// -----------------------------------------------------------------------
		// Step 2: Mark the issue done via the API, reload — it should disappear
		// -----------------------------------------------------------------------
		const patchRes = await request.patch(`/api/issues/${issue.id}`, {
			headers: { "X-Workspace-Slug": ctx.workspaceSlug },
			data: { statusId: doneStatus?.id },
		});
		expect(patchRes.ok()).toBe(true);

		await page.reload();
		await expect(page.locator("h1", { hasText: "My Issues" })).toBeVisible({ timeout: 15_000 });
		await expect(page.getByText(ISSUE_TITLE)).toHaveCount(0, { timeout: 10_000 });

		// -----------------------------------------------------------------------
		// Step 3: Toggle "Include done" — the issue reappears
		// -----------------------------------------------------------------------
		await page.getByLabel(/Include done/i).check();
		await expect(page.getByText(ISSUE_TITLE).locator("visible=true").first()).toBeVisible({
			timeout: 10_000,
		});
	});
});
