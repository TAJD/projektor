import { expect, test } from "./fixtures";

test("a test can end while a route handler is still running (PROJ-1319)", async ({ page }) => {
	await page.goto("/");
	const asked = new Promise<void>((resolve) => {
		page.route("**/auth/me?late", async (route) => {
			resolve();
			const response = await route.fetch();
			expect(response.status()).toBe(200);
			await route.fulfill({ response, json: await response.json() });
		});
	});
	await page.evaluate(() => void fetch("/auth/me?late"));
	await asked;
});
