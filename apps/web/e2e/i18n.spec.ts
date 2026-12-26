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

async function stubTurkishPreference(page: Page) {
	await page.addInitScript(() => {
		window.localStorage.setItem("projektor.locale", "tr");
	});
}

/**
 * Holds the WorkspaceHome island chunk until `release()` is called, so a test can
 * inspect exactly what the page shows while the home page's hydrating boundary is
 * delayed. PR #601 put the Projects heading, membership check and ProjectList inside
 * WorkspaceHome, so that is the boundary the home page now has to wait for.
 */
async function holdWorkspaceHomeChunk(page: Page) {
	let release!: () => void;
	let markSeen!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const seen = new Promise<void>((resolve) => {
		markSeen = resolve;
	});
	await page.route(/WorkspaceHome/, async (route) => {
		markSeen();
		await gate;
		await route.continue();
	});
	return { seen, release };
}

async function abortWorkspaceHomeChunk(page: Page) {
	await page.route(/WorkspaceHome/, (route) => route.abort("failed"));
}

/** Visible body copy plus the accessible names currently exposed to assistive tech. */
function visibleSnapshot(page: Page): Promise<{ text: string; labels: string[] }> {
	return page.evaluate(() => {
		const rendered = (element: Element) => {
			const style = getComputedStyle(element);
			if (style.display === "none" || style.visibility === "hidden") return false;
			const box = element.getBoundingClientRect();
			return box.width > 0 && box.height > 0;
		};
		return {
			text: document.body.innerText,
			labels: Array.from(document.querySelectorAll("[aria-label]"))
				.filter(rendered)
				.map((element) => element.getAttribute("aria-label") ?? ""),
		};
	});
}

async function waitForAllIslandsHydrated(page: Page, component: string) {
	await expect
		.poll(() =>
			page
				.locator(`astro-island[component-url*="${component}"]`)
				.evaluateAll(
					(islands) =>
						islands.length > 0 &&
						islands.every((island) => !island.hasAttribute("ssr"))
				)
		)
		.toBe(true);
}

async function expectLocalizedShellWithoutEnglishLoadingLeak(page: Page) {
	await expect(page.locator("html")).not.toHaveAttribute("data-i18n-pending");
	await expect(page.locator("h1")).toHaveText("Projeler");
	await waitForAllIslandsHydrated(page, "AccountMenu");
	await waitForAllIslandsHydrated(page, "GlossaryHelp");
	await expect(page.locator(".account-menu-trigger")).toBeVisible();
	await expect(page.locator(".account-menu-trigger")).toHaveAttribute("aria-label", /^Hesap/);
	await expect(page.locator('astro-island[component-url*="WorkspaceHome"]').first()).toHaveAttribute(
		"ssr",
		""
	);
	await expect(page.getByText("Loading projects…")).toBeHidden();
	await expect(page.getByText("Loading your workspaces…")).toBeHidden();

	const snapshot = await visibleSnapshot(page);
	expect(snapshot.text).not.toContain("Loading projects");
	expect(snapshot.text).not.toContain("Loading your workspaces");
	expect(snapshot.text).not.toContain("Loading account");
	expect(snapshot.text).not.toContain("My Issues");
	expect(snapshot.labels).not.toContain("Loading account");
	expect(snapshot.labels).not.toContain("Account");
	expect(snapshot.labels).not.toContain("About Groups");
	expect(snapshot.labels).not.toContain("About Tokens");
	expect(snapshot.labels).toContain("Ana gezinme");
	expect(snapshot.labels).toContain("Projeler");
	expect(snapshot.labels).toContain("Gruplar hakkında");
	expect(snapshot.labels).toContain("Token'lar hakkında");
	expect(snapshot.labels.some((label) => label.startsWith("Hesap"))).toBe(true);
}

async function expectLoadedPageLocalized(page: Page) {
	await waitForAllIslandsHydrated(page, "WorkspaceHome");
	await waitForAllIslandsHydrated(page, "AccountMenu");
	await waitForAllIslandsHydrated(page, "GlossaryHelp");
	await expect(page.locator("h1")).toHaveText("Projeler");
	const snapshot = await visibleSnapshot(page);
	expect(snapshot.text).not.toContain("Loading projects");
	expect(snapshot.text).not.toContain("Loading your workspaces");
	expect(snapshot.labels).toContain("Ana gezinme");
	expect(snapshot.labels).toContain("Gruplar hakkında");
	expect(snapshot.labels).toContain("Token'lar hakkında");
	expect(snapshot.labels).not.toContain("About Groups");
	expect(snapshot.labels).not.toContain("About Tokens");
	expect(snapshot.labels.some((label) => label.startsWith("Hesap"))).toBe(true);
}

async function clickHomeFromSidebar(page: Page) {
	await page.evaluate(() => {
		(window as unknown as Record<string, string>).__e2eClientNav = "kept";
	});
	await page.locator('a.sidebar-link[href="/"]').first().click();
	await page.waitForURL((url) => url.pathname === "/");
	await expect(page.locator("h1")).toHaveText("Projeler");
}

