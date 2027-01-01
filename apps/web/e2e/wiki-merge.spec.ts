import { expect, readCtx, test } from "./fixtures";

// PROJ-1333: two people editing one wiki page at the same time.

test.beforeEach(() => {
	test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
});

test("edits to different blocks are both kept, and a clash names the block", async ({
	page,
	request,
}) => {
	const ctx = readCtx();
	const headers = { "X-Workspace-Slug": ctx.workspaceSlug };
	const made = await request.post("/api/wiki", {
		headers,
		data: {
			title: `E2E merge ${test.info().project.name} ${Date.now()}`,
			content: "First part.\n\nSecond part.",
			projectId: ctx.grantedProjectId,
		},
	});
	const { slug } = (await made.json()) as { slug: string };
	const someoneElseSaves = (content: string) =>
		request.put(`/api/wiki/${slug}`, { headers, data: { content } });

	await page.goto(`/wiki/${slug}`);
	const edit = async (block: string, typed: string) => {
		await page.getByRole("button", { name: "Edit", exact: true }).click();
		const blocks = page.getByRole("textbox", { name: "Page content" });
		await blocks.getByText(block).click();
		await page.keyboard.press("End");
		await page.keyboard.type(typed);
	};
	const save = page.getByRole("button", { name: "Done", exact: true });
	const shown = page.locator(".prose").last();

	await edit("Second part.", " Mine.");
	await someoneElseSaves("First part. Theirs.\n\nSecond part.");
	await save.click();
	await expect(shown).toContainText("First part. Theirs.");
	await expect(shown).toContainText("Second part. Mine.");

	await edit("First part.", " Mine too.");
	await someoneElseSaves("First part. Theirs again.\n\nSecond part. Mine.");
	await save.click();
	const alert = page.getByRole("alert").filter({ hasText: "You both changed these parts:" });
	await expect(alert.getByRole("listitem")).toHaveText(["First part. Theirs again."]);
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - window.innerWidth
	);
	expect(overflow).toBeLessThanOrEqual(0);
	await page.getByRole("button", { name: "Overwrite with mine" }).click();
	await expect(shown).toContainText("First part. Theirs. Mine too.");
});
