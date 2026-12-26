import { expect, readCtx, test, waitForHydration } from "./fixtures";

test("skipping the display-name prompt restores access to the issue list", async ({ page }) => {
	// Global setup has already onboarded the shared account. Simulate the first
	// visit for this page only, keeping the real PATCH and subsequent reads. The
	// page has more than one /auth/me reader (account menu and live-view gate), so
	// keep the route installed and flip the flag after the skip is saved; unrouting
	// while another GET is still in flight makes route.fulfill throw.
	let needsDisplayName = true;
	await page.route("**/auth/me", async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		const response = await route.fetch();
		await route.fulfill({ response, json: { ...(await response.json()), needsDisplayName } });
	});

	await page.goto(`/issues?project=${readCtx().grantedProjectKey}`);
	const prompt = page.getByRole("dialog", { name: "What should we call you?" });
	await expect(prompt).toBeVisible();

	const saved = page.waitForResponse(
		(res) => res.url().endsWith("/auth/me") && res.request().method() === "PATCH",
	);
	await prompt.getByRole("button", { name: "Skip for now" }).click();
	const response = await saved;
	expect(response.ok()).toBe(true);
	expect(response.request().postDataJSON()).toEqual({ skip: true });
	await expect(prompt).toBeHidden();
	needsDisplayName = false;

	await page.reload();
	await expect(page.getByRole("button", { name: /^Account: / })).toBeVisible();
	await expect(prompt).toBeHidden();
	await page.getByRole("button", { name: "New issue", exact: true }).click();
	await expect(page.getByRole("dialog", { name: "Create new issue" })).toBeVisible();
});

test.describe("display-name prompt on a scrolled phone page", { tag: "@mobile" }, () => {
	test("stays on screen when it opens after scrolling has hidden the top bar", async ({
		page,
		request,
	}) => {
		test.skip(
			!process.env.E2E_BASE_URL,
			"E2E_BASE_URL not set — skipping live deployment test",
		);

		// The review reproduced this at 390px. Build a page tall enough that a real
		// scroll hides `.app-topbar` (see Base.astro's `.topbar-hidden` transform).
		await page.setViewportSize({ width: 390, height: 844 });
		const key = `S${Array.from(
			{ length: 8 },
			() => String.fromCharCode(65 + Math.floor(Math.random() * 26)),
		).join("")}`;
		const projectRes = await request.post("/api/projects", {
			data: { name: `Scroll ${key}`, key },
		});
		expect(projectRes.status()).toBe(201);
		const project = (await projectRes.json()) as { id: string; key: string };
		const statusRes = await request.get("/api/task-statuses");
		const statuses = (await statusRes.json()) as Array<{ id: string; key: string }>;
		const todo = statuses.find((s) => s.key === "todo");
		if (!todo) throw new Error("no todo status");
		for (let n = 1; n <= 12; n++) {
			const issueRes = await request.post("/api/issues", {
				data: {
					projectId: project.id,
					title: `Scroll test issue ${n}`,
					statusId: todo.id,
					priority: "medium",
				},
			});
			expect(issueRes.status()).toBe(201);
		}

		// Hold the GET /auth/me response so the page can be scrolled before
		// `needsDisplayName` opens the prompt. This is the ordering that used to
		// strand the dialog off screen: the top bar was already transformed.
		let releasePrompt!: () => void;
		const promptPending = new Promise<void>((resolve) => {
			releasePrompt = resolve;
		});
		await page.route("**/auth/me", async (route) => {
			if (route.request().method() !== "GET") return route.continue();
			const response = await route.fetch();
			const body = (await response.json()) as Record<string, unknown>;
			await promptPending;
			await route.fulfill({ response, json: { ...body, needsDisplayName: true } });
		});

		await page.goto(`/issues?project=${project.key}`);
		await page.waitForLoadState("load");
		await waitForHydration(page, "AccountMenu");
		await waitForHydration(page, "IssueList");
		await expect(page.getByText("Scroll test issue 12", { exact: true })).toBeVisible({
			timeout: 15_000,
		});
		const scrollHeight = await page.evaluate(() => {
			window.scrollTo(0, document.documentElement.scrollHeight);
			return document.documentElement.scrollHeight;
		});
		expect(scrollHeight).toBeGreaterThan(844);
		await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
		await expect(page.locator("#app-topbar")).toHaveClass(/topbar-hidden/);
		// Let the top bar's 0.2s slide-out finish before the prompt opens.
		await expect(page.locator("#app-topbar")).not.toBeInViewport();

		releasePrompt();
		const prompt = page.getByRole("dialog", { name: "What should we call you?" });
		await expect(prompt).toBeVisible();
		await expect(prompt).toBeInViewport();
		// The page stays scrolled (and the top bar hidden) while the modal locks it.
		await expect(page.locator("#app-topbar")).toHaveClass(/topbar-hidden/);
		expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

		// The modal backdrop is portaled to <body>, outside the transformed top bar.
		expect(await prompt.evaluate((el) => el.closest(".app-topbar, .account-menu") !== null)).toBe(
			false,
		);
		const box = await prompt.boundingBox();
		if (!box) throw new Error("prompt boundingBox() null");
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.y).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width).toBeLessThanOrEqual(390);
		expect(box.y + box.height).toBeLessThanOrEqual(844);
		await expect(prompt.getByRole("button", { name: "Skip for now" })).toBeInViewport();
		await page.unroute("**/auth/me");
	});
});
