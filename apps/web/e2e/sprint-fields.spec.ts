/**
 * PROJ-1281: sprint fields. An admin defines a choice list, a person sets it on a
 * sprint, switches between active sprints from the board, and narrows the sprints page.
 */
import { type APIRequestContext, type Page } from "@playwright/test";
import { expect, readCtx, test } from "./fixtures";

const red = "Red";
const blue = "Blue, with a much longer name than the dropdown has room for on a phone";

const combobox = (page: Page, name: string) => page.getByRole("combobox", { name, exact: true });

async function choose(page: Page, name: string, option: string | RegExp) {
	await combobox(page, name).click();
	await page.getByRole("option", { name: option }).click();
}

function sprintRow(page: Page, name: string) {
	return page
		.getByTestId("sprint-row")
		.filter({ has: page.getByRole("link", { name, exact: true }) });
}

async function expectNoSidewaysScroll(page: Page) {
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - window.innerWidth
	);
	expect(overflow).toBeLessThanOrEqual(0);
}

function names() {
	const run = `${test.info().project.name} ${Date.now()}`;
	return { field: `Squad ${run}`, sprints: [`Alpha ${run}`, `Beta ${run}`] };
}

const sprintList = () => `/sprints?projectId=${encodeURIComponent(readCtx().grantedProjectId)}`;

async function send(
	request: APIRequestContext,
	method: "POST" | "PATCH" | "DELETE",
	url: string,
	data?: object
) {
	const response = await request.fetch(url, { method, data });
	expect(response.ok(), `${method} ${url}: ${response.status()}`).toBe(true);
	return response;
}

async function createField(request: APIRequestContext, label: string) {
	const response = await send(request, "POST", "/api/custom-fields", {
		key: `squad_${Date.now()}`,
		label,
		type: "select",
		options: [red, blue],
		appliesTo: "sprint",
		projectId: readCtx().grantedProjectId,
	});
	return (await response.json()) as { id: string; key: string };
}

async function createActiveSprint(
	request: APIRequestContext,
	name: string,
	customFields: Record<string, string>
) {
	const response = await send(request, "POST", "/api/sprints", {
		projectId: readCtx().grantedProjectId,
		name,
		customFields,
	});
	const { id } = (await response.json()) as { id: string };
	await send(request, "PATCH", `/api/sprints/${id}`, { status: "active" });
	return id;
}

/** A field with an active sprint on each of its two values, and how to remove them. */
async function seed(request: APIRequestContext) {
	const { field, sprints } = names();
	const { id, key } = await createField(request, field);
	const ids = [
		await createActiveSprint(request, sprints[0], { [key]: red }),
		await createActiveSprint(request, sprints[1], { [key]: blue }),
	];
	const remove = async () => {
		for (const sprint of ids) await send(request, "DELETE", `/api/sprints/${sprint}`);
		await send(request, "DELETE", `/api/custom-fields/${id}`);
	};
	return { field, sprints, remove };
}

test("defines a sprint field and sets it on a new sprint", async ({ page, request }) => {
	test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
	const { field, sprints } = names();
	const settings = `/settings/sprint-fields?project=${readCtx().grantedProjectKey}`;

	await page.goto(settings);
	await page.getByRole("button", { name: "Add field" }).click();
	const form = page.getByRole("dialog", { name: "Add field" });
	await form.getByLabel("Name").fill(field);
	await form.getByLabel("Options, one per line").fill(`${red}\n${blue}`);
	await form.getByRole("button", { name: "Create" }).click();
	await expect(form).toBeHidden();
	await expect(page.getByRole("heading", { name: field })).toBeVisible();
	await expectNoSidewaysScroll(page);

	// One sprint is already active, so the new one is started alongside it.
	const other = await createActiveSprint(request, sprints[0], {});
	await page.goto(sprintList());
	await page.getByRole("button", { name: "New sprint", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "New sprint" });
	await dialog.getByLabel("Name").fill(sprints[1]);
	await dialog.getByRole("combobox", { name: field }).click();
	await page.getByRole("option", { name: blue }).click();
	await dialog.getByRole("button", { name: "Create sprint" }).click();
	await expect(dialog).toBeHidden();
	const row = sprintRow(page, sprints[1]);
	await row.getByRole("button", { name: "Start sprint" }).click();
	await expect(row.getByRole("button", { name: "Complete sprint" })).toBeVisible();

	// Leave the shared workspace as it was found.
	await row.getByRole("button", { name: `Delete sprint ${sprints[1]}` }).click();
	const confirmSprint = page.getByRole("dialog", { name: "Delete sprint?" });
	await confirmSprint.getByRole("button", { name: "Delete sprint" }).click();
	await expect(confirmSprint).toBeHidden();
	await send(request, "DELETE", `/api/sprints/${other}`);
	await page.goto(settings);
	await page.getByRole("button", { name: `Delete ${field}` }).click();
	const confirmField = page.getByRole("dialog", { name: `Delete ${field}` });
	await confirmField.getByRole("button", { name: "Delete field" }).click();
	await expect(page.getByRole("heading", { name: field })).toHaveCount(0);
});

test("switches sprints on the board by a sprint field", async ({ page, request }) => {
	test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
	const { field, sprints, remove } = await seed(request);

	// One value opens its sprint, the other value opens the other.
	await page.goto(sprintList());
	await sprintRow(page, sprints[0]).getByRole("link", { name: "View issues" }).click();
	const banner = page.getByTestId("sprint-banner");
	await expect(combobox(page, "Sprint")).toContainText(sprints[0]);
	await choose(page, field, blue);
	await expect(combobox(page, "Sprint")).toContainText(sprints[1]);
	await expect(banner).toContainText(`${field}: ${blue}`);
	await expect(page).toHaveURL(/sprintId=/);
	await expectNoSidewaysScroll(page);
	const box = await combobox(page, field).boundingBox();
	if (test.info().project.name !== "desktop") expect(box?.height).toBeGreaterThanOrEqual(44);

	await page.reload();
	await expect(combobox(page, "Sprint")).toContainText(sprints[1]);
	await expect(combobox(page, field)).toContainText(blue);

	await choose(page, field, red);
	await expect(combobox(page, "Sprint")).toContainText(sprints[0]);
	// The board draws the sprint before it adds the history entry that Back needs.
	await expect(page).toHaveURL(/field\.[^=]+=Red\b/);
	await page.goBack();
	await expect(combobox(page, "Sprint")).toContainText(sprints[1]);
	await expect(combobox(page, field)).toContainText(blue);
	await page.goBack();
	await expect(combobox(page, "Sprint")).toContainText(sprints[0]);

	await remove();
});

test("narrows the sprints page by a sprint field, and Back widens it again", async ({
	page,
	request,
}) => {
	test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
	const { field, sprints, remove } = await seed(request);

	await page.goto(sprintList());
	await choose(page, field, blue);
	await expect(sprintRow(page, sprints[1])).toBeVisible();
	await expect(sprintRow(page, sprints[0])).toHaveCount(0);
	await expectNoSidewaysScroll(page);
	await page.reload();
	await expect(combobox(page, field)).toContainText(blue);
	await expect(sprintRow(page, sprints[0])).toHaveCount(0);
	await choose(page, field, "All");
	await expect(sprintRow(page, sprints[0])).toBeVisible();
	await page.goBack();
	await expect(sprintRow(page, sprints[0])).toHaveCount(0);
	await expect(sprintRow(page, sprints[1])).toBeVisible();

	await remove();
});
