/**
 * PROJ-61: Playwright E2E for the kanban board.
 *
 * Test 1 (desktop): drag a card from the Todo column to In Progress.
 *   - Asserts the card appears in In Progress (optimistic update).
 *   - Asserts a PATCH request to /api/issues/:id was fired.
 *
 * Test 2 (mobile, 375×812): the columns stack vertically.
 *
 * Touch drag on the board (long-press, reorder, cross-column) is in touch-drag.spec.ts
 * (PROJ-1192), which replaced the old "drag is suppressed below 640px" test.
 *
 * Prerequisites: globalSetup must have written e2e/.e2e-ctx.json.
 * Target: E2E_BASE_URL pointing at a dev deployment (ENVIRONMENT=development,
 * DEV_USER_EMAIL set for the server-side auth bypass).
 */

import { type APIRequestContext, type Page } from "@playwright/test";
import { expect, readCtx, test } from "./fixtures";

const CARD = "article[data-drag-id]";

async function createTodoIssue(request: APIRequestContext, title: string): Promise<string> {
	const ctx = readCtx();
	const res = await request.post("/api/issues", {
		headers: { "X-Workspace-Slug": ctx.workspaceSlug },
		data: {
			projectId: ctx.grantedProjectId,
			title,
			priority: "medium",
			statusId: ctx.todoStatusId,
		},
	});
	expect(res.status()).toBe(201);
	return ((await res.json()) as { id: string }).id;
}

function uniqueTitle(label: string): string {
	return `${label} ${test.info().project.name} ${Date.now()}`;
}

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

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe("Board – desktop drag", () => {
	test("drag card from Todo to In Progress triggers optimistic update and PATCH", { tag: "@desktop" }, async ({
		page,
		request,
	}) => {
		test.skip(
			!process.env.E2E_BASE_URL,
			"E2E_BASE_URL not set — skipping live deployment test",
		);

		const dragTitle = uniqueTitle("E2E drag test issue");
		const dragIssueId = await createTodoIssue(request, dragTitle);
		const ctx = readCtx();

		await openBoard(page);

		const todoColumn = page.locator('[aria-label="Todo column"]');
		const dragCard = todoColumn.locator(CARD, { hasText: dragTitle });
		await expect(dragCard).toBeVisible({ timeout: 10_000 });

		// Arm a listener for the PATCH before performing the drag.
		const patchPromise = page.waitForRequest(
			(req) =>
				req.method() === "PATCH" && req.url().includes(`/api/issues/${dragIssueId}`),
			{ timeout: 10_000 },
		);

		// Perform HTML5 drag-and-drop.
		const inProgressColumn = page.locator('[aria-label="In Progress column"]');
		await dragCard.dragTo(inProgressColumn);

		// 1. A PATCH to /api/issues/:id must have been fired.
		const patchReq = await patchPromise;
		expect(patchReq.url()).toContain(`/api/issues/${dragIssueId}`);
		const patchBody = patchReq.postDataJSON() as { statusId?: string };
		expect(patchBody.statusId).toBe(ctx.inProgressStatusId);

		// 2. The card must now appear in the In Progress column (optimistic update).
		await expect(
			inProgressColumn.locator(CARD, { hasText: dragTitle }),
		).toBeVisible({ timeout: 5_000 });

		await expect(todoColumn.locator(CARD, { hasText: dragTitle })).toHaveCount(0, {
			timeout: 5_000,
		});
	});
});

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
