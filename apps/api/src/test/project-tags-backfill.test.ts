import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { runProjectTagsBackfillOnce } from "../index";
import { backfillProjectTagsFromLegacyLabels } from "../lib/project-tags-backfill";
import { createIssue, getIssue, updateIssue } from "../services/issues";
import { deleteProjectTag, listProjectTags, updateProjectTag } from "../services/project-tags";
import type { ServiceCtx } from "../services/types";
import { seedIssue, seedProjectFixture } from "./helpers";

const KV_KEY = "maint:project-tags-backfill-0088";

describe("PROJ-1163: labels written by the old Worker during the deploy window", () => {
	let ctx: ServiceCtx;
	let workspaceId: string;
	let projectId: string;
	let userId: string;

	beforeEach(async () => {
		const f = await seedProjectFixture({ role: "owner" });
		workspaceId = f.workspaceId;
		projectId = f.projectId;
		userId = f.userId;
		ctx = { db: env.DB, kv: env.KV, r2: env.R2, workspaceId, userId, role: "owner" } as ServiceCtx;
		await env.KV.delete(KV_KEY);
	});

	async function oldWorkerWrites(issueId: string, labels: unknown[]) {
		await env.DB.prepare("UPDATE issues SET labels = ? WHERE id = ?")
			.bind(JSON.stringify(labels), issueId)
			.run();
	}

	async function labelsOf(id: string): Promise<string[]> {
		return ((await getIssue(ctx, { id })) as { labels: string[] }).labels;
	}

	async function tag(name: string) {
		const { items } = (await listProjectTags(ctx, { projectId })) as {
			items: Array<{ id: string; name: string; color: string }>;
		};
		return items.find((t) => t.name === name);
	}

	it("the next scheduled run adds labels the old Worker set, once", async () => {
		const edited = (await createIssue(ctx, { projectId, title: "edited", labels: ["early"] })) as {
			id: string;
		};
		await oldWorkerWrites(edited.id, ["late", "Early"]);
		const created = await seedIssue(workspaceId, projectId, userId, { title: "created by old" });
		await oldWorkerWrites(created.id, ["solo", " spaced\t"]);
		expect(await labelsOf(edited.id)).toEqual(["early"]);

		await runProjectTagsBackfillOnce(env);

		expect(await labelsOf(edited.id)).toEqual(["early", "late"]);
		expect(await labelsOf(created.id)).toEqual(["solo", "spaced"]);
		const colors = await Promise.all(
			["late", "solo", "spaced"].map(async (n) => (await tag(n))?.color)
		);
		expect(new Set(colors)).toEqual(new Set(["#f76b15", "#ffb224", "#46a758"]));
		expect(await env.KV.get(KV_KEY)).toBe("1");

		await oldWorkerWrites(created.id, ["after"]);
		await runProjectTagsBackfillOnce(env);
		expect(await labelsOf(created.id)).toEqual(["solo", "spaced"]);
	});

	it("doesn't bring back labels the new Worker removed before it ran", async () => {
		const ids: string[] = [];
		for (const labels of [["bug", "ui"], ["bug"], ["old-name"], ["src"], ["keep"]]) {
			const seeded = await seedIssue(workspaceId, projectId, userId);
			await oldWorkerWrites(seeded.id, labels);
			ids.push(seeded.id);
		}
		await backfillProjectTagsFromLegacyLabels(env.DB);
		const [edited, deleted, renamed, merged, untouched] = ids;
		expect(await labelsOf(edited)).toEqual(["bug", "ui"]);

		await updateIssue(ctx, edited, { labels: ["ui"] });
		await deleteProjectTag(ctx, { projectId, tagId: (await tag("bug"))?.id });
		await updateProjectTag(ctx, {
			projectId,
			tagId: (await tag("old-name"))?.id,
			name: "new-name",
		});
		await updateProjectTag(ctx, { projectId, tagId: (await tag("src"))?.id, name: "KEEP" });

		await runProjectTagsBackfillOnce(env);

		expect(await labelsOf(edited)).toEqual(["ui"]);
		expect(await labelsOf(deleted)).toEqual([]);
		expect(await labelsOf(renamed)).toEqual(["new-name"]);
		expect(await labelsOf(merged)).toEqual(["KEEP"]);
		expect(await labelsOf(untouched)).toEqual(["KEEP"]);
		const names = (
			(await listProjectTags(ctx, { projectId })) as { items: Array<{ name: string }> }
		).items.map((t) => t.name);
		expect(names).toEqual(["KEEP", "new-name", "ui"]);
	});
});
