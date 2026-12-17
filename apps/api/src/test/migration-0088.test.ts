import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import m0088 from "../../../../packages/db/migrations/0088_project_tags.sql?raw";
import { backfillProjectTagsFromLegacyLabels } from "../lib/project-tags-backfill";
import { createIssue, updateIssue } from "../services/issues";
import type { ServiceCtx } from "../services/types";
import { seedIssue, seedMember, seedProject, seedUser, seedWorkspace } from "./helpers";

function splitStatements(sql: string): string[] {
	return sql
		.replace(/--[^\n]*/g, "")
		.split(";")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
}

async function runMigration() {
	for (const stmt of splitStatements(m0088)) {
		await env.DB.prepare(stmt).run();
	}
}

type Tag = { id: string; name: string; name_fold: string; color: string; workspace_id: string };

async function tagsOf(projectId: string): Promise<Tag[]> {
	const { results } = await env.DB.prepare(
		"SELECT id, name, name_fold, color, workspace_id FROM project_tags WHERE project_id = ? ORDER BY name_fold"
	)
		.bind(projectId)
		.all<Tag>();
	return results;
}

async function tagNamesOf(issueId: string): Promise<string[]> {
	const { results } = await env.DB.prepare(
		`SELECT t.name FROM issue_tags it JOIN project_tags t ON t.id = it.tag_id
		 WHERE it.issue_id = ? ORDER BY t.name_fold`
	)
		.bind(issueId)
		.all<{ name: string }>();
	return results.map((r) => r.name);
}

