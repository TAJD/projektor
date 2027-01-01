/**
 * PROJ-310: the editor freeze regression (PROJ-305/306).
 *
 * MarkdownEditor hands every change to its parent and gets it back as the `value` prop a
 * frame or more later. If it applies that late echo to the document, the keystrokes typed
 * in between are lost and the editor seems to stop accepting input. Only a real browser
 * has keys arriving between a render and its effects, so typing without a delay is what
 * reproduces it.
 */

import { type Page } from "@playwright/test";
import { expect, readCtx, test } from "./fixtures";

const TEXT = Array.from({ length: 30 }, (_, i) => `b${i}-word`).join(" ");

/** Replaces the editor's content by typing, then checks that no keystroke was lost. */
async function typeAndCheck(page: Page, finish: string) {
	const editor = page.locator(".cm-content").first();
	await editor.click();
	await page.keyboard.press("Control+a");
	await page.keyboard.press("Delete");
	await page.keyboard.type(TEXT);
	await expect(editor).toHaveText(TEXT);

	await page.keyboard.press("Control+a");
	await page.getByTitle("Bold (Ctrl+B)").click();
	await expect(editor).toHaveText(`**${TEXT}**`);

	await page.locator("button", { hasText: finish }).click();
	await expect(page.locator(".prose strong")).toHaveText(TEXT);
}

test.describe("Editor freeze regression", { tag: "@desktop" }, () => {
	test.beforeEach(() => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
	});

	test("wiki page editor keeps every keystroke of fast typing", async ({ page }) => {
		await page.goto(`/wiki?projectId=${readCtx().grantedProjectId}`);

		await page.getByRole("button", { name: "New page", exact: true }).click();
		await page.locator("#create-title").fill(`E2E Freeze Test Wiki Page ${Date.now()}`);
		await page.getByRole("button", { name: "Edit as Markdown" }).click();
		await page.locator(".cm-content").first().click();
		// The create form's editor hung the tab on its first keystroke (PROJ-312).
		await page.keyboard.type("seed");
		await page.locator("button", { hasText: "Create page" }).click();

		await page.getByRole("button", { name: "Edit", exact: true }).click();
		const blocks = page.getByRole("textbox", { name: "Page content" });
		await blocks.click();
		await page.keyboard.press("Control+a");
		await page.keyboard.type(TEXT);
		await expect(blocks).toHaveText(TEXT);

		await page.getByRole("button", { name: "Edit as Markdown" }).click();
		await typeAndCheck(page, "Done");
	});

	test("issue description editor keeps every keystroke of fast typing", async ({ page }) => {
		await page.goto(`/issues/view?id=${readCtx().testIssueId}`);
		await page.getByTitle("Edit description").click();
		await typeAndCheck(page, "Save");
	});
});