async function expectNoFullReload(page: Page) {
	expect(
		await page.evaluate(
			() => (window as unknown as Record<string, string>).__e2eClientNav ?? null
		)
	).toBe("kept");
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
		// The CodeMirror composer holds the same text until the post succeeds; wait for
		// the rendered comment before reloading or switching the language.
		const postedComment = page.getByRole("paragraph").filter({ hasText: commentText });
		await page.getByRole("button", { name: "Yorum yap", exact: true }).click();
		await expect(postedComment).toBeVisible({ timeout: 20_000 });

		await page.reload();
		await waitForHydration(page, "IssueDetail");
		await waitForApp(page);
		await expect(page.locator("html")).toHaveAttribute("lang", "tr");
		await expect(page.locator("main h1")).toContainText(issueTitle);
		await expect(postedComment).toBeVisible();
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
		await expect(postedComment).toBeVisible();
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

	test("localizes the quick capture button and its help article", async ({ page }) => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
		await stubTurkishPreference(page);
		await page.goto("/help");
		await waitForApp(page);

		const heading = page.locator('h2[data-i18n="quickCapture.label"]');
		await expect(heading).toHaveText("Hızlı yakalama");
		const section = page.locator("section").filter({ has: heading });
		await expect(section).toContainText(
			"Sayfadan ayrılmadan bir düşünceyi kaydetmek için üst çubuktaki"
		);
		await expect(section).toContainText("Mac'te). Bir başlık yazıp");
		await expect(section).toContainText("Enter tuşuna basın.");
		await expect(section).not.toContainText("To save a thought");

		await waitForAllIslandsHydrated(page, "QuickCapture");
		const trigger = page.getByRole("button", { name: "Hızlı yakalama" });
		await expect(trigger).toBeVisible();
		await expect(trigger).toHaveAttribute("title", /^Hızlı yakalama \(/);
		await trigger.click();

		const dialog = page.getByRole("dialog", { name: "Hızlı yakalama" });
		await expect(dialog).toBeVisible();
		await expect(dialog.getByRole("textbox", { name: "Başlık" })).toHaveAttribute(
			"placeholder",
			"Aklınızda ne var?"
		);
		await expect(dialog.getByRole("combobox", { name: "Proje" })).toBeVisible();
	});
});

test.describe("Web i18n — hydration boundaries", { tag: "@desktop" }, () => {
	test.beforeEach(() => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
	});

	test("initial load: a delayed WorkspaceHome never hides the shell or leaks its English render", async ({
		page,
	}) => {
		await stubTurkishPreference(page);
		const workspaceHome = await holdWorkspaceHomeChunk(page);
		await page.goto("/", { waitUntil: "domcontentloaded" });
		await workspaceHome.seen;
		await expectLocalizedShellWithoutEnglishLoadingLeak(page);

		workspaceHome.release();
		await waitForHydration(page, "WorkspaceHome");
		await expect(page.getByText("E2E Project").first()).toBeVisible();
		await expectLoadedPageLocalized(page);
		await expect(page.getByText("Loading projects…")).toHaveCount(0);
	});

	test("initial load: a never-loaded WorkspaceHome leaves the localized shell usable", async ({
		page,
	}) => {
		await stubTurkishPreference(page);
		await abortWorkspaceHomeChunk(page);
		await page.goto("/", { waitUntil: "domcontentloaded" });
		await expectLocalizedShellWithoutEnglishLoadingLeak(page);
	});

	test("initial load: a normally loaded WorkspaceHome renders the project list in Turkish", async ({
		page,
	}) => {
		await stubTurkishPreference(page);
		await page.goto("/");
		await expectLoadedPageLocalized(page);
		await expect(page.getByText("E2E Project").first()).toBeVisible();
	});

	test("ClientRouter: a delayed WorkspaceHome stays inside its boundary during the transition", async ({
		page,
	}) => {
		await stubTurkishPreference(page);
		await page.goto(`/issues?project=${readCtx().grantedProjectKey}`);
		await waitForHydration(page, "IssueList");
		await waitForApp(page);

		const workspaceHome = await holdWorkspaceHomeChunk(page);
		await clickHomeFromSidebar(page);
		await expectNoFullReload(page);
		await workspaceHome.seen;
		await expectLocalizedShellWithoutEnglishLoadingLeak(page);

		workspaceHome.release();
		await waitForHydration(page, "WorkspaceHome");
		await expect(page.getByText("E2E Project").first()).toBeVisible();
		await expectLoadedPageLocalized(page);
	});

	test("ClientRouter: a never-loaded WorkspaceHome leaves the localized shell usable", async ({
		page,
	}) => {
		await stubTurkishPreference(page);
		await page.goto(`/issues?project=${readCtx().grantedProjectKey}`);
		await waitForHydration(page, "IssueList");
		await waitForApp(page);

		await abortWorkspaceHomeChunk(page);
		await clickHomeFromSidebar(page);
		await expectNoFullReload(page);
		await expectLocalizedShellWithoutEnglishLoadingLeak(page);
	});

	test("ClientRouter: a normally loaded WorkspaceHome appears in Turkish", async ({ page }) => {
		await stubTurkishPreference(page);
		await page.goto(`/issues?project=${readCtx().grantedProjectKey}`);
		await waitForHydration(page, "IssueList");
		await waitForApp(page);

		await clickHomeFromSidebar(page);
		await expectNoFullReload(page);
		await expectLoadedPageLocalized(page);
		await expect(page.getByText("E2E Project").first()).toBeVisible();
	});
});
