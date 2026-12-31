import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import m0086 from "../../../../packages/db/migrations/0086_wiki_project_required.sql?raw";
import { seedMember, seedProject, seedUser, seedWorkspace } from "./helpers";

function splitStatements(sql: string): string[] {
	return sql
		.replace(/--[^\n]*/g, "")
		.split(";")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
}

async function runMigration0086() {
	for (const stmt of splitStatements(m0086)) {
		await env.DB.prepare(stmt).run();
	}
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("0086 wiki pages require a project", () => {
	let userId: string;

	beforeEach(async () => {
		userId = (await seedUser(`u-${crypto.randomUUID().slice(0, 8)}@example.com`)).id;
	});

	async function workspace() {
		const ws = await seedWorkspace();
		await seedMember(ws.id, userId, "owner");
		return ws.id;
	}

	async function project(workspaceId: string, key: string, createdAt: number, archived = false) {
		const p = await seedProject(workspaceId, key);
		await env.DB.prepare("UPDATE projects SET created_at = ?, archived_at = ? WHERE id = ?")
			.bind(createdAt, archived ? createdAt : null, p.id)
			.run();
		return p.id;
	}

	async function page(
		workspaceId: string,
		projectId: string | null,
		deletedAt: number | null = null
	) {
		const id = crypto.randomUUID();
		await env.DB.prepare(
			"INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content, created_by_id, updated_by_id, created_at, updated_at, tags, owners, is_template, deleted_at) VALUES (?, ?, ?, ?, ?, '', ?, ?, 1000, 1000, '[]', '[]', 0, ?)"
		)
			.bind(id, workspaceId, projectId, `p-${id.slice(0, 8)}`, "Page", userId, userId, deletedAt)
			.run();
		return id;
	}

	async function projectOf(pageId: string) {
		const row = await env.DB.prepare("SELECT project_id FROM wiki_pages WHERE id = ?")
			.bind(pageId)
			.first<{ project_id: string | null }>();
		return row?.project_id ?? null;
	}

	async function projectsIn(workspaceId: string) {
		const { results } = await env.DB.prepare(
			"SELECT id, name, key, slug FROM projects WHERE workspace_id = ? ORDER BY created_at, id"
		)
			.bind(workspaceId)
			.all<{ id: string; name: string; key: string; slug: string | null }>();
		return results;
	}

	it("moves live and trashed workspace-level pages into the oldest project", async () => {
		const ws = await workspace();
		const newer = await project(ws, "NEW", 2000);
		const oldest = await project(ws, "OLD", 1000);
		const live = await page(ws, null);
		const trashed = await page(ws, null, 1500);
		const scoped = await page(ws, newer);

		await runMigration0086();

		expect(await projectOf(live)).toBe(oldest);
		expect(await projectOf(trashed)).toBe(oldest);
		expect(await projectOf(scoped)).toBe(newer);
	});

	it("prefers the oldest live project over an older archived one", async () => {
		const ws = await workspace();
		await project(ws, "ARCH", 500, true);
		const live = await project(ws, "LIVE", 1000);
		const pageId = await page(ws, null);

		await runMigration0086();

		expect(await projectOf(pageId)).toBe(live);
	});

	it("creates a live Wiki project when every project in the workspace is archived", async () => {
		const ws = await workspace();
		const archived = await project(ws, "ARCH", 500, true);
		const pageId = await page(ws, null);

		await runMigration0086();

		const wiki = (await projectsIn(ws)).find((p) => p.id !== archived);
		expect(wiki).toMatchObject({ name: "Wiki", key: "WIKI", slug: "wiki" });
		expect(await projectOf(pageId)).toBe(wiki?.id);
		const row = await env.DB.prepare("SELECT archived_at FROM projects WHERE id = ?")
			.bind(wiki?.id)
			.first<{ archived_at: number | null }>();
		expect(row?.archived_at).toBeNull();
	});

	it("gives the Wiki project a fresh key and slug when an archived project holds WIKI/wiki", async () => {
		const ws = await workspace();
		const archived = await project(ws, "WIKI", 500, true);
		await env.DB.prepare("UPDATE projects SET slug = 'wiki' WHERE id = ?").bind(archived).run();
		await page(ws, null);

		await runMigration0086();

		const wiki = (await projectsIn(ws)).find((p) => p.id !== archived);
		expect(wiki?.name).toBe("Wiki");
		expect(wiki?.key).toMatch(/^WIKI[0-9A-F]{4}$/);
		expect(wiki?.slug).toMatch(/^wiki-[0-9a-f]{6}$/);
	});

	it("creates a Wiki project for a workspace with workspace-level pages and no projects", async () => {
		const ws = await workspace();
		const pageId = await page(ws, null);

		await runMigration0086();

		const created = await projectsIn(ws);
		expect(created).toHaveLength(1);
		expect(created[0]).toMatchObject({ name: "Wiki", key: "WIKI", slug: "wiki" });
		expect(created[0].id).toMatch(UUID_RE);
		expect(await projectOf(pageId)).toBe(created[0].id);
	});

	it("creates no project for a workspace without workspace-level pages", async () => {
		const ws = await workspace();

		await runMigration0086();

		expect(await projectsIn(ws)).toHaveLength(0);
	});

	it("keeps each workspace's pages in that workspace's own project", async () => {
		const a = await workspace();
		const b = await workspace();
		const projectA = await project(a, "AAA", 1000);
		const pageA = await page(a, null);
		const pageB = await page(b, null);

		await runMigration0086();

		expect(await projectOf(pageA)).toBe(projectA);
		const [projectB] = await projectsIn(b);
		expect(await projectOf(pageB)).toBe(projectB.id);
		const orphans = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM wiki_pages WHERE project_id IS NULL AND workspace_id IN (?, ?)"
		)
			.bind(a, b)
			.first<{ n: number }>();
		expect(orphans?.n).toBe(0);
	});

	it("the orphan check rejects a page that is still without a project", async () => {
		const ws = await workspace();
		const orphan = await page(ws, null);
		const check = splitStatements(m0086).filter((s) => s.includes("_proj309_orphan_check"));
		expect(check).toHaveLength(3);

		await env.DB.prepare(check[0]).run();
		await expect(env.DB.prepare(check[1]).run()).rejects.toThrow(/CHECK constraint failed/);
		await env.DB.prepare(check[2]).run();
		await env.DB.prepare("DELETE FROM wiki_pages WHERE id = ?").bind(orphan).run();
	});
});
