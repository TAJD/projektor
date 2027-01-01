import type { Page } from "@playwright/test";
import { expect, readCtx, test } from "./fixtures";

// PROJ-1334: an edit saves itself, and others see it after a pause or on leaving.

test.beforeEach(async ({ context }) => {
	test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
	// Playwright drops an intercepted request once its page is gone, and a real browser
	// sends it. So these tests name the run's workspace from inside the page instead.
	await context.unrouteAll();
	await context.addInitScript((workspace) => {
		const send = window.fetch;
		window.fetch = (input, init = {}) =>
			send(input, { ...init, headers: { ...init.headers, "X-Workspace-Slug": workspace } });
	}, readCtx().workspaceSlug);
});

type Request = Page["request"];

async function createPage(request: Request, name: string, content: string) {
	const ctx = readCtx();
	const headers = { "X-Workspace-Slug": ctx.workspaceSlug };
	const made = await request.post("/api/wiki", {
		headers,
		data: {
			title: `E2E ${name} ${test.info().project.name} ${Date.now()}`,
			content,
			projectId: ctx.grantedProjectId,
		},
	});
	const { slug } = (await made.json()) as { slug: string };
	const get = async (path: string) =>
		(await request.get(`/api/wiki/${slug}${path}`, { headers })).json();
	return {
		slug,
		content: async () => ((await get("")) as { content: string }).content,
		revisions: async () => ((await get("/revisions")) as unknown[]).length,
	};
}

async function edit(page: Page, slug: string, block: string, typed: string) {
	await page.goto(`/wiki/${slug}`);
	await page.getByRole("button", { name: "Edit", exact: true }).click();
	const text = page.getByRole("textbox", { name: "Page content" });
	await text.getByText(block).click();
	await page.keyboard.press("End");
	await page.keyboard.type(typed);
	return text;
}

test("others see an edit after a pause, without leaving the editor", async ({ page, request }) => {
	const wiki = await createPage(request, "pause", "First.\n\nLast.");
	await page.clock.install();
	const text = await edit(page, wiki.slug, "First.", " More.");
	const status = page.locator("#wiki-save-status");
	await page.clock.runFor(2000);
	await expect(status).toContainText("Draft saved");
	expect(await wiki.content()).toBe("First.\n\nLast.");

	await page.clock.runFor(30_000);
	await expect(status).toContainText("Visible to others");
	expect(await wiki.content()).toBe("First. More.\n\nLast.");

	// The caret stays put, so typing goes on where it was.
	await page.keyboard.type(" And more.");
	await expect(text).toContainText("First. More. And more.");
	await page.getByRole("button", { name: "Done", exact: true }).click();
	await expect(text).toBeHidden();
	expect(await wiki.content()).toBe("First. More. And more.\n\nLast.");
	expect(await wiki.revisions()).toBe(2);
});

for (const [where, leave] of [
	["the site", (page: Page) => page.goto("about:blank")],
	// The app's own links swap the page without unloading it.
	["for another part of the app", (page: Page) => page.evaluate(() => {
		const link = document.body.appendChild(document.createElement("a"));
		link.href = "/";
		link.click();
	})],
] as const) {
	test(`leaving ${where} publishes, and nothing is left to restore`, async ({ page, request }) => {
		const wiki = await createPage(request, "leaving", "First.");
		await edit(page, wiki.slug, "First.", " Left.");
		await expect(page.locator("#wiki-save-status")).toContainText("Draft saved");
		await leave(page);
		await expect(page.locator("#wiki-save-status")).toHaveCount(0);
		await expect.poll(wiki.content).toBe("First. Left.");

		await page.goto(`/wiki/${wiki.slug}`);
		const drafts = page.waitForResponse((res) => res.url().endsWith("/draft"));
		await page.getByRole("button", { name: "Edit", exact: true }).click();
		expect(await (await drafts).json()).toBeNull();
	});
}

test("text typed without a connection is offered again", async ({ page, request, context }) => {
	const wiki = await createPage(request, "offline", "First.");
	await edit(page, wiki.slug, "First.", "");
	await context.setOffline(true);
	await page.keyboard.type(" Kept.");
	await expect(page.locator("#wiki-save-status")).toContainText("No connection");
	await page.close();
	await context.setOffline(false);

	const next = await context.newPage();
	await next.goto(`/wiki/${wiki.slug}`);
	await next.getByRole("button", { name: "Edit", exact: true }).click();
	await next.getByRole("button", { name: "Restore", exact: true }).click();
	await expect(next.getByRole("textbox", { name: "Page content" })).toContainText("First. Kept.");
});

test("a page marked current changes only on Publish, with its state in view", async ({
	page,
	request,
}) => {
	const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i}.`).join("\n\n");
	const before = `---\nstatus: current\n---\n${long}`;
	const wiki = await createPage(request, "current", before);
	await page.clock.install();
	await edit(page, wiki.slug, "Paragraph 20.", "");
	const status = page.locator("#wiki-save-status");
	const height = (await status.boundingBox())?.height;
	await page.keyboard.type(" Better.");
	await page.clock.runFor(60_000);
	await expect(status).toContainText("once you publish");
	await expect(status).toBeInViewport({ ratio: 1 });
	// A second line would grow over the text being typed.
	expect((await status.boundingBox())?.height).toBe(height);
	expect(await wiki.content()).toBe(before);

	const caretAboveStatus = await page.evaluate(() => {
		const caret = getSelection()?.getRangeAt(0).getBoundingClientRect();
		const bar = document.getElementById("wiki-save-status")?.getBoundingClientRect();
		return !!caret && !!bar && caret.bottom <= bar.top;
	});
	expect(caretAboveStatus).toBe(true);
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - window.innerWidth
	);
	expect(overflow).toBeLessThanOrEqual(0);

	await page.getByRole("button", { name: "Publish", exact: true }).click();
	await expect(status).toBeHidden();
	expect(await wiki.content()).toBe(before.replace("Paragraph 20.", "Paragraph 20. Better."));
});
