import * as fs from "node:fs";
import { test as base, expect, type Page } from "@playwright/test";
import { CTX_FILE, type E2EContext } from "./global-setup";

export function readCtx(): E2EContext {
	if (!fs.existsSync(CTX_FILE)) {
		throw new Error(
			"e2e/.e2e-ctx.json not found — did globalSetup succeed?\n" +
				"Run with E2E_BASE_URL set to a dev deployment.",
		);
	}
	return JSON.parse(fs.readFileSync(CTX_FILE, "utf-8")) as E2EContext;
}

export const test = base.extend<{ ctx: E2EContext }>({
	// Requests that go through the app's service worker skip `context.route` below, so
	// they would reach the workspace named in the build instead of this run's.
	serviceWorkers: "block",
	ctx: async ({}, use) => {
		await use(readCtx());
	},
	extraHTTPHeaders: async ({ extraHTTPHeaders }, use) => {
		await use({ ...extraHTTPHeaders, "X-Workspace-Slug": readCtx().workspaceSlug });
	},
	context: async ({ context }, use) => {
		const slug = readCtx().workspaceSlug;
		await context.route(/\/api\//, (route) => {
			const request = route.request();
			return route.continue({
				url: request.url().replace(/\/api\/workspaces\/[^/?#]+/, `/api/workspaces/${slug}`),
				headers: { ...request.headers(), "x-workspace-slug": slug },
			});
		});
		await context.addInitScript(() => {
			document.addEventListener("DOMContentLoaded", () => {
				const style = document.createElement("style");
				style.textContent = "astro-dev-toolbar { display: none !important; }";
				document.head.appendChild(style);
			});
		});
		await use(context);
	},
});

export async function waitForHydration(page: Page, component: string) {
	await expect(page.locator(`astro-island[component-url*="${component}"]`).first()).not.toHaveAttribute("ssr");
}

export { expect };
