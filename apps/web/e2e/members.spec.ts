/**
 * PROJ-1273: an owner invites, changes the role of and removes a member from the Members tab.
 *
 * Run: pnpm --filter @projektor/web exec playwright test members
 */

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

async function expectNoSidewaysScroll(page: Page) {
	// Not window.innerWidth: mobile emulation widens it to fit whatever overflows.
	const width = await page.evaluate(() => document.documentElement.scrollWidth);
	expect(width).toBeLessThanOrEqual((page.viewportSize()?.width ?? 0) + 1);
}

async function manageMember(page: Page) {
	const name = `averyverylonginvitedmembername${Date.now()}`;
	const email = `${name}@example.com`;
	await page.goto("/settings/groups");
	await page.getByRole("tab", { name: "Members" }).click();

	await page.getByLabel("Email to invite").fill(email);
	await page.getByLabel("Role for the invited person").selectOption("member");
	await page.getByRole("button", { name: "Invite", exact: true }).click();
	const role = page.getByRole("combobox", { name: `Role for ${name}` });
	await expect(role).toHaveValue("member");
	await expectNoSidewaysScroll(page);

	await page.getByLabel("Email to invite").fill(email);
	await page.getByRole("button", { name: "Invite", exact: true }).click();
	await expect(page.getByRole("alert")).toHaveText("Already a member");

	await role.selectOption("viewer");
	const change = page.getByRole("dialog", { name: "Change role?" });
	await expect(change).toContainText("from member to viewer");
	await expectNoSidewaysScroll(page);
	await change.getByRole("button", { name: "Change role" }).click();
	await expect(role).toHaveValue("viewer");

	const remove = page.getByRole("button", { name: `Remove ${name} from the workspace` });
	await remove.click();
	const dialog = page.getByRole("dialog", { name: "Remove from workspace?" });
	await expect(dialog).toContainText("They have no API tokens in this workspace.");
	await expectNoSidewaysScroll(page);
	await dialog.getByRole("button", { name: "Remove member" }).click();
	await expect(remove).toHaveCount(0);
}

test.describe("Managing members (desktop)", { tag: "@desktop" }, () => {
	test("invites, changes the role of and removes a member", async ({ page }) => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
		await manageMember(page);
	});
});

test.describe("Managing members (390×844)", { tag: "@mobile" }, () => {
	test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

	test("invites, changes the role of and removes a member", async ({ page }) => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
		await manageMember(page);
	});
});
