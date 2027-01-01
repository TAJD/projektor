import { expect, readCtx, test } from "./fixtures";

// PROJ-1335: ticking a checklist while reading a page.

test.beforeEach(async ({ context }) => {
	test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
	// An intercepted request is dropped once its page is gone, so name the workspace in the page.
	await context.unrouteAll();
	await context.addInitScript((workspace) => {
		const send = window.fetch;
		window.fetch = (input, init = {}) =>
			send(String(input).replace(/\/api\/workspaces\/[^/?#]+/, `/api/workspaces/${workspace}`), {
				...init,
				headers: { ...init.headers, "X-Workspace-Slug": workspace },
			});
	}, readCtx().workspaceSlug);
});

const LIST = "- [ ] Milk\n- [ ] Milk\n- [ ] Bread\n  - [ ] Brown";

async function createPage(request: import("@playwright/test").APIRequestContext) {
	const ctx = readCtx();
	const headers = { "X-Workspace-Slug": ctx.workspaceSlug };
	const made = await request.post("/api/wiki", {
		headers,
		data: {
			title: `E2E ticks ${test.info().project.name} ${Date.now()}`,
			content: `---\nstatus: current\n---\n${LIST}\n\n\`\`\`mermaid\ngraph LR\n  A --> B\n\`\`\``,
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
		save: (content: string) => request.put(`/api/wiki/${slug}`, { headers, data: { content } }),
	};
}

test("a burst of ticks is saved once, without redrawing the page", async ({ page, request }) => {
	const wiki = await createPage(request);
	await page.clock.install();
	await page.goto(`/wiki/${wiki.slug}`);
	const boxes = page.locator(".prose").getByRole("checkbox");
	await expect(boxes.first()).toBeEnabled();
	await expect(boxes.nth(3)).toHaveAccessibleName("Brown");
	// A direct child: while drawing, mermaid puts a throwaway copy in a div there.
	const diagram = page.locator(".prose pre.mermaid > svg");
	await expect(diagram).toBeVisible();
	const drawn = await diagram.elementHandle();

	// The second of two items with the same words, from the keyboard.
	await boxes.nth(1).focus();
	await page.keyboard.press("Space");
	await boxes.nth(3).click();
	expect(await wiki.revisions()).toBe(0);
	const saved = page.waitForResponse((res) => res.request().method() === "PATCH");
	await page.clock.runFor(2000);
	expect((await saved).status()).toBe(200);
	await expect(page.getByRole("button", { name: /History/ })).toContainText("1");

	expect(await wiki.content()).toContain("- [ ] Milk\n- [x] Milk\n- [ ] Bread\n  - [x] Brown");
	expect(await wiki.revisions()).toBe(1);
	await expect(boxes.nth(1)).toBeChecked();
	expect(await drawn?.evaluate((svg) => svg.isConnected)).toBe(true);
});

test("each box has a 44px target that ticks it", async ({ page, request }) => {
	const wiki = await createPage(request);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`/wiki/${wiki.slug}`);
	const targets = page.locator(".prose .task-hit");
	await expect(targets.first().getByRole("checkbox")).toBeEnabled();
	const areas = [];
	for (let i = 0; i < 4; i++) {
		const area = await targets.nth(i).boundingBox();
		if (!area) throw new Error("no target");
		expect(area.width).toBeGreaterThanOrEqual(44);
		expect(area.height).toBeGreaterThanOrEqual(44);
		areas.push(area);
	}
	for (let i = 1; i < 3; i++)
		expect(areas[i].y).toBeGreaterThanOrEqual(areas[i - 1].y + areas[i - 1].height - 1);
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - window.innerWidth
	);
	expect(overflow).toBeLessThanOrEqual(0);

	await page.mouse.click(areas[1].x + 4, areas[1].y + 4);
	await expect(targets.nth(1).getByRole("checkbox")).toBeChecked();
	await expect(targets.nth(0).getByRole("checkbox")).not.toBeChecked();
});

test("boxes becoming usable doesn't move the page", async ({ page, request }) => {
	const wiki = await createPage(request);
	await page.setViewportSize({ width: 390, height: 844 });
	let answer = () => {};
	const held = new Promise<void>((resolve) => {
		answer = resolve;
	});
	await page.route(/projects\?writable=true/, async (route) => {
		await held;
		await route.continue();
	});
	await page.goto(`/wiki/${wiki.slug}`);
	await expect(page.locator(".prose pre.mermaid > svg")).toBeVisible();
	const box = page.locator(".prose").getByRole("checkbox").first();
	// The list above the diagram: the diagram's own height settles on its own time.
	const list = page.locator(".prose > ul");
	await expect(box).toBeDisabled();
	const before = await list.boundingBox();
	answer();
	await expect(box).toBeEnabled();
	expect(await list.boundingBox()).toEqual(before);
});

test("leaving for another part of the app sends the ticks", async ({ page, request }) => {
	const wiki = await createPage(request);
	await page.clock.install();
	await page.goto(`/wiki/${wiki.slug}`);
	await page.locator(".prose").getByRole("checkbox").first().click();
	await page.evaluate(() => {
		const link = document.body.appendChild(document.createElement("a"));
		link.href = "/";
		link.click();
	});
	await expect.poll(wiki.content).toContain("- [x] Milk\n- [ ] Milk");
});

test("the editor opens with the ticks in it", async ({ page, request }) => {
	const wiki = await createPage(request);
	await page.clock.install();
	await page.goto(`/wiki/${wiki.slug}`);
	await page.locator(".prose").getByRole("checkbox").first().click();
	await page.getByRole("button", { name: "Edit", exact: true }).click();
	const editor = page.getByRole("textbox", { name: "Page content" });
	await expect(editor.getByRole("checkbox").first()).toBeChecked();
	expect(await wiki.content()).toContain("- [x] Milk\n- [ ] Milk");
});

test("a tick on a changed line is refused and the page refreshes", async ({ page, request }) => {
	const wiki = await createPage(request);
	await page.clock.install();
	await page.goto(`/wiki/${wiki.slug}`);
	const boxes = page.locator(".prose").getByRole("checkbox");
	await expect(boxes.first()).toBeEnabled();
	await wiki.save((await wiki.content()).replace("- [ ] Milk", "- [ ] Eggs\n- [ ] Milk"));
	await boxes.first().click();
	await page.clock.runFor(2000);

	await expect(page.getByRole("alert")).toContainText("your tick wasn't saved");
	await expect(boxes).toHaveCount(5);
	await expect(boxes.first()).toHaveAccessibleName("Eggs");
	await expect(boxes.first()).not.toBeChecked();
});

// Targets overlap where items are close together; the box itself must stay on top.
test("the very edge of a box ticks that box", async ({ page, request }) => {
	const wiki = await createPage(request);
	await page.goto(`/wiki/${wiki.slug}`);
	const boxes = page.locator(".prose").getByRole("checkbox");
	await expect(boxes.first()).toBeEnabled();
	const box = await boxes.first().boundingBox();
	if (!box) throw new Error("no box");
	await page.mouse.click(box.x + box.width / 2, box.y + box.height - 1);
	await expect(boxes.first()).toBeChecked();
	await expect(boxes.nth(1)).not.toBeChecked();
});
