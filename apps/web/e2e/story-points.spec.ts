/** PROJ-1290: clearing story points on an issue sticks after a reload. */
import { expect, readCtx, test } from "./fixtures";

test("clearing story points survives a reload", async ({ page, request }) => {
	const created = await request.post("/api/issues", {
		data: {
			projectId: readCtx().grantedProjectId,
			title: "E2E clear story points",
			customFields: { story_points: "5" },
		},
	});
	expect(created.status()).toBe(201);
	const { id } = (await created.json()) as { id: string };

	await page.goto(`/issues/view?id=${id}`);
	await page.getByRole("button", { name: "Story points: 5. Edit" }).click();
	const points = page.getByRole("textbox", { name: "Story points" });
	await points.fill("");
	await points.press("Enter");
	const unset = page.getByRole("button", { name: "Set story points" });
	await expect(unset).toBeVisible();

	await page.reload();
	await expect(unset).toBeVisible();
});
