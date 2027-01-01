// Code blocks on a shared page: no session, so only what every reader gets. All content
// here is made up.
import { expect, live, readCtx, test } from "./fixtures";

const SOURCE = 'for bed in 1 2 3; do\n\techo "watering $bed"\ndone';

test("colours a code block and copies its source", async ({ page, request }) => {
	test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
	const ctx = readCtx();
	const headers = { "X-Workspace-Slug": ctx.workspaceSlug };
	const created = await request.post("/api/issues", {
		headers,
		data: {
			projectId: ctx.grantedProjectId,
			title: "E2E code block issue",
			body: `> [!TIP]\n> \`\`\`bash\n${SOURCE.replace(/^/gm, "> ")}\n> \`\`\``,
		},
	});
	const issue = (await created.json()) as { id: string };
	const shared = await request.post(`/api/issues/${issue.id}/share`, { headers });
	const share = (await shared.json()) as { token: string };

	const context = await page.context().browser()?.newContext();
	const reader = context && (await live(await context.newPage()));
	if (!reader) throw new Error("failed to create an unauthenticated browser context");
	try {
		// WebKit gives a test no clipboard to read back.
		await reader.addInitScript(() => {
			Object.defineProperty(navigator, "clipboard", {
				value: {
					writeText: async (text: string) => {
						(window as unknown as { copied: string }).copied = text;
					},
				},
			});
		});
		await reader.goto(`/share/${share.token}`);
		await expect(reader.locator("pre code .hljs-keyword").first()).toHaveText("for");
		await reader.getByRole("button", { name: "Copy", exact: true }).click();
		await expect(reader.getByRole("status").filter({ hasText: "Copied" })).toHaveCount(1);
		expect(await reader.evaluate(() => (window as unknown as { copied: string }).copied)).toBe(
			SOURCE,
		);
	} finally {
		await context?.close();
	}
});
