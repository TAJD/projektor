import { env } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { describe, expect, it, vi } from "vitest";
import { runIssueLabelsResyncOnce } from "../index";
import {
	createIssue,
	deleteIssue,
	getIssue,
	getIssuesBatch,
	listIssues,
	searchIssues,
	updateIssue,
} from "../services/issues";
import { listProjectTags } from "../services/project-tags";
import { deleteProject } from "../services/projects";
import type { ServiceCtx } from "../services/types";
import { deleteWorkspace } from "../services/workspaces";
import { seedIssue, seedProject, seedProjectFixture } from "./helpers";

async function fixture() {
	const f = await seedProjectFixture({ role: "owner" });
	const ctx = {
		db: env.DB,
		kv: env.KV,
		r2: env.R2,
		workspaceId: f.workspaceId,
		userId: f.userId,
		role: "owner",
	} as ServiceCtx;
	return { ...f, ctx };
}

async function tagged(issueId: string): Promise<string[]> {
	const { results } = await env.DB.prepare(
		`SELECT t.name FROM issue_tags it JOIN project_tags t ON t.id = it.tag_id
		 WHERE it.issue_id = ? ORDER BY t.name_fold`
	)
		.bind(issueId)
		.all<{ name: string }>();
	return results.map((r) => r.name);
}

async function count(table: string, workspaceId: string): Promise<number> {
	const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id = ?`)
		.bind(workspaceId)
		.first<{ n: number }>();
	return row?.n ?? 0;
}

async function plan(sqlText: string, ...params: unknown[]): Promise<string> {
	const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sqlText}`)
		.bind(...params)
		.all<{ detail: string }>();
	return results.map((r) => r.detail).join("\n");
}