describe("0088 project tags backfill", () => {
	let workspaceId: string;
	let otherWorkspaceId: string;
	let userId: string;

	beforeEach(async () => {
		await env.DB.prepare("DROP TABLE IF EXISTS issue_tags").run();
		await env.DB.prepare("DROP TABLE IF EXISTS project_tags").run();
		userId = (await seedUser(`u-${crypto.randomUUID().slice(0, 8)}@example.com`)).id;
		workspaceId = (await seedWorkspace()).id;
		otherWorkspaceId = (await seedWorkspace()).id;
		await seedMember(workspaceId, userId, "owner");
		await seedMember(otherWorkspaceId, userId, "owner");
	});

	async function issueWithLabels(
		projectId: string,
		wsId: string,
		createdAt: number,
		labels: string
	) {
		const issue = await seedIssue(wsId, projectId, userId, { createdAt });
		await env.DB.prepare("UPDATE issues SET labels = ? WHERE id = ?").bind(labels, issue.id).run();
		return issue.id;
	}

	it("builds one tag per project and folded name, links issues, and skips junk", async () => {
		const p1 = (await seedProject(workspaceId, "ONE")).id;
		const p2 = (await seedProject(workspaceId, "TWO")).id;
		const p3 = (await seedProject(otherWorkspaceId, "ONE")).id;

		const first = await issueWithLabels(
			p1,
			workspaceId,
			100,
			JSON.stringify(["Bug", "  ui  ", ""])
		);
		const second = await issueWithLabels(
			p1,
			workspaceId,
			200,
			JSON.stringify(["bug", "UI", "   "])
		);
		const stringified = await issueWithLabels(
			p1,
			workspaceId,
			300,
			JSON.stringify(['["import","found-by-agent"]', "Import"])
		);
		const malformed = await issueWithLabels(p1, workspaceId, 400, "not json");
		const notArray = await issueWithLabels(p1, workspaceId, 410, '{"a":1}');
		const mixed = await issueWithLabels(p1, workspaceId, 500, '[1, null, "ok", ["nested"]]');
		const flaky = await issueWithLabels(p1, workspaceId, 600, JSON.stringify(['["flaky-test"]']));
		const otherProject = await issueWithLabels(p2, workspaceId, 50, JSON.stringify(["bug"]));
		const otherWorkspace = await issueWithLabels(p3, otherWorkspaceId, 10, JSON.stringify(["Bug"]));

		await runMigration();

		const p1Tags = await tagsOf(p1);
		expect(p1Tags.map((t) => [t.name, t.color])).toEqual([
			["Bug", "#e5484d"],
			["flaky-test", "#0090ff"],
			["found-by-agent", "#46a758"],
			["import", "#ffb224"],
			["ok", "#12a594"],
			["ui", "#f76b15"],
		]);
		for (const tag of p1Tags) {
			expect(tag.workspace_id).toBe(workspaceId);
			expect(tag.name_fold).toBe(tag.name.toLowerCase());
			expect(tag.id).toMatch(
				/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
			);
		}

		expect(await tagNamesOf(first)).toEqual(["Bug", "ui"]);
		expect(await tagNamesOf(second)).toEqual(["Bug", "ui"]);
		expect(await tagNamesOf(stringified)).toEqual(["found-by-agent", "import"]);
		expect(await tagNamesOf(malformed)).toEqual([]);
		expect(await tagNamesOf(notArray)).toEqual([]);
		expect(await tagNamesOf(mixed)).toEqual(["ok"]);
		expect(await tagNamesOf(flaky)).toEqual(["flaky-test"]);

		expect((await tagsOf(p2)).map((t) => t.name)).toEqual(["bug"]);
		expect(await tagNamesOf(otherProject)).toEqual(["bug"]);
		const p3Tags = await tagsOf(p3);
		expect(p3Tags.map((t) => [t.name, t.workspace_id])).toEqual([["Bug", otherWorkspaceId]]);
		expect(await tagNamesOf(otherWorkspace)).toEqual(["Bug"]);

		const crossLinks = await env.DB.prepare(
			`SELECT COUNT(*) AS n FROM issue_tags it JOIN project_tags t ON t.id = it.tag_id
			 WHERE it.project_id <> t.project_id OR it.workspace_id <> t.workspace_id`
		).first<{ n: number }>();
		expect(crossLinks?.n).toBe(0);
	});

	it("is idempotent: a second run changes nothing", async () => {
		const p1 = (await seedProject(workspaceId, "ONE")).id;
		const a = await issueWithLabels(p1, workspaceId, 100, JSON.stringify(["Bug", "ui"]));
		await issueWithLabels(p1, workspaceId, 200, JSON.stringify(["BUG"]));

		await runMigration();
		const before = await tagsOf(p1);
		const linksBefore = await env.DB.prepare("SELECT COUNT(*) AS n FROM issue_tags").first<{
			n: number;
		}>();

		await runMigration();
		expect(await tagsOf(p1)).toEqual(before);
		const linksAfter = await env.DB.prepare("SELECT COUNT(*) AS n FROM issue_tags").first<{
			n: number;
		}>();
		expect(linksAfter?.n).toBe(linksBefore?.n);
		expect(await tagNamesOf(a)).toEqual(["Bug", "ui"]);
		const leftover = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM sqlite_master WHERE name = '_proj1163_labels'"
		).first<{ n: number }>();
		expect(leftover?.n).toBe(0);
	});

	it("cuts labels over 50 characters to 50, then folds and dedupes, so they can be sent back", async () => {
		const p1 = (await seedProject(workspaceId, "ONE")).id;
		const stem = "x".repeat(48);
		const a = await issueWithLabels(p1, workspaceId, 100, JSON.stringify([`${stem}AB tail one`]));
		const b = await issueWithLabels(p1, workspaceId, 200, JSON.stringify([`${stem}ab tail two`]));
		const spaced = await issueWithLabels(
			p1,
			workspaceId,
			300,
			JSON.stringify([`${"y".repeat(49)} z`])
		);

		await runMigration();

		expect((await tagsOf(p1)).map((t) => t.name)).toEqual([`${stem}AB`, "y".repeat(49)]);
		expect(await tagNamesOf(a)).toEqual([`${stem}AB`]);
		expect(await tagNamesOf(b)).toEqual([`${stem}AB`]);
		expect(await tagNamesOf(spaced)).toEqual(["y".repeat(49)]);

		const ctx = {
			db: env.DB,
			kv: env.KV,
			r2: env.R2,
			workspaceId,
			userId,
			role: "owner",
		} as ServiceCtx;
		await updateIssue(ctx, a, { labels: [`${stem}ab`] });
		expect(await tagNamesOf(a)).toEqual([`${stem}AB`]);
		expect(await tagsOf(p1)).toHaveLength(2);
	});

	it("trims the same characters as the runtime, so a legacy label and a new one share a tag", async () => {
		const p1 = (await seedProject(workspaceId, "ONE")).id;
		await issueWithLabels(p1, workspaceId, 100, JSON.stringify(["\u00a0nb\t"]));
		await runMigration();
		expect((await tagsOf(p1)).map((t) => t.name)).toEqual(["\u00a0nb"]);

		const ctx = {
			db: env.DB,
			kv: env.KV,
			r2: env.R2,
			workspaceId,
			userId,
			role: "owner",
		} as ServiceCtx;
		const created = (await createIssue(ctx, {
			projectId: p1,
			title: "new worker",
			labels: [" \u00a0nb "],
		})) as { id: string };
		expect(await tagNamesOf(created.id)).toEqual(["\u00a0nb"]);
		expect(await tagsOf(p1)).toHaveLength(1);
	});

	it("the post-deploy job builds the same tags and links as the migration", async () => {
		const p1 = (await seedProject(workspaceId, "ONE")).id;
		const p2 = (await seedProject(otherWorkspaceId, "TWO")).id;
		const issues = [
			await issueWithLabels(p1, workspaceId, 100, JSON.stringify(["Bug", "  ui  ", ""])),
			await issueWithLabels(p1, workspaceId, 200, JSON.stringify(["bug", "UI", "z".repeat(70)])),
			await issueWithLabels(p1, workspaceId, 300, JSON.stringify(['["import","x"]', "\u00a0nb"])),
			await issueWithLabels(p1, workspaceId, 400, '[1, null, "ok", ["nested"]]'),
			await issueWithLabels(p1, workspaceId, 500, "not json"),
			...(await Promise.all(
				Array.from({ length: 10 }, (_, i) =>
					issueWithLabels(p1, workspaceId, 600 + i, JSON.stringify([`p${i}`]))
				)
			)),
			await issueWithLabels(p2, otherWorkspaceId, 50, JSON.stringify(["Bug"])),
		];
		const snapshot = async () => ({
			tags: [
				...(await tagsOf(p1)).map((t) => [t.name, t.name_fold, t.color]),
				...(await tagsOf(p2)).map((t) => [t.name, t.name_fold, t.color, t.workspace_id]),
			],
			links: await Promise.all(issues.map(tagNamesOf)),
		});

		await runMigration();
		const fromMigration = await snapshot();
		await env.DB.prepare("DELETE FROM issue_tags").run();
		await env.DB.prepare("DELETE FROM project_tags").run();
		await backfillProjectTagsFromLegacyLabels(env.DB);

		expect(await snapshot()).toEqual(fromMigration);
		expect(fromMigration.tags.length).toBeGreaterThan(8);
	});
});
