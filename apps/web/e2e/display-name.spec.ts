import { expect, readCtx, test } from "./fixtures";

test("skipping the display-name prompt restores access to the issue list", async ({ page }) => {
	// Global setup has already onboarded the shared account. Simulate the first
	// visit for this page only, keeping the real PATCH and subsequent reads.
	await page.route("**/auth/me", async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		const response = await route.fetch();
		await route.fulfill({ response, json: { ...(await response.json()), needsDisplayName: true } });
	});

	await page.goto(`/issues?project=${readCtx().grantedProjectKey}`);
	const prompt = page.getByRole("dialog", { name: "What should we call you?" });
	await expect(prompt).toBeVisible();
	await page.unroute("**/auth/me");

	const saved = page.waitForResponse(
		(res) => res.url().endsWith("/auth/me") && res.request().method() === "PATCH",
	);
	await prompt.getByRole("button", { name: "Skip for now" }).click();
	const response = await saved;
	expect(response.ok()).toBe(true);
	expect(response.request().postDataJSON()).toEqual({ skip: true });
	await expect(prompt).toBeHidden();

	await page.reload();
	await expect(page.getByRole("button", { name: /^Account: / })).toBeVisible();
	await expect(prompt).toBeHidden();
	await page.getByRole("button", { name: "New issue", exact: true }).click();
	await expect(page.getByRole("dialog", { name: "Create new issue" })).toBeVisible();
});
