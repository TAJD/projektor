import { expect, readCtx, test } from "./fixtures";

// PROJ-825: the "Linked from" list under a wiki page.

test.beforeEach(() => {
	test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
});

test("a linking page is listed and opens when pressed", async ({ page, request }) => {
	const ctx = readCtx();
	const stamp = `${test.info().project.name} ${Date.now()}`;
	const create = async (title: string, content: string) => {
		const made = await request.post("/api/wiki", {
			headers: { "X-Workspace-Slug": ctx.workspaceSlug },
			data: { title, content, projectId: ctx.grantedProjectId },
		});
		expect(made.status()).toBe(201);
		return (await made.json()) as { slug: string };
	};
	const targetTitle = `E2E linked ${stamp}`;
	const sourceTitle = `E2E linking ${stamp} ${"with-a-long-unbroken-word".repeat(4)}`;
	const long = "\n\nA paragraph.".repeat(60);
	const target = await create(targetTitle, `The page linked to.${long}`);
	const source = await create(sourceTitle, `Read [[${targetTitle}]] first.${long}`);

	await page.goto(`/wiki/${target.slug}`);
	await expect(page.getByRole("heading", { name: "Linked from" })).toBeVisible();
	const link = page.getByRole("article").getByRole("link", { name: sourceTitle });
	await expect(page.getByText(`Read [[${targetTitle}]] first.`)).toBeVisible();
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - window.innerWidth
	);
	expect(overflow).toBeLessThanOrEqual(0);
	if (test.info().project.name !== "desktop") {
		expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
	}

	// Gone if the link loads a new document.
	await page.evaluate(() => Object.assign(window, { stayed: true }));
	await link.click();
	await expect(page).toHaveURL(`/wiki/${source.slug}`);
	await expect(page.getByRole("heading", { level: 1, name: sourceTitle })).toBeVisible();
	expect(await page.evaluate(() => "stayed" in window)).toBe(true);
	expect(await page.evaluate(() => window.scrollY)).toBe(0);
});
