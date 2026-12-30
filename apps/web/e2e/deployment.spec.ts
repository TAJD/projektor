/**
 * PROJ-1276: administrators are managed on the deployment page and take ownership from it.
 *
 * Run: pnpm --filter @projektor/web exec playwright test deployment
 */

import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test, waitForHydration } from "./fixtures";

const unique = (name: string) => `${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

async function expectNoSidewaysScroll(page: Page) {
	// Not window.innerWidth: mobile emulation widens it to fit whatever overflows.
	const width = await page.evaluate(() => document.documentElement.scrollWidth);
	expect(width).toBeLessThanOrEqual((page.viewportSize()?.width ?? 0) + 1);
}

async function openPage(page: Page) {
	await page.goto("/settings/deployment");
	await waitForHydration(page, "DeploymentSettings");
	await expect(page.getByRole("heading", { name: "Administrators" })).toBeVisible();
}

/** A workspace someone else owns, where the dev user is left as a viewer. */
async function someoneElsesWorkspace(request: APIRequestContext) {
	const name = unique("A very long workspace name owned by someone else");
	const slug = unique("theirs");
	const headers = { "X-Workspace-Slug": slug };
	expect((await request.post("/api/workspaces", { data: { name, slug } })).status()).toBe(201);
	const invited = await request.post(`/api/workspaces/${slug}/members`, {
		headers,
		data: { email: `${unique("their-owner")}@example.com`, role: "owner" },
	});
	expect(invited.status()).toBe(201);
	const { members } = (await (
		await request.get(`/api/workspaces/${slug}`, { headers })
	).json()) as { members: Array<{ id: string; email: string }> };
	const me = members.find((m) => m.email === "dev@projektor.dev");
	const demoted = await request.patch(`/api/workspaces/${slug}/members/${me?.id}`, {
		headers,
		data: { role: "viewer" },
	});
	expect(demoted.status()).toBe(200);
	return name;
}

async function addsAndRemovesAnAdministrator(page: Page) {
	const email = `${unique("averyveryveryverylongadministratorname")}@example.com`;
	await openPage(page);

	await page.getByLabel("Email address").fill(email);
	await page.getByRole("button", { name: "Add administrator" }).click();
	const remove = page.getByRole("button", { name: `Remove ${email}` });
	await expect(remove).toBeVisible();
	await expect(page.getByText(`added ${email} as an administrator`)).toBeVisible();
	await expectNoSidewaysScroll(page);

	await remove.click();
	const dialog = page.getByRole("dialog", { name: "Remove administrator" });
	await expect(dialog).toContainText(email);
	await expectNoSidewaysScroll(page);
	await dialog.getByRole("button", { name: "Remove", exact: true }).click();
	await expect(remove).toHaveCount(0);
	await expect(page.getByText(`removed ${email} as an administrator`)).toBeVisible();
}

async function takesOwnership(page: Page, request: APIRequestContext) {
	const name = await someoneElsesWorkspace(request);
	await openPage(page);

	const take = page.getByRole("button", { name: `Become owner of ${name}` });
	await take.scrollIntoViewIfNeeded();
	await expectNoSidewaysScroll(page);
	await take.click();
	const dialog = page.getByRole("dialog", { name: "Become owner" });
	await expect(dialog).toContainText(name);
	await dialog.getByRole("button", { name: "Become owner" }).click();

	await expect(take).toHaveCount(0);
	const card = page.getByRole("listitem").filter({ hasText: name });
	await expect(card).toContainText("Your role: owner");
}

/** Every workspace request is refused, as for someone who belongs to none. */
async function worksWithoutAWorkspace(page: Page) {
	await page.route("**/api/**", (route) =>
		route.fulfill({ status: 403, json: { error: "Forbidden" } })
	);
	await openPage(page);
	await expect(page.getByRole("heading", { name: "Workspaces" })).toBeVisible();
	await expect(page.locator('a[href="/settings/deployment"]')).toHaveCount(1);
	await expectNoSidewaysScroll(page);
}

function scenarios(tag: "@desktop" | "@mobile") {
	test(`adds and removes an administrator ${tag}`, ({ page }) =>
		addsAndRemovesAnAdministrator(page));
	test(`takes ownership of a workspace ${tag}`, ({ page, request }) =>
		takesOwnership(page, request));
	test(`works for an administrator with no workspace ${tag}`, ({ page }) =>
		worksWithoutAWorkspace(page));
}

test.describe("the deployment page", () => {
	scenarios("@desktop");

	test.describe("on a phone", () => {
		test.use({ viewport: { width: 390, height: 844 } });
		scenarios("@mobile");
	});
});
