/**
 * PROJ-1244: the Members tab and a project's Access list show where access comes from.
 *
 * Run: pnpm --filter @projektor/web exec playwright test member-access
 */

import type { APIRequestContext, Page } from "@playwright/test";
import { expect, readCtx, test, waitForHydration } from "./fixtures";

async function inviteWithDirectGrant(request: APIRequestContext) {
	const ctx = readCtx();
	const name = `averyverylongdirectgrantname${Date.now()}`;
	const email = `${name}@example.com`;
	const invited = await request.post(`/api/workspaces/${ctx.workspaceSlug}/members`, {
		data: { email, role: "member" },
	});
	expect(invited.status()).toBe(201);
	const workspace = await request.get(`/api/workspaces/${ctx.workspaceSlug}`);
	const { members } = (await workspace.json()) as {
		members: Array<{ id: string; email: string }>;
	};
	const member = members.find((m) => m.email === email);
	if (!member) throw new Error(`invited member ${email} not found`);
	const granted = await request.put(`/api/projects/${ctx.grantedProjectId}/access/${member.id}`, {
		data: { role: "viewer" },
	});
	expect(granted.status()).toBe(200);
	return { name, email };
}

async function expectNoSidewaysScroll(page: Page) {
	// Not window.innerWidth: mobile emulation widens it to fit whatever overflows.
	const width = await page.evaluate(() => document.documentElement.scrollWidth);
	expect(width).toBeLessThanOrEqual((page.viewportSize()?.width ?? 0) + 1);
}

async function removeFromMembersTab(page: Page, name: string) {
	await page.goto("/settings/groups");
	await waitForHydration(page, "GroupManager");
	await page.getByRole("tab", { name: "Members" }).click();

	const remove = page.getByRole("button", {
		name: new RegExp(`^Remove direct access to .* for ${name}$`),
	});
	await expect(remove).toBeVisible();
	await expect(page.getByText("Direct (viewer)").filter({ visible: true }).first()).toBeVisible();
	await remove.scrollIntoViewIfNeeded();
	await expectNoSidewaysScroll(page);

	const dialog = page.getByRole("dialog", { name: "Remove project access" });
	await remove.click();
	await expect(dialog).toContainText(`Remove ${name}'s direct access`);
	await expectNoSidewaysScroll(page);
	await dialog.getByRole("button", { name: "Cancel" }).click();
	await expect(dialog).toHaveCount(0);
	await expect(remove).toBeVisible();

	await remove.click();
	await dialog.getByRole("button", { name: "Remove access" }).click();
	await expect(remove).toHaveCount(0);
}

async function openProjectAccess(page: Page) {
	await page.goto(`/projects/view/${readCtx().grantedProjectId}`);
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: /^Settings for / });
	return dialog.getByRole("list", { name: "Everyone with access" });
}

async function walkThrough(page: Page, request: APIRequestContext) {
	const { name } = await inviteWithDirectGrant(request);

	const everyone = await openProjectAccess(page);
	const row = everyone.getByRole("listitem").filter({ hasText: name });
	await expect(row).toContainText("Direct (viewer)");
	await row.scrollIntoViewIfNeeded();
	await expectNoSidewaysScroll(page);

	await removeFromMembersTab(page, name);
}

test.describe("Project access sources (desktop)", { tag: "@desktop" }, () => {
	test("shows a direct grant on both screens and removes it", async ({ page, request }) => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
		await walkThrough(page, request);
	});
});

test.describe("Project access sources (390×844)", { tag: "@mobile" }, () => {
	test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

	test("shows a direct grant on both screens and removes it", async ({ page, request }) => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
		await walkThrough(page, request);
	});
});
