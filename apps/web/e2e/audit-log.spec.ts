/**
 * PROJ-1260: an owner opens the audit log from the sidebar, reads a change and filters it.
 * The sentences and states are covered in src/islands/AuditLog.test.tsx.
 *
 * Prerequisites: globalSetup must have written e2e/.e2e-ctx.json (E2E_BASE_URL set).
 */

import { expect, readCtx, test } from "./fixtures";

test("an owner opens the audit log, filters it, and a long address does not overflow", async ({
	page,
	request,
}) => {
	test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");

	const { workspaceSlug } = readCtx();
	const email = `averyveryveryveryveryveryverylongauditlogaddress${Date.now()}@example.com`;
	const invited = await request.post(`/api/workspaces/${workspaceSlug}/members`, {
		data: { email, role: "viewer" },
	});
	expect(invited.status()).toBe(201);

	await page.goto("/help");
	const menu = page.getByRole("button", { name: "Open navigation menu" });
	if (await menu.isVisible()) await menu.click();
	await page.getByRole("link", { name: "Audit log" }).click();

	const added = page.getByRole("listitem").filter({ hasText: `added ${email.split("@")[0]}` });
	await expect(added).toContainText("as viewer");

	await page.getByRole("combobox", { name: "Kind of change" }).click();
	await page.getByRole("option", { name: "Members" }).click();
	await expect(page).toHaveURL(/[?&]kind=member/);
	await expect(added).toBeVisible();

	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth
	);
	expect(overflow).toBeLessThanOrEqual(0);
});
