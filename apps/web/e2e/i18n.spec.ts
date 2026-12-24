/**
 * Web i18n E2E: switching to Turkish, keeping unsaved text, reloading, creating an
 * issue and a comment in Turkish, and switching back to English without changing
 * user content or the workspace's other users' language.
 *
 * Selectors in the create/comment flow deliberately use stable ids/roles (the
 * create-title id, role="dialog", type="submit", .cm-content) rather than
 * translated button labels where possible; the two locale labels asserted below
 * are catalog values.
 */
import { type Page } from "@playwright/test";
import { expect, readCtx, test, waitForHydration } from "./fixtures";

function trackHydrationErrors(page: Page): string[] {
	const errors: string[] = [];
	page.on("console", (message) => {
		if (message.type() === "error" && /hydrat/i.test(message.text())) errors.push(message.text());
	});
	page.on("pageerror", (error) => {
		if (/hydrat/i.test(error.message)) errors.push(error.message);
	});
	return errors;
}

async function waitForApp(page: Page) {
	await waitForHydration(page, "AccountMenu");
	await expect(page.locator("html")).not.toHaveAttribute("data-i18n-pending");
	await expect(page.locator("html")).not.toHaveAttribute("data-i18n-hydrating");
}

async function openAccountMenu(page: Page) {
	await page.locator(".account-menu-trigger").click();
	await expect(page.locator(".popover-account-menu")).toBeVisible();
}

async function selectLanguage(page: Page, code: "en" | "tr") {
	await openAccountMenu(page);
	await page.locator(".popover-account-menu select").selectOption(code);
	await expect(page.locator("html")).toHaveAttribute("lang", code);
	await expect(page.locator("html")).toHaveAttribute("data-locale", code);
	await expect(page.locator("html")).not.toHaveAttribute("data-i18n-pending");
	await page.keyboard.press("Escape");
	await expect(page.locator(".popover-account-menu")).toHaveCount(0);
}

async function openIssues(page: Page) {
	await page.goto(`/issues?project=${readCtx().grantedProjectKey}`);
	await waitForHydration(page, "IssueList");
	await waitForApp(page);
}

