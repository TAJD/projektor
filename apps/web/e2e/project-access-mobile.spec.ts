/**
 * PR #604 review follow-up: the project settings Access list at phone width. A long
 * name or email must stay clear of the role select and the Remove button instead of
 * running under them.
 *
 * Run: pnpm --filter @projektor/web exec playwright test project-access-mobile
 * Prerequisites: globalSetup must have written e2e/.e2e-ctx.json (E2E_BASE_URL set).
 */

import { expect, readCtx, test } from "./fixtures";

test.describe("Project settings Access list (390×844)", { tag: "@mobile" }, () => {
	test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

	test("a long name and email stay clear of the role select and Remove button", async ({
		page,
		request,
	}) => {
		test.skip(
			!process.env.E2E_BASE_URL,
			"E2E_BASE_URL not set — skipping live deployment test"
		);
		const ctx = readCtx();
		const local = `averyverylongaccesslistname${Date.now()}`;
		const email = `${local}@example.com`;

		const invited = await request.post(`/api/workspaces/${ctx.workspaceSlug}/members`, {
			data: { email, role: "member" },
		});
		expect(invited.status()).toBe(201);
		const workspace = await request.get(`/api/workspaces/${ctx.workspaceSlug}`);
		expect(workspace.status()).toBe(200);
		const members = (
			(await workspace.json()) as { members: Array<{ id: string; email: string }> }
		).members;
		const member = members.find((m) => m.email === email);
		if (!member) throw new Error(`invited member ${email} not found`);
		const granted = await request.put(`/api/projects/${ctx.grantedProjectId}/access/${member.id}`, {
			data: { role: "viewer" },
		});
		expect(granted.status()).toBe(200);

		await page.goto(`/projects/view/${ctx.grantedProjectId}`);
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: /^Settings for / });
		await expect(dialog).toBeVisible({ timeout: 10_000 });

		const emailText = dialog.getByText(email, { exact: true });
		const roleSelect = dialog.getByLabel(`Role for ${local}`);
		const removeButton = dialog.getByRole("button", { name: `Remove access for ${local}` });
		await expect(emailText).toBeVisible({ timeout: 10_000 });
		await expect(roleSelect).toBeVisible();
		await expect(removeButton).toBeVisible();
		await emailText.scrollIntoViewIfNeeded();

		const emailBox = await emailText.boundingBox();
		const roleBox = await roleSelect.boundingBox();
		const removeBox = await removeButton.boundingBox();
		if (!emailBox || !roleBox || !removeBox) throw new Error("boundingBox() returned null");

		// On a phone the row stacks: the controls sit below the name and email, never on top.
		expect(emailBox.y + emailBox.height).toBeLessThanOrEqual(
			Math.min(roleBox.y, removeBox.y) + 1
		);
		expect(roleBox.x + roleBox.width).toBeLessThanOrEqual(removeBox.x + 1);

		const innerWidth = await page.evaluate(() => window.innerWidth);
		expect(innerWidth).toBeLessThan(640);
		for (const box of [emailBox, roleBox, removeBox]) {
			expect(box.x).toBeGreaterThanOrEqual(0);
			expect(box.x + box.width).toBeLessThanOrEqual(innerWidth + 1);
		}

		// The long email wraps inside its own box instead of overflowing the row.
		const overflow = await emailText.evaluate(
			(el) => el.scrollWidth - (el as HTMLElement).clientWidth
		);
		expect(overflow).toBeLessThanOrEqual(1);
		const scrollOverflow = await page.evaluate(
			() => document.documentElement.scrollWidth - window.innerWidth
		);
		expect(scrollOverflow).toBeLessThanOrEqual(1);
	});
});
