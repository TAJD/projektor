import { expect, test } from "./fixtures";

test("hashed files are kept, pages are not, and a missing file is a 404 (PROJ-1358)", async ({
	page,
}) => {
	const home = await page.request.get("/");
	expect(home.headers()["cache-control"]).toContain("must-revalidate");
	expect(home.headers()["content-security-policy"]).toContain("default-src 'self'");

	const asset = /\/_astro\/[^"']+\.js/.exec(await home.text())?.[0] as string;
	const script = await page.request.get(asset);
	expect(script.status()).toBe(200);
	expect(script.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");

	const missing = await page.request.get("/_astro/gone.00000000.js");
	expect(missing.status()).toBe(404);
	expect(missing.headers()["cache-control"]).toBe("no-store");
});