test.describe("Web i18n", () => {
	test("switches to Turkish in place, keeps unsaved text and persists across reload", async ({
		page,
	}) => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
		const hydrationErrors = trackHydrationErrors(page);
		await openIssues(page);

		const search = page.locator('input[type="search"]').first();
		await expect(search).toBeVisible();
		await search.fill("kaydedilmemiş arama");

		await selectLanguage(page, "tr");
		// The search input is state in the page, not serialized into a URL or a
		// translation key: switching language must not clear or replace it.
		await expect(search).toHaveValue("kaydedilmemiş arama");
		// Astro static shell and Preact islands both follow the selection.
		await expect(page.getByRole("link", { name: "İşlerim" }).first()).toBeVisible();
		await expect(page.locator(".account-menu-trigger")).toHaveAttribute(
			"aria-label",
			/^Hesap: /
		);
		await openAccountMenu(page);
		await expect(page.getByRole("menu", { name: "Hesap" })).toBeVisible();
		await expect(page.getByRole("menuitem", { name: "Çıkış yap" })).toBeVisible();
		// The language row's labels and toggle group share a narrow row; Turkish
		// labels must stay on one line instead of wrapping and pushing the row taller.
		const wrappedPreferenceLabels = await page
			.locator(".preferences-row > span")
			.evaluateAll((labels) =>
				labels
					.filter((label) => {
						const lineHeight = Number.parseFloat(getComputedStyle(label).lineHeight) || 0;
						return lineHeight > 0 && label.getBoundingClientRect().height > lineHeight * 1.5;
					})
					.map((label) => label.textContent ?? "")
			);
		expect(wrappedPreferenceLabels).toEqual([]);
		await page.keyboard.press("Escape");
		await expect(page.locator(".popover-account-menu")).toHaveCount(0);

		await page.reload();
		await waitForApp(page);
		await expect(page.locator("html")).toHaveAttribute("lang", "tr");
		await expect(page.getByRole("link", { name: "İşlerim" }).first()).toBeVisible();
		await expect(page.locator(".account-menu-trigger")).toHaveAttribute(
			"aria-label",
			/^Hesap: /
		);

		await selectLanguage(page, "en");
		await expect(page.locator("html")).toHaveAttribute("lang", "en");
		await expect(page.getByRole("link", { name: "My Issues" }).first()).toBeVisible();
		await expect(page.locator(".account-menu-trigger")).toHaveAttribute(
			"aria-label",
			/^Account: /
		);
		expect(hydrationErrors).toEqual([]);
	});

	test("creates an issue and a comment in Turkish, then switches back to English without changing content", async ({
		page,
	}) => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
		const hydrationErrors = trackHydrationErrors(page);
		await openIssues(page);
		await selectLanguage(page, "tr");

		const issueTitle = `E2E işi ${Date.now()} — ğüşiöç`;
		const commentText = `Türkçe yorum ${Date.now()} — ıİ`;

		await page
			.getByRole("button", { name: "Yeni iş", exact: true })
			.first()
			.click();
		const dialog = page.locator('[role="dialog"]').last();
		await expect(dialog).toBeVisible();
		await expect(page.locator("#create-issue-title")).toBeVisible();
		await page.locator("#create-issue-title").fill(issueTitle);
		await dialog.locator('button[type="submit"]').click();
		await expect(dialog).toHaveCount(0);

		const issueLink = page.getByRole("link", { name: issueTitle }).first();
		await expect(issueLink).toBeVisible({ timeout: 20_000 });
		await issueLink.click();
		await waitForHydration(page, "IssueDetail");
		await waitForApp(page);
		await expect(page.locator("main h1")).toContainText(issueTitle);

		await page.getByRole("button", { name: "Yorum ekle…", exact: true }).first().click();
		const editor = page.locator(".cm-content").last();
		await expect(editor).toBeVisible({ timeout: 20_000 });
		await editor.click();
		await page.keyboard.type(commentText);
		await page.getByRole("button", { name: "Yorum yap", exact: true }).click();
		await expect(page.getByText(commentText, { exact: true })).toBeVisible({
			timeout: 20_000,
		});

		await page.reload();
		await waitForHydration(page, "IssueDetail");
		await waitForApp(page);
		await expect(page.locator("html")).toHaveAttribute("lang", "tr");
		await expect(page.locator("main h1")).toContainText(issueTitle);
		await expect(page.getByText(commentText, { exact: true })).toBeVisible();
		await expect(page.locator(".account-menu-trigger")).toHaveAttribute(
			"aria-label",
			/^Hesap: /
		);
		// Long Turkish field labels (Oluşturulma, Güncellenme) must stay inside their
		// column instead of overlapping the values beside them.
		const sidebarLabels = page.locator("[data-sidebar-label]");
		await expect(sidebarLabels.first()).toBeVisible();
		const overflowingLabels = await sidebarLabels.evaluateAll((labels) =>
			labels
				.filter((label) => label.scrollWidth > label.clientWidth)
				.map((label) => label.textContent ?? "")
		);
		expect(overflowingLabels).toEqual([]);

		await selectLanguage(page, "en");
		await expect(page.locator("html")).toHaveAttribute("lang", "en");
		await expect(page.locator("main h1")).toContainText(issueTitle);
		await expect(page.getByText(commentText, { exact: true })).toBeVisible();
		await expect(page.locator(".account-menu-trigger")).toHaveAttribute(
			"aria-label",
			/^Account: /
		);
		expect(hydrationErrors).toEqual([]);
	});

	test("keeps two browser preferences independent in the same workspace", async ({
		page,
		browser,
		ctx,
	}) => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not found — skipping live deployment test");
		await openIssues(page);
		await selectLanguage(page, "tr");
		await expect(page.locator("html")).toHaveAttribute("lang", "tr");

		const other = await browser.newContext({
			baseURL: process.env.E2E_BASE_URL,
			serviceWorkers: "block",
			extraHTTPHeaders: { "X-Workspace-Slug": ctx.workspaceSlug },
		});
		await other.route(/\/api\//, (route) => {
			const request = route.request();
			return route.continue({
				url: request.url().replace(/\/api\/workspaces\/[^/?#]+/, `/api/workspaces/${ctx.workspaceSlug}`),
				headers: { ...request.headers(), "x-workspace-slug": ctx.workspaceSlug },
			});
		});
		const otherPage = await other.newPage();
		await otherPage.goto(`/issues?project=${ctx.grantedProjectKey}`);
		await waitForHydration(otherPage, "IssueList");
		await waitForApp(otherPage);
		await expect(otherPage.locator("html")).toHaveAttribute("lang", "en");
		await expect(otherPage.getByRole("link", { name: "My Issues" }).first()).toBeVisible();
		await expect(otherPage.locator(".account-menu-trigger")).toHaveAttribute(
			"aria-label",
			/^Account: /
		);

		// The first browser's preference is untouched.
		await expect(page.locator("html")).toHaveAttribute("lang", "tr");
		await other.close();
	});
});
