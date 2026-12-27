/**
 * PROJ-1281: sprint fields. An admin defines a choice list, a person sets it on two
 * active sprints, switches between them from the board, and narrows the sprints page.
 */
import { type Page } from "@playwright/test";
import { expect, readCtx, test, waitForHydration } from "./fixtures";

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

test("defines a sprint field, switches sprints by it on the board, and narrows the list", async ({
	page,
}) => {
	test.skip(!process.env.E2E_BASE_URL, "E2E_BASE_URL not set — skipping live deployment test");
	const ctx = readCtx();
	const run = `${test.info().project.name} ${Date.now()}`;
	const field = `Squad ${run}`;
	const red = "Red";
	const blue = "Blue, with a much longer name than the dropdown has room for on a phone";
	const sprints = [`Alpha ${run}`, `Beta ${run}`];
	const settings = `/settings/sprint-fields?project=${ctx.grantedProjectKey}`;
	const list = `/sprints?projectId=${encodeURIComponent(ctx.grantedProjectId)}`;

	await page.goto(settings);
	await waitForHydration(page, "SprintFieldSettings");
	await page.getByRole("button", { name: "Add field" }).click();
	const form = page.getByRole("dialog", { name: "Add field" });
	await form.getByLabel("Name").fill(field);
	await form.getByLabel("Options, one per line").fill(`${red}\n${blue}`);
	await form.getByRole("button", { name: "Create" }).click();
	await expect(form).toBeHidden();
	await expect(page.getByRole("heading", { name: field })).toBeVisible();
	await expectNoSidewaysScroll(page);

	await page.goto(list);
	await waitForHydration(page, "SprintManager");
	for (const [i, name] of sprints.entries()) {
		await page.getByRole("button", { name: "New sprint", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: "New sprint" });
		await dialog.getByLabel("Name").fill(name);
		await dialog.getByRole("combobox", { name: field }).click();
		await page.getByRole("option", { name: i === 0 ? red : blue }).click();
		await dialog.getByRole("button", { name: "Create sprint" }).click();
		await expect(dialog).toBeHidden();
		const row = sprintRow(page, name);
		await row.getByRole("button", { name: "Start sprint" }).click();
		await expect(row.getByRole("button", { name: "Complete sprint" })).toBeVisible();
	}

	// The board: one value opens its sprint, the other value opens the other.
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

	// The sprints page narrows by the same field, and Back widens it again.
	await page.goto(list);
	await waitForHydration(page, "SprintManager");
	await choose(page, field, blue);
	await expect(sprintRow(page, sprints[1])).toBeVisible();
	await expect(sprintRow(page, sprints[0])).toHaveCount(0);
	await expectNoSidewaysScroll(page);
	await page.reload();
	await waitForHydration(page, "SprintManager");
	await expect(combobox(page, field)).toContainText(blue);
	await expect(sprintRow(page, sprints[0])).toHaveCount(0);
	await choose(page, field, "All");
	await expect(sprintRow(page, sprints[0])).toBeVisible();
	await page.goBack();
	await expect(sprintRow(page, sprints[0])).toHaveCount(0);
	await expect(sprintRow(page, sprints[1])).toBeVisible();
	await choose(page, field, "All");

	// Leave the shared workspace as it was found.
	for (const name of sprints) {
		await sprintRow(page, name)
			.getByRole("button", { name: `Delete sprint ${name}` })
			.click();
		const confirm = page.getByRole("dialog", { name: "Delete sprint?" });
		await confirm.getByRole("button", { name: "Delete sprint" }).click();
		await expect(confirm).toBeHidden();
	}
	await page.goto(settings);
	await waitForHydration(page, "SprintFieldSettings");
	await page.getByRole("button", { name: `Delete ${field}` }).click();
	const confirm = page.getByRole("dialog", { name: `Delete ${field}` });
	await confirm.getByRole("button", { name: "Delete field" }).click();
	await expect(page.getByRole("heading", { name: field })).toHaveCount(0);
});
