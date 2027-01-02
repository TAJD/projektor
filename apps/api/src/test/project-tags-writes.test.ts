import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConflictError, ValidationError } from "../services/errors";
import { createIssue } from "../services/issue-create";
import { updateIssue } from "../services/issue-update";
import { getIssue, listIssues, searchIssues } from "../services/issues";
import { listProjectTags, updateProjectTag } from "../services/project-tags";
import type { ServiceCtx } from "../services/types";
import { seedProjectFixture } from "./helpers";

type Tag = { id: string; name: string; color: string; usageCount: number };

describe("PROJ-1163 review: tag writes", () => {
	let ctx: ServiceCtx;
	let projectId: string;
	let events: Array<{ type: string; data: { updates?: Record<string, unknown> } }>;

	beforeEach(async () => {
		const f = await seedProjectFixture({ role: "owner" });
		projectId = f.projectId;
		events = [];
		const hub = {
			idFromName: (name: string) => name,
			get: () => ({
				fetch: async (_url: string, init: { body: string }) => {
					events.push(JSON.parse(init.body));
					return new Response("ok");
				},
			}),
		};
		ctx = {
			db: env.DB,
			kv: env.KV,
			r2: env.R2,
			workspaceId: f.workspaceId,
			userId: f.userId,
			role: "owner",
			workspaceHub: hub,
		} as unknown as ServiceCtx;
	});
	afterEach(() => vi.restoreAllMocks());

	async function tags(): Promise<Tag[]> {
		return ((await listProjectTags(ctx, { projectId })) as { items: Tag[] }).items;
	}

	async function labelsOf(id: string): Promise<string[]> {
		return ((await getIssue(ctx, { id })) as { labels: string[] }).labels;
	}

	async function danglingLinks(): Promise<number> {
		const row = await env.DB.prepare(
			`SELECT COUNT(*) AS n FROM issue_tags it
			 WHERE it.workspace_id = ? AND NOT EXISTS (SELECT 1 FROM project_tags t WHERE t.id = it.tag_id)`
		)
			.bind(ctx.workspaceId)
			.first<{ n: number }>();
		return row?.n ?? 0;
	}

	function beforeNextBatch(run: () => Promise<unknown>) {
		const original = env.DB.batch.bind(env.DB);
		vi.spyOn(env.DB, "batch").mockImplementationOnce(async (statements) => {
			await run();
			return original(statements);
		});
	}

	async function mergeSetup() {
		const issue = (await createIssue(ctx, {
			projectId,
			title: "merge me",
			labels: ["source", "target"],
		})) as { id: string };
		const only = (await createIssue(ctx, {
			projectId,
			title: "source only",
			labels: ["source"],
		})) as {
			id: string;
		};
		const all = await tags();
		return {
			issue: issue.id,
			only: only.id,
			source: all.find((t) => t.name === "source") as Tag,
			target: all.find((t) => t.name === "target") as Tag,
		};
	}

	it("a merge whose target is deleted mid-flight changes nothing", async () => {
		const s = await mergeSetup();
		beforeNextBatch(() =>
			env.DB.prepare("DELETE FROM project_tags WHERE id = ?").bind(s.target.id).run()
		);

		await expect(
			updateProjectTag(ctx, { projectId, tagId: s.source.id, name: "TARGET" })
		).rejects.toBeInstanceOf(ConflictError);

		expect((await tags()).map((t) => t.name)).toEqual(["source"]);
		expect(await labelsOf(s.only)).toEqual(["source"]);
		expect(await labelsOf(s.issue)).toEqual(["source"]);
		await env.DB.prepare("DELETE FROM issue_tags WHERE tag_id = ?").bind(s.target.id).run();
		expect(await danglingLinks()).toBe(0);
	});

	it("a merge whose target is renamed mid-flight changes nothing and leaves name and fold in step", async () => {
		const s = await mergeSetup();
		beforeNextBatch(() =>
			env.DB.prepare("UPDATE project_tags SET name = 'other', name_fold = 'other' WHERE id = ?")
				.bind(s.target.id)
				.run()
		);

		await expect(
			updateProjectTag(ctx, { projectId, tagId: s.source.id, name: "Target" })
		).rejects.toBeInstanceOf(ConflictError);

		const rows = await env.DB.prepare(
			"SELECT name, name_fold FROM project_tags WHERE project_id = ? ORDER BY name_fold"
		)
			.bind(projectId)
			.all<{ name: string; name_fold: string }>();
		expect(rows.results).toEqual([
			{ name: "other", name_fold: "other" },
			{ name: "source", name_fold: "source" },
		]);
		expect(await labelsOf(s.only)).toEqual(["source"]);
		expect(await danglingLinks()).toBe(0);
	});

	it("an uncontended merge still merges", async () => {
		const s = await mergeSetup();
		const merged = (await updateProjectTag(ctx, {
			projectId,
			tagId: s.source.id,
			name: "Target",
		})) as Tag & { mergedFrom: string };
		expect(merged).toMatchObject({ id: s.target.id, name: "Target", usageCount: 2 });
		expect(await labelsOf(s.only)).toEqual(["Target"]);
		expect(await danglingLinks()).toBe(0);
	});

	it('labels: "" on update_issue is a validation error and keeps the labels', async () => {
		const issue = (await createIssue(ctx, { projectId, title: "keep", labels: ["a"] })) as {
			id: string;
		};
		for (const labels of ["", "   "]) {
			await expect(updateIssue(ctx, issue.id, { labels })).rejects.toBeInstanceOf(ValidationError);
		}
		expect(await labelsOf(issue.id)).toEqual(["a"]);
		await updateIssue(ctx, issue.id, { labels: [] });
		expect(await labelsOf(issue.id)).toEqual([]);
	});

	it("the activity diff and the realtime event carry the resolved tag names", async () => {
		const issue = (await createIssue(ctx, { projectId, title: "resolve", labels: ["Bug"] })) as {
			id: string;
		};
		events = [];
		await updateIssue(ctx, issue.id, { labels: ["new", "BUG", "bug"] });

		const row = await env.DB.prepare(
			`SELECT diff FROM activity WHERE entity_id = ? AND action = 'updated'
			 ORDER BY created_at DESC, rowid DESC LIMIT 1`
		)
			.bind(issue.id)
			.first<{ diff: string }>();
		expect(JSON.parse(row?.diff ?? "{}").labels).toEqual(["Bug", "new"]);
		const updated = events.find((e) => e.type === "issue.updated");
		expect(updated?.data.updates?.labels).toEqual(["Bug", "new"]);
	});

	it("filters and search trim a label the same way as writes do", async () => {
		const nbsp = (await createIssue(ctx, {
			projectId,
			title: "first",
			labels: ["\u00a0nb"],
		})) as { id: string };
		const plain = (await createIssue(ctx, { projectId, title: "second", labels: ["nb"] })) as {
			id: string;
		};
		const ids = (r: unknown) => (r as { items?: Array<{ id: string }> }).items?.map((i) => i.id);
		const hits = (r: unknown) => (r as Array<{ id: string }>).map((i) => i.id);

		for (const labels of [["\u00a0nb"], "\u00a0nb", ["\u00a0nb\t"], " \u00a0nb ,"]) {
			expect(ids(await listIssues(ctx, { projectId, labels }))).toEqual([nbsp.id]);
		}
		expect(ids(await listIssues(ctx, { projectId, labels: "nb" }))).toEqual([plain.id]);
		expect(hits(await searchIssues(ctx, { query: " \u00a0nb\n", projectId }))).toEqual([nbsp.id]);
		expect(hits(await searchIssues(ctx, { query: "nb", projectId }))).toEqual([plain.id]);
		expect(
			hits(await searchIssues(ctx, { query: "first", projectId, labels: "\u00a0nb" }))
		).toEqual([nbsp.id]);
	});
});
