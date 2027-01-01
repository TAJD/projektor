import { Buffer } from "node:buffer";
import { expect, readCtx, test } from "./fixtures";

// PROJ-1331: adding files to a wiki page in the block editor, against the real file store.

const PIXEL = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64",
);

test.beforeEach(() => {
	test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
});

test("an image picked from the / menu is stored, described and shown", async ({ page, request }) => {
	const ctx = readCtx();
	const headers = { "X-Workspace-Slug": ctx.workspaceSlug };
	const made = await request.post("/api/wiki", {
		headers,
		data: {
			title: `E2E files ${test.info().project.name} ${Date.now()}`,
			content: "Intro.",
			projectId: ctx.grantedProjectId,
		},
	});
	const { slug } = (await made.json()) as { slug: string };
	await page.goto(`/wiki/${slug}`);
	await page.getByRole("button", { name: "Edit", exact: true }).click();
	const blocks = page.getByRole("textbox", { name: "Page content" });
	await blocks.getByText("Intro.").click();
	await page.keyboard.press("End");

	// Refused by the server, and then the same place is used again.
	const add = async (file: { name: string; mimeType: string; buffer: Buffer }) => {
		await page.keyboard.type(" /image");
		const chooser = page.waitForEvent("filechooser");
		await page.getByRole("option", { name: "Image or file" }).click();
		await (await chooser).setFiles(file);
	};
	await add({ name: "bad.exe", mimeType: "application/x-msdownload", buffer: PIXEL });
	const notice = page.getByRole("alert").filter({ hasText: "bad.exe" });
	await expect(notice).toContainText("File type not allowed");
	await notice.getByRole("button", { name: "Dismiss" }).click();
	await expect(blocks).toBeFocused();

	await add({ name: "pixel.png", mimeType: "image/png", buffer: PIXEL });
	const image = blocks.getByRole("img", { name: "pixel.png" });
	await expect(image).toBeVisible();
	await image.click();
	await page.getByRole("button", { name: "Image description" }).click();
	await page.getByRole("textbox", { name: "Image description" }).fill("A very small dot");
	await page.keyboard.press("Enter");
	await expect(blocks.getByRole("img", { name: "A very small dot" })).toBeVisible();
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - window.innerWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);

	await page.getByRole("button", { name: "Done", exact: true }).click();
	const shown = page.locator(".prose").getByRole("img", { name: "A very small dot" });
	await expect(shown).toBeVisible();
	expect(await shown.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
});
