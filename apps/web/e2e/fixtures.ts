import * as fs from "node:fs";
import { Agent } from "node:http";
import { test as base, expect, type Page } from "@playwright/test";
import { CTX_FILE, type E2EContext } from "./global-setup";
import { watchScroll } from "./watch-scroll";

// The server closes a connection that has been idle for 5 s, and a request sent down it at
// that moment fails with "socket hang up". Playwright's API client keeps its connections
// open, across tests too, and has no setting for it. A "Connection: close" header is not
// enough: Node still reuses the connection unless the server answers with the same header.
Agent.prototype.keepSocketAlive = () => false;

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
	page: async ({ page }, use) => {
		await use(await live(page));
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
		await context.addInitScript(watchScroll);
		await context.addInitScript(() => {
			document.addEventListener("DOMContentLoaded", () => {
				const style = document.createElement("style");
				style.textContent = "astro-dev-toolbar { display: none !important; }";
				document.head.appendChild(style);
			});
		});
		await use(context);
		// A route handler still running when the browser closes fails the test. After a
		// failure, don't wait: the handler may be held for a step that was never reached.
		const { status, expectedStatus } = test.info();
		const behavior = status === expectedStatus ? "wait" : "ignoreErrors";
		for (const page of context.pages()) await page.unrouteAll({ behavior });
		await context.unrouteAll({ behavior });
	},
});

// `source` holds the URL of the component at fault: Astro names it for a script that
// failed to load, and a render error has it in its stack.
type Fault = { source: string; message: string };
type LiveWindow = Window & { e2eSwapping?: boolean; e2eFaults?: Fault[] };

// Runs in every document before the app's own scripts. The document listeners capture,
// so that they run before the ones in waitInPage that read what they record.
function watchPage() {
	const page = window as LiveWindow;
	page.e2eFaults = [];
	let shown = new URL(location.href);
	document.addEventListener("astro:before-preparation", () => {
		page.e2eSwapping = true;
		page.e2eFaults = [];
	}, true);
	document.addEventListener("astro:page-load", () => {
		page.e2eSwapping = false;
		shown = new URL(location.href);
	}, true);
	// Back and Forward return before the router has fetched the page it will swap in.
	addEventListener("popstate", (event) => {
		const router = document.querySelector('[name="astro-view-transitions-enabled"]');
		const hashOnly =
			location.pathname === shown.pathname &&
			location.search === shown.search &&
			Boolean(location.hash || shown.hash);
		if (router && event.state !== null && !hashOnly) page.e2eSwapping = true;
	});
	// A render error's stack is deep, and the component's frame is near the bottom.
	Error.stackTraceLimit = 50;
	document.addEventListener("astro:hydration-error", (event) => {
		const { componentUrl, error } = (event as CustomEvent).detail;
		const message = `${componentUrl} failed to hydrate: ${error}`;
		page.e2eFaults?.push({ source: componentUrl, message });
	}, true);
	// Astro reports only a script that fails to load. A component that throws while
	// rendering is an unhandled rejection.
	addEventListener("unhandledrejection", (event) => {
		const source = String(event.reason?.stack);
		page.e2eFaults?.push({ source, message: String(event.reason) });
	});
}

function waitInPage(component: string | undefined) {
	const page = window as LiveWindow;
	const selector = component ? `astro-island[component-url*="${component}"]` : "astro-island";
	const events = ["astro:hydrate", "astro:hydration-error", "astro:page-load", "DOMContentLoaded"];
	return new Promise<void>((resolve, reject) => {
		const check = () => {
			const islands = Array.from(document.querySelectorAll(selector));
			const dead = islands.filter((island) => island.hasAttribute("ssr"));
			const names = dead.map((island) => island.getAttribute("component-url"));
			// Anything else that goes wrong on the page is not a reason to stop waiting.
			const faults = (page.e2eFaults ?? []).filter((fault) =>
				names.some((name) => name && fault.source.includes(name))
			);
			const loaded = component
				? islands.length > 0
				: document.readyState === "complete" && !page.e2eSwapping;
			if (dead.length && faults.length) {
				stop();
				const why = faults.map((fault) => fault.message).join("; ");
				reject(new Error(`Islands not live: ${names.join(", ")}. ${why}`));
			} else if (loaded && !dead.length) {
				stop();
				// Preact runs effects a frame after it renders.
				requestAnimationFrame(() => setTimeout(resolve));
			}
		};
		// A rejection is recorded by the listener added first, so look again after it.
		const later = () => queueMicrotask(check);
		const stop = () => {
			for (const name of events) document.removeEventListener(name, check, true);
			removeEventListener("load", check);
			removeEventListener("unhandledrejection", later);
		};
		// Capture, because astro:hydrate does not bubble.
		for (const name of events) document.addEventListener(name, check, true);
		addEventListener("load", check);
		addEventListener("unhandledrejection", later);
		check();
	});
}

/**
 * Waits until the islands can be used: after opening a page, or after following a link
 * inside the app. With `component`, waits for that island alone, for a page held half
 * loaded. The test's own timeout is the only limit.
 */
export async function untilLive(page: Page, component?: string): Promise<void> {
	try {
		await page.evaluate(waitInPage, component);
	} catch (error) {
		// The app redirected while we were waiting.
		if (!String(error).includes("Execution context was destroyed")) throw error;
		await page.waitForLoadState();
		await untilLive(page, component);
	}
}

/** Makes `goto`, `reload`, `goBack` and `goForward` return only once the page is live. */
export async function live(page: Page): Promise<Page> {
	await page.addInitScript(watchPage);
	for (const name of ["goto", "reload", "goBack", "goForward"] as const) {
		const open = page[name].bind(page) as (...args: unknown[]) => Promise<unknown>;
		Object.assign(page, {
			[name]: async (...args: unknown[]) => {
				const response = await open(...args);
				const options = args[name === "goto" ? 1 : 0] as { waitUntil?: string } | undefined;
				const early = ["domcontentloaded", "commit"].includes(options?.waitUntil ?? "");
				if (!early) await untilLive(page);
				return response;
			},
		});
	}
	return page;
}

export { expect };