describe("PROJ-1163: issue_tags", () => {
	it("follows create, label edits and delete", async () => {
		const { ctx, projectId } = await fixture();
		const issue = (await createIssue(ctx, {
			projectId,
			title: "Wombat",
			labels: ["alpha", "Beta"],
		})) as { id: string };
		expect(await tagged(issue.id)).toEqual(["alpha", "Beta"]);

		await updateIssue(ctx, issue.id, { title: "Wombat renamed" });
		expect(await tagged(issue.id)).toEqual(["alpha", "Beta"]);

		await updateIssue(ctx, issue.id, { labels: ["beta", "gamma"] });
		expect(await tagged(issue.id)).toEqual(["Beta", "gamma"]);
		const byLabel = async (labels: string[]) =>
			(
				(await listIssues(ctx, { projectId, labels })) as unknown as {
					items: Array<{ id: string }>;
				}
			).items.map((i) => i.id);
		expect(await byLabel(["alpha"])).toEqual([]);
		expect(await byLabel(["gamma", "Beta"])).toEqual([issue.id]);
		expect(await byLabel(["BETA"])).toEqual([issue.id]);
		const hits = (await searchIssues(ctx, { query: "BETA", projectId })) as Array<{ id: string }>;
		expect(hits.map((h) => h.id)).toEqual([issue.id]);

		await updateIssue(ctx, issue.id, { labels: [] });
		expect(await tagged(issue.id)).toEqual([]);

		await updateIssue(ctx, issue.id, { labels: ["delta"] });
		await deleteIssue(ctx, issue.id);
		expect(await tagged(issue.id)).toEqual([]);
		const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM issue_tags WHERE issue_id = ?")
			.bind(issue.id)
			.first<{ n: number }>();
		expect(left?.n).toBe(0);
	});

	it("is cleared by project and workspace deletes", async () => {
		const { ctx, workspaceId, slug, projectId } = await fixture();
		const doomed = await seedProject(workspaceId, "DOOM");
		const kept = await seedProject(workspaceId, "KEEP");
		const a = (await createIssue(ctx, { projectId: doomed.id, title: "a", labels: ["x"] })) as {
			id: string;
		};
		const b = (await createIssue(ctx, { projectId: kept.id, title: "b", labels: ["x"] })) as {
			id: string;
		};
		await deleteProject(ctx, doomed.id);
		expect(await tagged(a.id)).toEqual([]);
		expect(await tagged(b.id)).toEqual(["x"]);
		const doomedTags = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM project_tags WHERE project_id = ?"
		)
			.bind(doomed.id)
			.first<{ n: number }>();
		expect(doomedTags?.n).toBe(0);

		await deleteProject(ctx, kept.id);
		await deleteProject(ctx, projectId);
		await env.DB.batch([
			env.DB.prepare(
				"INSERT INTO issue_tags (issue_id, tag_id, workspace_id, project_id) VALUES ('orphan', 'gone', ?, 'gone')"
			).bind(workspaceId),
			env.DB.prepare(
				"INSERT INTO project_tags (id, workspace_id, project_id, name, name_fold, color, created_at, updated_at) VALUES (?, ?, 'gone', 'x', 'x', '#0090ff', 1, 1)"
			).bind(crypto.randomUUID(), workspaceId),
		]);
		await deleteWorkspace(ctx, slug, "some-other-default");
		expect(await count("issue_tags", workspaceId)).toBe(0);
		expect(await count("project_tags", workspaceId)).toBe(0);
	});

	it("filters: all-of, any-of and case-variant labels", async () => {
		const { ctx, projectId } = await fixture();
		const make = async (title: string, labels: string[]) =>
			((await createIssue(ctx, { projectId, title, labels })) as { id: string }).id;
		const both = await make("both", ["bug", "ui"]);
		const bugOnly = await make("bug only", ["bug"]);
		const variants = await make("variants", ["Bug", "bug"]);
		expect(await tagged(variants)).toEqual(["bug"]);
		const ids = async (labels: string[], labelsMode?: "all" | "any") =>
			(
				(await listIssues(ctx, { projectId, labels, labelsMode })) as unknown as {
					items: Array<{ id: string }>;
					total: number;
				}
			).items
				.map((i) => i.id)
				.sort();
		expect(await ids(["bug", "ui"])).toEqual([both]);
		expect(await ids(["bug", "BUG", "ui"])).toEqual([both]);
		expect(await ids(["ui", "nope"], "any")).toEqual([both]);
		expect(await ids(["Bug"])).toEqual([both, bugOnly, variants].sort());
		const hits = (await searchIssues(ctx, { query: "BUG", projectId })) as Array<{ id: string }>;
		expect(hits.map((h) => h.id).sort()).toEqual([both, bugOnly, variants].sort());
	});

	it("filters match a name across projects, each project's own tag", async () => {
		const { ctx, workspaceId, projectId } = await fixture();
		const other = await seedProject(workspaceId, "OTHR");
		const here = (await createIssue(ctx, { projectId, title: "here", labels: ["bug", "ui"] })) as {
			id: string;
		};
		const there = (await createIssue(ctx, {
			projectId: other.id,
			title: "there",
			labels: ["Bug", "UI"],
		})) as { id: string };
		await createIssue(ctx, { projectId: other.id, title: "bug only", labels: ["bug"] });
		const { items } = (await listIssues(ctx, { labels: ["bug", "ui"] })) as unknown as {
			items: Array<{ id: string }>;
		};
		expect(items.map((i) => i.id).sort()).toEqual([here.id, there.id].sort());
	});

	it("20 labels with 50 statusIds stay within D1's 100 bound parameters", async () => {
		const { ctx, projectId } = await fixture();
		let maxBound = 0;
		const originalPrepare = env.DB.prepare.bind(env.DB);
		const spy = vi.spyOn(env.DB, "prepare").mockImplementation((q: string) => {
			const stmt = originalPrepare(q);
			const bind = stmt.bind.bind(stmt);
			stmt.bind = (...args: unknown[]) => {
				maxBound = Math.max(maxBound, args.length);
				return bind(...args);
			};
			return stmt;
		});
		try {
			for (const labelsMode of ["all", "any"] as const) {
				await listIssues(ctx, {
					projectId,
					labels: Array.from({ length: 20 }, (_, n) => `l${n}`),
					labelsMode,
					statusIds: Array.from({ length: 50 }, () => crypto.randomUUID()).join(","),
				});
			}
		} finally {
			spy.mockRestore();
		}
		expect(maxBound).toBeGreaterThan(70);
		expect(maxBound).toBeLessThanOrEqual(100);
	});

	async function capturePrepared(run: () => Promise<unknown>) {
		const prepared: Array<{ sql: string; params: unknown[] }> = [];
		const originalPrepare = env.DB.prepare.bind(env.DB);
		const spy = vi.spyOn(env.DB, "prepare").mockImplementation((q: string) => {
			const stmt = originalPrepare(q);
			const bind = stmt.bind.bind(stmt);
			stmt.bind = (...args: unknown[]) => {
				prepared.push({ sql: q, params: args });
				return bind(...args);
			};
			return stmt;
		});
		try {
			await run();
		} finally {
			spy.mockRestore();
		}
		return prepared;
	}

	it("per-issue and per-project tag queries never walk the whole workspace", async () => {
		const { ctx, projectId } = await fixture();
		const ids: string[] = [];
		for (let n = 0; n < 5; n++) {
			ids.push(
				(
					(await createIssue(ctx, { projectId, title: `t${n}`, labels: ["bug", `o${n}`] })) as {
						id: string;
					}
				).id
			);
		}
		const prepared = await capturePrepared(async () => {
			await getIssue(ctx, { id: ids[0] });
			await getIssuesBatch(ctx, { ids });
			await listIssues(ctx, { projectId });
			await listProjectTags(ctx, { projectId });
			await updateIssue(ctx, ids[1], { labels: ["bug", "brand-new"] });
			await deleteIssue(ctx, ids[2]);
		});
		const tagQueries = prepared.filter((p) => /\b(issue_tags|project_tags)\b/.test(p.sql));
		expect(tagQueries.length).toBeGreaterThanOrEqual(7);
		for (const q of tagQueries) {
			const detail = await plan(q.sql, ...q.params);
			expect(detail, q.sql).not.toMatch(/INDEX \w+ \(workspace_id=\?\)/);
			expect(detail, q.sql).not.toMatch(/SCAN (it|t|e|issue_tags|project_tags)\b/);
		}
	});

	it("label search and label filters are served by the tag indexes", async () => {
		const { ctx, projectId } = await fixture();
		for (let n = 0; n < 5; n++) {
			await createIssue(ctx, { projectId, title: `t${n}`, labels: ["bug", `other${n}`] });
		}
		const prepared = await capturePrepared(async () => {
			await searchIssues(ctx, { query: "bug", projectId });
			await listIssues(ctx, { projectId, labels: ["bug", "ui"] });
		});
		const tagQueries = prepared.filter((p) => p.sql.includes("FROM project_tags t"));
		expect(tagQueries.length).toBeGreaterThanOrEqual(2);
		for (const q of tagQueries) {
			const detail = await plan(q.sql, ...q.params);
			expect(detail).toMatch(/project_tags_ws_fold_idx \(workspace_id=\? AND name_fold=\?\)/);
			expect(detail).toMatch(/issue_tags_ws_tag_idx \(workspace_id=\? AND tag_id=\?\)/);
			expect(detail).not.toMatch(/SCAN (i|it|issues)\b/);
		}
	});

	it("the one-off resync rebuilds the old index from issues.labels, once", async () => {
		await env.KV.delete("maint:issue-labels-resync-0079");
		const { workspaceId, projectId, userId } = await fixture();
		const stale = await seedIssue(workspaceId, projectId, userId, { title: "old worker" });
		await env.DB.prepare("UPDATE issues SET labels = ? WHERE id = ?")
			.bind(JSON.stringify(["fresh", 7]), stale.id)
			.run();
		await env.DB.prepare(
			"INSERT INTO issue_labels (issue_id, workspace_id, label) VALUES (?, ?, 'gone')"
		)
			.bind(stale.id, workspaceId)
			.run();

		let rebuilds = 0;
		const originalPrepare = env.DB.prepare.bind(env.DB);
		const spyEnv = {
			...env,
			DB: new Proxy(env.DB, {
				get(target, prop, receiver) {
					if (prop === "prepare") {
						return (q: string) => {
							if (q === "DELETE FROM issue_labels") rebuilds++;
							return originalPrepare(q);
						};
					}
					return Reflect.get(target, prop, receiver);
				},
			}),
		} as unknown as Env;
		await runIssueLabelsResyncOnce(spyEnv);
		await runIssueLabelsResyncOnce(spyEnv);

		expect(rebuilds).toBe(1);
		const { results } = await env.DB.prepare("SELECT label FROM issue_labels WHERE issue_id = ?")
			.bind(stale.id)
			.all<{ label: string }>();
		expect(results.map((r) => r.label)).toEqual(["fresh"]);
	});
});
