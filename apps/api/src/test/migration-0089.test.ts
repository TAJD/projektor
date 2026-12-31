import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import m0089 from "../../../../packages/db/migrations/0089_wiki_project_sweep.sql?raw";
import { seedMember, seedProject, seedUser, seedWorkspace } from "./helpers";

function splitStatements(sql: string): string[] {
	return sql
		.replace(/--[^\n]*/g, "")
		.split(";")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
}

async function runMigration0089() {
	for (const stmt of splitStatements(m0089)) {
		await env.DB.prepare(stmt).run();
	}
}

interface Row {
	slug: string;
	project_id: string | null;
	is_template: number;
}

describe("0089 sweeps wiki pages and projects the old Worker wrote during the PROJ-309 deploy", () => {
	let userId: string;

	beforeEach(async () => {
		userId = (await seedUser(`u-${crypto.randomUUID().slice(0, 8)}@example.com`)).id;
	});

	afterEach(async () => {
		await env.DB.prepare("DROP TABLE IF EXISTS _proj1159_template_backfill").run();
		await env.DB.prepare("DROP TABLE IF EXISTS _proj1159_orphan_check").run();
	});

	async function workspace() {
		const ws = await seedWorkspace();
		await seedMember(ws.id, userId, "owner");
		return ws.id;
	}

	async function page(
		workspaceId: string,
		projectId: string | null,
		slug: string,
		isTemplate = false
	) {
		await env.DB.prepare(
			"INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content, created_by_id, updated_by_id, created_at, updated_at, tags, owners, is_template) VALUES (?, ?, ?, ?, ?, '', ?, ?, 1000, 1000, '[]', '[]', ?)"
		)
			.bind(
				crypto.randomUUID(),
				workspaceId,
				projectId,
				slug,
				slug,
				userId,
				userId,
				isTemplate ? 1 : 0
			)
			.run();
	}

	async function pagesOf(workspaceId: string) {
		const { results } = await env.DB.prepare(
			"SELECT slug, project_id, is_template FROM wiki_pages WHERE workspace_id = ? ORDER BY slug"
		)
			.bind(workspaceId)
			.all<Row>();
		return results;
	}

	async function projectsOf(workspaceId: string) {
		const { results } = await env.DB.prepare(
			"SELECT id, key FROM projects WHERE workspace_id = ? ORDER BY created_at, id"
		)
			.bind(workspaceId)
			.all<{ id: string; key: string }>();
		return results;
	}

	it("moves a workspace-level page into the oldest live project without reseeding its templates", async () => {
		const ws = await workspace();
		const main = (await seedProject(ws, "MAIN")).id;
		await page(ws, main, "templates-adr-main", true);
		await page(ws, null, "written-in-the-window");

		await runMigration0089();

		expect(await pagesOf(ws)).toEqual([
			{ slug: "templates-adr-main", project_id: main, is_template: 1 },
			{ slug: "written-in-the-window", project_id: main, is_template: 0 },
		]);
	});

	it("gives a workspace the old Worker created a Wiki project holding its seeded templates", async () => {
		const ws = await workspace();
		await page(ws, null, "page-templates");
		await page(ws, null, "templates-adr", true);

		await runMigration0089();

		const projects = await projectsOf(ws);
		expect(projects.map((p) => p.key)).toEqual(["WIKI"]);
		expect(await pagesOf(ws)).toEqual([
			{ slug: "page-templates", project_id: projects[0].id, is_template: 0 },
			{ slug: "templates-adr", project_id: projects[0].id, is_template: 1 },
		]);
	});

	it("seeds templates for a project the old Worker created without any", async () => {
		const ws = await workspace();
		const old = (await seedProject(ws, "OLD")).id;
		await page(ws, old, "templates-adr", true);
		const late = (await seedProject(ws, "LATE")).id;

		await runMigration0089();

		expect((await pagesOf(ws)).filter((p) => p.project_id === late).map((p) => p.slug)).toEqual([
			"page-templates-late",
			"templates-adr-late",
			"templates-runbook-late",
			"templates-spec-late",
		]);
	});

	it("leaves a project alone whose templates were trashed or moved out", async () => {
		const ws = await workspace();
		const trashed = (await seedProject(ws, "TRASH")).id;
		await page(ws, trashed, "templates-adr-trash", true);
		await env.DB.prepare("UPDATE wiki_pages SET deleted_at = 2000 WHERE project_id = ?")
			.bind(trashed)
			.run();
		const emptied = (await seedProject(ws, "EMPTY")).id;
		await page(ws, emptied, "page-templates-empty");

		await runMigration0089();

		expect(await pagesOf(ws)).toEqual([
			{ slug: "page-templates-empty", project_id: emptied, is_template: 0 },
			{ slug: "templates-adr-trash", project_id: trashed, is_template: 1 },
		]);
	});

	it("changes nothing when run again", async () => {
		const ws = await workspace();
		await seedProject(ws, "ONE");
		await page(ws, null, "stray");

		await runMigration0089();
		const pages = await pagesOf(ws);
		const projects = await projectsOf(ws);
		await runMigration0089();

		expect(await pagesOf(ws)).toEqual(pages);
		expect(await projectsOf(ws)).toEqual(projects);
		expect(pages.every((p) => p.project_id !== null)).toBe(true);
	});
});
