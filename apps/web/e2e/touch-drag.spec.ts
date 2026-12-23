/**
 * PROJ-1192, PROJ-1194: drag to reorder by touch and by mouse, in the list, backlog and
 * board. On touch, a long press lifts a row or card and never selects text.
 *
 * Touch tests drive real touch input through CDP `Input.dispatchTouchEvent` (not mouse
 * events) at 390×844 with touch emulation, so they need Chromium. Each test makes its own
 * project, so the rows it drags are the only rows on the page.
 *
 * Run: pnpm --filter @projektor/web exec playwright test touch-drag
 * Prerequisites: globalSetup must have written e2e/.e2e-ctx.json (E2E_BASE_URL set).
 */

import type { APIRequestContext, CDPSession, Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

type View = "list" | "backlog" | "board";
type Point = { x: number; y: number };

/** EDGE_PX in usePointerDrag.ts: a drag this close to the screen edge scrolls the page. */
const SCROLL_EDGE_PX = 48;

async function makeProject(request: APIRequestContext) {
	const key = `D${Array.from({ length: 8 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join("")}`;
	const res = await request.post("/api/projects", { data: { name: `Drag ${key}`, key } });
	expect(res.status()).toBe(201);
	return (await res.json()) as { id: string; key: string };
}

async function statusId(request: APIRequestContext, key: string): Promise<string> {
	const res = await request.get("/api/task-statuses");
	const statuses = (await res.json()) as Array<{ id: string; key: string }>;
	const found = statuses.find((s) => s.key === key);
	if (!found) throw new Error(`no ${key} status`);
	return found.id;
}

/** A fresh project holding `count` issues in the given status. Returns its key. */
async function seed(request: APIRequestContext, status: string, count: number) {
	const { id: projectId, key } = await makeProject(request);
	const sid = await statusId(request, status);
	for (let n = 1; n <= count; n++) {
		const res = await request.post("/api/issues", {
			data: { projectId, title: `Drag item ${n}`, statusId: sid, priority: "medium" },
		});
		expect(res.status()).toBe(201);
	}
	return key;
}

async function open(page: Page, view: View, projectKey: string) {
	await page.addInitScript((v) => localStorage.setItem("issues-view", v), view);
	await page.goto(`/issues?project=${projectKey}`);
	await expect(items(page).first()).toBeVisible({ timeout: 15_000 });
}

function items(page: Page): Locator {
	return page.locator("[data-drag-id]:visible");
}

/** The issue titles in the order the page shows them. */
async function order(page: Page): Promise<string[]> {
	return items(page).evaluateAll((els) =>
		els.map((el) => el.textContent?.match(/Drag item \d+/)?.[0] ?? "")
	);
}

function item(page: Page, n: number): Locator {
	return items(page).filter({ hasText: new RegExp(`Drag item ${n}(?!\\d)`) });
}

function scrollToMiddle(locator: Locator): Promise<void> {
	return locator.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
}

async function center(locator: Locator): Promise<Point> {
	const box = await locator.boundingBox();
	if (!box) throw new Error("no bounding box");
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

function rankSaved(page: Page) {
	return page.waitForResponse(
		(r) => r.request().method() === "POST" && /\/api\/issues\/[^/]+\/rank$/.test(r.url())
	);
}

// ---------------------------------------------------------------------------
// Touch input through CDP
// ---------------------------------------------------------------------------

async function touchStart(cdp: CDPSession, p: Point) {
	await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
}

async function touchMoves(cdp: CDPSession, from: Point, to: Point, steps = 12) {
	for (let i = 1; i <= steps; i++) {
		const t = i / steps;
		await cdp.send("Input.dispatchTouchEvent", {
			type: "touchMove",
			touchPoints: [{ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }],
		});
	}
}

async function touchEnd(cdp: CDPSession) {
	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/**
 * Drag by touch from one point to another. With `longPress`, the finger holds still
 * until the card lifts (the drag ghost appears) before it moves, as a person does.
 * Both points must be clear of the screen edges: there a drag scrolls the page, and `to`
 * would no longer be where it was measured.
 */
async function touchDrag(page: Page, from: Point, to: Point, longPress = false) {
	const height = page.viewportSize()?.height ?? 0;
	for (const { y } of [from, to]) {
		expect(y).toBeGreaterThan(SCROLL_EDGE_PX);
		expect(y).toBeLessThan(height - SCROLL_EDGE_PX);
	}
	const cdp = await page.context().newCDPSession(page);
	await touchStart(cdp, from);
	if (longPress) await expect(page.locator("[data-drag-ghost]")).toBeAttached();
	await touchMoves(cdp, from, to);
	await expect(page.locator("[data-drag-ghost]")).toBeAttached();
	await touchEnd(cdp);
	await expect(page.locator("[data-drag-ghost]")).toHaveCount(0);
	await cdp.detach();
}

function selectedText(page: Page): Promise<string> {
	return page.evaluate(() => getSelection()?.toString() ?? "");
}

/**
 * What the browser may still do by itself with a press on `el`. Headless Chromium never
 * selects text or opens a menu on a long press, so ask it: send each event and see
 * whether the page lets it through.
 */
function nativePress(el: Locator) {
	return el.evaluate((node) => {
		const allowed = (type: string) =>
			node.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
		return {
			userSelect: getComputedStyle(node).userSelect,
			selectstart: allowed("selectstart"),
			contextmenu: allowed("contextmenu"),
			dragstart: allowed("dragstart"),
		};
	});
}

/** How far the page and every scroll container on it have scrolled, summed. */
function scrolled(page: Page): Promise<number> {
	return page.evaluate(() =>
		Array.from(document.querySelectorAll("*")).reduce(
			(sum, el) => sum + el.scrollTop,
			window.scrollY
		)
	);
}

function recordWrites(page: Page): string[] {
	const writes: string[] = [];
	page.on("request", (r) => {
		if (/\/api\/issues\//.test(r.url()) && r.method() !== "GET") writes.push(r.url());
	});
	return writes;
}

test.describe("Touch drag to reorder (390×844)", { tag: "@mobile" }, () => {
	test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

	test.beforeEach(({ browserName }) => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
		test.skip(browserName !== "chromium", "touch is driven through CDP");
	});

	for (const [view, status] of [
		["list", "todo"],
		["backlog", "backlog"],
	] as const) {
		test(`${view}: dragging a row by its handle reorders it, and the order survives a reload`, async ({
			page,
			request,
		}) => {
			const key = await seed(request, status, 3);
			await open(page, view, key);
			await scrollToMiddle(items(page).last());
			const before = await order(page);
			const last = before[2];
			const first = before[0];
			const lastNumber = Number(last.split(" ").pop());
			const firstNumber = Number(first.split(" ").pop());

			const handle = item(page, lastNumber).getByTestId("drag-handle");
			const box = await handle.boundingBox();
			expect(box?.width).toBeGreaterThanOrEqual(44);
			expect(box?.height).toBeGreaterThanOrEqual(44);

			const saved = rankSaved(page);
			await touchDrag(page, await center(handle), await center(item(page, firstNumber)));
			await saved;

			const after = [last, before[0], before[1]];
			await expect.poll(() => order(page)).toEqual(after);
			await page.reload();
			await expect(items(page).first()).toBeVisible({ timeout: 15_000 });
			await expect.poll(() => order(page)).toEqual(after);
		});

		test(`${view}: long-pressing a row's title lifts it, drags it and selects no text`, async ({
			page,
			request,
		}) => {
			const key = await seed(request, status, 3);
			await open(page, view, key);
			await scrollToMiddle(items(page).last());
			const before = await order(page);
			const last = item(page, Number(before[2].split(" ").pop()));
			const first = item(page, Number(before[0].split(" ").pop()));

			const saved = rankSaved(page);
			await touchDrag(page, await center(last.getByText(before[2])), await center(first), true);
			await saved;

			await expect.poll(() => order(page)).toEqual([before[2], before[0], before[1]]);
			expect(await selectedText(page)).toBe("");
			await expect(page).toHaveURL(/\/issues\/?\?/);
		});

		test(`${view}: a swipe that starts on a row scrolls and moves nothing`, async ({
			page,
			request,
		}) => {
			const key = await seed(request, status, 12);
			await open(page, view, key);
			const before = await order(page);
			const writes = recordWrites(page);
			const row = item(page, Number(before[4].split(" ").pop()));
			const start = await center(row);
			// Start on the row's title, away from its handle and pickers.
			const from = { x: start.x - 100, y: start.y };

			const cdp = await page.context().newCDPSession(page);
			await touchStart(cdp, from);
			await touchMoves(cdp, from, { x: from.x, y: from.y - 300 });
			await touchEnd(cdp);
			await cdp.detach();

			await expect.poll(() => scrolled(page)).toBeGreaterThan(0);
			await expect(page.locator("[data-drag-ghost]")).toHaveCount(0);
			expect(await order(page)).toEqual(before);
			expect(writes).toEqual([]);
		});
	}

	for (const [view, status] of [
		["list", "todo"],
		["backlog", "backlog"],
		["board", "todo"],
	] as const) {
		test(`${view}: a hold lifts the item and allows no menu, selection, link drag or tap`, async ({
			page,
			request,
		}) => {
			const key = await seed(request, status, 1);
			await open(page, view, key);
			const writes = recordWrites(page);
			const held = await item(page, 1).boundingBox();
			const cdp = await page.context().newCDPSession(page);
			await touchStart(cdp, await center(item(page, 1).getByText("Drag item 1")));
			const ghost = page.locator("[data-drag-ghost]");
			await expect(ghost).toBeAttached();
			expect((await ghost.boundingBox())?.width).toBeGreaterThan(held?.width ?? 9999);
			const title = item(page, 1).getByText("Drag item 1");
			expect(await nativePress(title)).toEqual({
				userSelect: "none",
				selectstart: false,
				contextmenu: false,
				dragstart: false,
			});
			await touchEnd(cdp);
			await cdp.detach();
			await expect(ghost).toHaveCount(0);
			expect(await selectedText(page)).toBe("");
			expect(writes).toEqual([]);
			await expect(page).toHaveURL(/\/issues\/?\?/);
		});
	}

	test("board: long-press and drag within a column reorders it", async ({ page, request }) => {
		const key = await seed(request, "todo", 3);
		await open(page, "board", key);
		const before = await order(page);
		const last = Number(before[2].split(" ").pop());
		const first = Number(before[0].split(" ").pop());
		const writes = recordWrites(page);
		await scrollToMiddle(item(page, last));

		const saved = rankSaved(page);
		await touchDrag(page, await center(item(page, last)), await center(item(page, first)), true);
		await saved;

		const after = [before[2], before[0], before[1]];
		await expect.poll(() => order(page)).toEqual(after);
		expect(await selectedText(page)).toBe("");
		expect(writes.every((url) => url.endsWith("/rank"))).toBe(true);
		await page.reload();
		await expect(items(page).first()).toBeVisible({ timeout: 15_000 });
		await expect.poll(() => order(page)).toEqual(after);
	});

	test("board: long-press and drag to another column changes the status", async ({
		page,
		request,
	}) => {
		const key = await seed(request, "todo", 2);
		await open(page, "board", key);
		const card = item(page, 1);
		const inProgress = page.locator('[aria-label="In Progress column"]');
		const patch = page.waitForRequest(
			(r) => r.method() === "PATCH" && /\/api\/issues\/[^/]+$/.test(r.url())
		);
		// The In Progress column sits below the fold at phone width: hold the card near the
		// bottom edge and the page scrolls to it.
		const cdp = await page.context().newCDPSession(page);
		const from = await center(card);
		await touchStart(cdp, from);
		await expect(page.locator("[data-drag-ghost]")).toBeAttached();
		const edge = { x: from.x, y: 844 - 10 };
		await touchMoves(cdp, from, edge);
		await expect
			.poll(async () => (await inProgress.boundingBox())?.y ?? 9999)
			.toBeLessThan(844 / 2);
		await touchMoves(cdp, edge, await center(inProgress));
		await touchEnd(cdp);
		await cdp.detach();

		const body = (await patch).postDataJSON() as { statusId?: string };
		expect(body.statusId).toBe(await statusId(request, "in_progress"));
		await expect(inProgress.locator("[data-drag-id]", { hasText: "Drag item 1" })).toBeVisible();
	});

	test("board: a swipe that starts on a card scrolls and moves nothing", async ({
		page,
		request,
	}) => {
		const key = await seed(request, "todo", 8);
		await open(page, "board", key);
		const before = await order(page);
		const writes = recordWrites(page);
		const from = await center(item(page, Number(before[3].split(" ").pop())));

		const cdp = await page.context().newCDPSession(page);
		await touchStart(cdp, from);
		await touchMoves(cdp, from, { x: from.x, y: from.y - 300 });
		await touchEnd(cdp);
		await cdp.detach();

		await expect.poll(() => scrolled(page)).toBeGreaterThan(0);
		await expect(page.locator("[data-drag-ghost]")).toHaveCount(0);
		expect(await order(page)).toEqual(before);
		expect(writes).toEqual([]);
	});

	test("board: tapping a card opens the issue", async ({ page, request }) => {
		const key = await seed(request, "todo", 1);
		await open(page, "board", key);
		const at = await center(item(page, 1).locator("a").first());
		const cdp = await page.context().newCDPSession(page);
		await touchStart(cdp, at);
		await touchEnd(cdp);
		await cdp.detach();
		await expect(page).toHaveURL(new RegExp(`/projects/${key}/issues/1(/|$)`));
	});
});

// ---------------------------------------------------------------------------
// Mouse at desktop width
// ---------------------------------------------------------------------------

async function mouseDrag(page: Page, from: Point, to: Point) {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(to.x, to.y, { steps: 10 });
	await expect(page.locator("[data-drag-ghost]")).toBeAttached();
	await page.mouse.up();
}

test.describe("Mouse drag to reorder (1280px)", { tag: "@desktop" }, () => {
	test.use({ viewport: { width: 1280, height: 800 } });

	test.beforeEach(() => {
		test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
	});

	for (const [view, status] of [
		["list", "todo"],
		["backlog", "backlog"],
	] as const) {
		test(`${view}: dragging a row by its handle reorders it`, async ({ page, request }) => {
			const key = await seed(request, status, 3);
			await open(page, view, key);
			const before = await order(page);
			const first = Number(before[0].split(" ").pop());
			const last = Number(before[2].split(" ").pop());
			const saved = rankSaved(page);
			await mouseDrag(
				page,
				await center(item(page, first).getByTestId("drag-handle")),
				await center(item(page, last))
			);
			await saved;
			await expect.poll(() => order(page)).toEqual([before[1], before[2], before[0]]);
		});
	}

	test("list: dragging the mouse over a row's text selects it and lifts nothing", async ({
		page,
		request,
	}) => {
		const key = await seed(request, "todo", 1);
		await open(page, "list", key);
		const title = await item(page, 1).getByText("Drag item 1").boundingBox();
		if (!title) throw new Error("no bounding box");
		// From the empty space after the title (a press on the link itself drags the link).
		const y = title.y + title.height / 2;
		await page.mouse.move(title.x + title.width + 20, y);
		await page.mouse.down();
		await page.mouse.move(title.x + 2, y, { steps: 10 });
		await expect(page.locator("[data-drag-ghost]")).toHaveCount(0);
		await page.mouse.up();
		expect(await selectedText(page)).toContain("item 1");
	});

	test("board: dragging a card reorders its column and moves it across columns", async ({
		page,
		request,
	}) => {
		const key = await seed(request, "todo", 3);
		await open(page, "board", key);
		const before = await order(page);
		const first = Number(before[0].split(" ").pop());
		const last = Number(before[2].split(" ").pop());

		const saved = rankSaved(page);
		await mouseDrag(page, await center(item(page, last)), await center(item(page, first)));
		await saved;
		await expect.poll(() => order(page)).toEqual([before[2], before[0], before[1]]);
		await expect(page).toHaveURL(/\/issues\/?\?/);

		const inProgress = page.locator('[aria-label="In Progress column"]');
		const patch = page.waitForRequest(
			(r) => r.method() === "PATCH" && /\/api\/issues\/[^/]+$/.test(r.url())
		);
		await mouseDrag(page, await center(item(page, first)), await center(inProgress));
		expect(((await patch).postDataJSON() as { statusId?: string }).statusId).toBe(
			await statusId(request, "in_progress")
		);
		await expect(
			inProgress.locator("[data-drag-id]", { hasText: `Drag item ${first}` })
		).toBeVisible();
	});

	test("board: a card dropped below the last card of its column goes to the end", async ({
		page,
		request,
	}) => {
		const key = await seed(request, "todo", 3);
		await open(page, "board", key);
		const before = await order(page);
		const first = Number(before[0].split(" ").pop());
		const list = page.locator('[aria-label="Todo column"] [data-drag-list]');
		const box = await list.boundingBox();
		const last = await items(page).nth(2).boundingBox();
		if (!box || !last) throw new Error("no bounding box");
		// Below the last card, inside the column's padding: not on any card.
		const below = { x: box.x + box.width / 2, y: Math.min(last.y + last.height + 6, box.y + box.height - 2) };
		const saved = rankSaved(page);
		await mouseDrag(page, await center(item(page, first)), below);
		await saved;
		await expect.poll(() => order(page)).toEqual([before[1], before[2], before[0]]);
	});

	test("list: Alt+Arrow on a focused handle reorders, and the order survives a reload", async ({
		page,
		request,
	}) => {
		const key = await seed(request, "todo", 3);
		await open(page, "list", key);
		const before = await order(page);
		const top = Number(before[0].split(" ").pop());
		const handle = page.getByRole("button", { name: `Reorder ${key}-${top}` });
		await handle.focus();
		const saved = rankSaved(page);
		await page.keyboard.press("Alt+ArrowDown");
		await saved;
		const after = [before[1], before[0], before[2]];
		await expect.poll(() => order(page)).toEqual(after);
		await expect(page.locator("body > [role=status][aria-live=polite]")).toHaveText(`${key}-${top} moved to position 2 of 3`);
		await expect(handle).toBeFocused();
		await page.reload();
		await expect(items(page).first()).toBeVisible({ timeout: 15_000 });
		await expect.poll(() => order(page)).toEqual(after);
	});

	test("board: clicking a card without dragging opens the issue", async ({ page, request }) => {
		const key = await seed(request, "todo", 1);
		await open(page, "board", key);
		await item(page, 1).locator("a").first().click();
		await expect(page).toHaveURL(new RegExp(`/projects/${key}/issues/1(/|$)`));
	});
});
