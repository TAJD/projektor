import { expect, test } from "./fixtures";

test("the console says what moved the page", async ({ page }) => {
	await page.route("**/two-blocks", (route) =>
		route.fulfill({
			contentType: "text/html",
			body: `<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0">
				<div style="height:2000px"></div><div id="tall" style="height:3000px"></div>`,
		})
	);
	await page.goto("/two-blocks");
	await page.evaluate(
		() =>
			new Promise((resolve) => {
				addEventListener("scroll", resolve, { once: true });
				scrollTo(0, 5000);
			})
	);
	const moved = page.waitForEvent("console", (line) => line.text().includes("page 2000"));
	await page.evaluate(() => document.getElementById("tall")?.remove());
	const viewport = await page.evaluate(() => innerHeight);
	expect((await moved).text()).toContain(
		`scroll ${5000 - viewport}, page 5000, viewport ${viewport} -> scroll ${2000 - viewport}, page 2000, viewport ${viewport}; -div#tall in body`
	);
});
