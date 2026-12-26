import type { Page } from "@playwright/test";
import { expect, readCtx, test, waitForHydration } from "./fixtures";

// The access-request flow needs a signed-in requester who is not a member of this
// workspace (including one who belongs to another workspace). serve.sh enables the gated
// dev-only X-Dev-User-Email override so a throwaway browser context can act as a fresh
// email while the shared dev-bypass identity remains the workspace owner.
function uniqueEmail(prefix: string) {
	return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

function cfAccessHeaders(headers: Record<string, string> | undefined): Record<string, string> {
	const preserved: Record<string, string> = {};
	for (const [name, value] of Object.entries(headers ?? {})) {
		if (name.toLowerCase().startsWith("cf-access-")) preserved[name] = value;
	}
	return preserved;
}

test("a visitor who is not a member of this workspace requests access, an owner approves with a group, and an admin approves without one", async ({
	page,
	request,
	browser,
}) => {
	test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
	test.setTimeout(90_000);
	const ctx = readCtx();
	const projectUse = test.info().project.use;
	const baseURL = projectUse.baseURL ?? process.env.E2E_BASE_URL;
	const deviceOptions = {
		...(projectUse.viewport !== undefined ? { viewport: projectUse.viewport } : {}),
		...(projectUse.isMobile !== undefined ? { isMobile: projectUse.isMobile } : {}),
		...(projectUse.hasTouch !== undefined ? { hasTouch: projectUse.hasTouch } : {}),
		...(projectUse.deviceScaleFactor !== undefined
			? { deviceScaleFactor: projectUse.deviceScaleFactor }
			: {}),
		...(projectUse.userAgent !== undefined ? { userAgent: projectUse.userAgent } : {}),
	};

	const groupName = `Access group ${Date.now()}-${Math.floor(Math.random() * 1000)}`;
	const adminEmail = uniqueEmail("admin");
	const adminInvite = await request.post(`/api/workspaces/${ctx.workspaceSlug}/members`, {
		data: { email: adminEmail, role: "admin" },
	});
	expect(adminInvite.status()).toBe(201);

	const groupRes = await request.post(`/api/workspaces/${ctx.workspaceSlug}/groups`, {
		data: { name: groupName },
	});
	expect(groupRes.status()).toBe(201);
	const group = (await groupRes.json()) as { id: string; name: string };

	async function newIdentityContext(email: string) {
		const context = await browser.newContext({
			baseURL,
			...deviceOptions,
			// Keep this context as the identity: only CF Access headers from the project
			// survive, never the shared bearer token. The seeded workspace matches the
			// e2e fixture's effective workspace for this site.
			extraHTTPHeaders: {
				...cfAccessHeaders(projectUse.extraHTTPHeaders),
				"X-Dev-User-Email": email,
				"X-Workspace-Slug": ctx.workspaceSlug,
			},
			serviceWorkers: "block",
		});
		// Match the fixture's rewrite: the release build embeds PUBLIC_WORKSPACE_SLUG=projektor,
		// while this run uses an isolated workspace. Slug-in-path API calls must follow it.
		await context.route(/\/api\//, (route) => {
			const incoming = route.request();
			return route.continue({
				url: incoming
					.url()
					.replace(/\/api\/workspaces\/[^/?#]+/, `/api/workspaces/${ctx.workspaceSlug}`),
				headers: { ...incoming.headers(), "x-workspace-slug": ctx.workspaceSlug },
			});
		});
		return context;
	}

	async function dismissDisplayNamePrompt(target: Page) {
		const prompt = target.getByRole("dialog", { name: "What should we call you?" });
		await expect(prompt).toBeVisible({ timeout: 15_000 });
		await prompt.getByRole("button", { name: "Skip for now" }).click();
		await expect(prompt).toBeHidden();
	}

	async function submitRequest(
		email: string,
		note?: string,
		options: { memberOfOtherWorkspace?: boolean } = {}
	) {
		const context = await newIdentityContext(email);
		if (options.memberOfOtherWorkspace) {
			const otherSlug = `e2e-other-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
			const created = await request.post("/api/workspaces", {
				data: { name: "Other E2E Workspace", slug: otherSlug },
			});
			expect(created.status()).toBe(201);
			const invited = await request.post(`/api/workspaces/${otherSlug}/members`, {
				headers: { "X-Workspace-Slug": otherSlug },
				data: { email, role: "member" },
			});
			expect(invited.status()).toBe(201);
		}
		const requester = await context.newPage();
		if (projectUse.viewport) {
			expect(requester.viewportSize()).toEqual(projectUse.viewport);
		}
		await requester.goto("/");
		await waitForHydration(requester, "WorkspaceHome");
		// A brand-new identity starts with the optional display-name prompt.
		await dismissDisplayNamePrompt(requester);
		await expect(
			requester.getByRole("heading", { name: "Request workspace access" })
		).toBeVisible({ timeout: 15_000 });
		await expect(requester.locator("#access-request-workspace-slug")).toHaveValue(
			ctx.workspaceSlug
		);
		await requester.locator("#access-request-workspace-slug").fill(ctx.workspaceSlug);
		if (note) await requester.locator("#access-request-message").fill(note);
		await requester.getByRole("button", { name: "Request access", exact: true }).click();
		await expect(requester.getByRole("heading", { name: "Access request sent" })).toBeVisible({
			timeout: 15_000,
		});
		// The caller's own pending read restores that state after a reload.
		await requester.reload();
		await waitForHydration(requester, "WorkspaceHome");
		await expect(requester.getByRole("heading", { name: "Access request sent" })).toBeVisible({
			timeout: 15_000,
		});
		await expect(
			requester.getByRole("button", { name: "Request access", exact: true })
		).toHaveCount(0);
		await context.close();
	}

	// 1. Requester A belongs to another workspace but not this one; asks to join; the
	// owner approves with a group selected.
	const emailA = uniqueEmail("requester");
	const nameA = emailA.split("@")[0];
	await submitRequest(emailA, "Please let me in for the E2E access check", {
		memberOfOtherWorkspace: true,
	});

	await page.goto("/settings/groups");
	await waitForHydration(page, "GroupManager");
	await expect(page.getByRole("tab", { name: /Access requests/i })).toBeVisible({
		timeout: 15_000,
	});
	await page.getByRole("tab", { name: /Access requests/i }).click();

	const rowA = page.locator("li").filter({ hasText: emailA });
	await expect(rowA).toBeVisible({ timeout: 15_000 });
	await expect(rowA.getByText("Please let me in for the E2E access check")).toBeVisible();
	await expect(page.getByText(/Selecting no group is allowed/i)).toBeVisible();
	await rowA.getByRole("checkbox", { name: `Add ${nameA} to group ${groupName}` }).check();
	await rowA.getByRole("button", { name: `Approve ${nameA}` }).click();
	await expect(page.getByText(`Approved ${nameA} as member and added to 1 group.`)).toBeVisible({
		timeout: 15_000,
	});
	await expect(rowA).toHaveCount(0);

	const afterFirst = (await (
		await request.get(`/api/workspaces/${ctx.workspaceSlug}/groups`)
	).json()) as Array<{ id: string; name: string; memberCount: number }>;
	expect(afterFirst.find((g) => g.id === group.id)?.memberCount).toBe(1);

	// 2. Requester B asks to join; the invited admin approves without selecting any group.
	const emailB = uniqueEmail("requester");
	const nameB = emailB.split("@")[0];
	await submitRequest(emailB);

	const adminContext = await newIdentityContext(adminEmail);
	const admin = await adminContext.newPage();
	if (projectUse.viewport) {
		expect(admin.viewportSize()).toEqual(projectUse.viewport);
	}
	await admin.goto("/");
	await waitForHydration(admin, "WorkspaceHome");
	await dismissDisplayNamePrompt(admin);
	await admin.goto("/settings/groups");
	await waitForHydration(admin, "GroupManager");
	await expect(admin.getByRole("tab", { name: /Access requests/i })).toBeVisible({
		timeout: 15_000,
	});
	await admin.getByRole("tab", { name: /Access requests/i }).click();

	const rowB = admin.locator("li").filter({ hasText: emailB });
	await expect(rowB).toBeVisible({ timeout: 15_000 });
	await expect(admin.getByText(/Selecting no group is allowed/i)).toBeVisible();
	const adminRole = rowB.getByLabel(`Role for ${nameB}`);
	await expect(adminRole).toHaveValue("member");
	const adminRoleOptions = await adminRole
		.locator("option")
		.evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
	expect(adminRoleOptions).toEqual(["viewer", "member"]);
	await rowB.getByRole("button", { name: `Approve ${nameB}` }).click();
	await expect(admin.getByText(`Approved ${nameB} as member.`)).toBeVisible({ timeout: 15_000 });
	await expect(rowB).toHaveCount(0);
	await adminContext.close();

	const afterSecond = (await (
		await request.get(`/api/workspaces/${ctx.workspaceSlug}/groups`)
	).json()) as Array<{ id: string; name: string; memberCount: number }>;
	expect(afterSecond.find((g) => g.id === group.id)?.memberCount).toBe(1);

	// Both approved people now appear in the workspace member list. Reload the owner's
	// page because the admin approved B from a separate browser context.
	await page.goto("/settings/groups");
	await waitForHydration(page, "GroupManager");
	await page.getByRole("tab", { name: "Members" }).click();
	await expect(page.getByText(emailA, { exact: true }).filter({ visible: true }).first()).toBeVisible(
		{ timeout: 15_000 }
	);
	await expect(page.getByText(emailB, { exact: true }).filter({ visible: true }).first()).toBeVisible(
		{ timeout: 15_000 }
	);
});
