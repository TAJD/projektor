import { type APIRequestContext, type Page } from "@playwright/test";
import { expect, readCtx, test } from "./fixtures";

// PROJ-1330: editing a wiki page in the block editor. All content here is made up.

const CONTENT = "# Tools\n\n* spade\n* rake\n\nSharpen   the shears.\n";

test.beforeEach(() => {
	test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
});

async function createPage(request: APIRequestContext, title: string) {
	const ctx = readCtx();
	const headers = { "X-Workspace-Slug": ctx.workspaceSlug };
	const res = await request.post("/api/wiki", {
		headers,
		data: {
			title: `${title} ${test.info().project.name} ${Date.now()}`,
			content: CONTENT,
			projectId: ctx.grantedProjectId,
		},
	});
	expect(res.status()).toBe(201);
	const { slug } = (await res.json()) as { slug: string };
	return {
		slug,
		content: async () => {
			const page = await request.get(`/api/wiki/${slug}`, { headers });
			return ((await page.json()) as { content: string }).content;
		},
		save: (content: string) => request.put(`/api/wiki/${slug}`, { headers, data: { content } }),
	};
}

async function edit(page: Page, slug: string) {
	await page.goto(`/wiki/${slug}`);
	await page.getByRole("button", { name: "Edit", exact: true }).click();
	const blocks = page.getByRole("textbox", { name: "Page content" });
	await expect(blocks).toBeVisible();
	return blocks;
}

test("saving changes only the block that was edited", async ({ page, request }) => {
	const wiki = await createPage(request, "E2E one block");
	const blocks = await edit(page, wiki.slug);
	await blocks.getByText("the shears.").click();
	await page.keyboard.press("End");
	await page.keyboard.type(" Twice.");
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await expect(blocks).toBeHidden();
	expect(await wiki.content()).toBe(CONTENT.replace("shears.", "shears. Twice."));
});

test("opening a page to edit and leaving writes nothing", async ({ page, request }) => {
	const wiki = await createPage(request, "E2E only looking");
	const writes: string[] = [];
	page.on("request", (sent) => {
		if (["PUT", "POST", "DELETE"].includes(sent.method()) && sent.url().includes("/api/wiki/"))
			writes.push(`${sent.method()} ${sent.url()}`);
	});
	const blocks = await edit(page, wiki.slug);
	await blocks.getByText("the shears.").click();
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(blocks).toBeHidden();
	// Leaving is what sends an unsaved draft.
	await page.goto("/wiki");
	expect(writes).toEqual([]);
});

test("someone else saving first is reported and the text is kept", async ({ page, request }) => {
	const wiki = await createPage(request, "E2E conflict");
	expect((await wiki.save(`${CONTENT}\nFirst.\n`)).ok()).toBe(true);
	const loaded = page.waitForResponse((res) => res.url().includes("/revisions"));
	const blocks = await edit(page, wiki.slug);
	await loaded;
	await blocks.getByText("the shears.").click();
	await page.keyboard.press("End");
	await page.keyboard.type(" Mine.");
	expect((await wiki.save(CONTENT.replace("the shears.", "the shears. Theirs."))).ok()).toBe(true);
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await expect(page.getByRole("button", { name: "Overwrite with mine" })).toBeVisible();
	await expect(blocks).toContainText("the shears. Mine.");
});

test("the block editor is downloaded only on editing", async ({ page, request }) => {
	const wiki = await createPage(request, "E2E download");
	const scripts: string[] = [];
	page.on("response", async (res) => {
		if (res.url().endsWith(".js") && (await res.text()).includes("be-toolbar"))
			scripts.push(res.url());
	});
	await page.goto(`/wiki/${wiki.slug}`);
	await expect(page.locator(".prose")).toContainText("the shears.");
	await page.waitForLoadState("networkidle");
	expect(scripts).toEqual([]);
	await page.getByRole("button", { name: "Edit", exact: true }).click();
	await expect(page.getByRole("textbox", { name: "Page content" })).toBeVisible();
	expect(scripts).toHaveLength(1);
});

test("the editor fits the screen and [[ offers the wiki's pages", async ({ page, request }) => {
	const target = await createPage(request, "E2E suggested");
	const wiki = await createPage(request, "E2E suggesting");
	const blocks = await edit(page, wiki.slug);
	await blocks.getByText("the shears.").click();
	await page.keyboard.press("End");
	await page.keyboard.type(" [[E2E suggested");
	await page.getByRole("option", { name: target.slug }).click();
	await expect(blocks).not.toContainText("[[E2E suggested");
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - window.innerWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await expect(page.locator(`.prose a[href*="${target.slug}"]`)).toBeVisible();
});
