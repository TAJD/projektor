import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import m0087 from "../../../../packages/db/migrations/0087_wiki_templates_per_project.sql?raw";
import { createProject } from "../services/projects";
import {
	authHeaders,
	seedMember,
	seedProject,
	seedToken,
	seedUser,
	seedWorkspace,
} from "./helpers";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function splitStatements(sql: string): string[] {
	return sql
		.replace(/--[^\n]*/g, "")
		.split(";")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
}

async function runMigration0087() {
	for (const stmt of splitStatements(m0087)) {
		await env.DB.prepare(stmt).run();
	}
}

interface Row {
	slug: string;
	project_id: string;
	parent_id: string | null;
	is_template: number;
	type: string | null;
	content: string;
}

describe("0087 every project gets its own wiki templates", () => {
	let userId: string;

	beforeEach(async () => {
		userId = (await seedUser(`u-${crypto.randomUUID().slice(0, 8)}@example.com`)).id;
	});

	afterEach(async () => {
		await env.DB.prepare("DROP TABLE IF EXISTS _proj309_template_backfill").run();
	});

	async function workspace() {
		const ws = await seedWorkspace();
		await seedMember(ws.id, userId, "owner");
		return ws.id;
	}

	async function project(workspaceId: string, key: string, archived = false) {
		const p = await seedProject(workspaceId, key);
		if (archived) {
			await env.DB.prepare("UPDATE projects SET archived_at = 1000 WHERE id = ?").bind(p.id).run();
		}
		return p.id;
	}

	async function page(
		workspaceId: string,
		projectId: string,
		slug: string,
		content: string,
		isTemplate: boolean
	) {
		await env.DB.prepare(
			"INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content, created_by_id, updated_by_id, created_at, updated_at, tags, owners, is_template) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1000, 1000, '[]', '[]', ?)"
		)
			.bind(
				crypto.randomUUID(),
				workspaceId,
				projectId,
				slug,
				slug,
				content,
				userId,
				userId,
				isTemplate ? 1 : 0
			)
			.run();
	}

	async function pagesOf(workspaceId: string) {
		const { results } = await env.DB.prepare(
			"SELECT slug, project_id, parent_id, is_template, type, content FROM wiki_pages WHERE workspace_id = ? ORDER BY slug"
		)
			.bind(workspaceId)
			.all<Row>();
		return results;
	}

	it("seeds an existing second project and leaves the oldest project's edited templates as they are", async () => {
		const ws = await workspace();
		const old = await project(ws, "OLD");
		const shop = await project(ws, "SHOP");
		await page(ws, old, "page-templates", "", false);
		await page(ws, old, "templates-adr", "---\ntemplate: true\n---\n# Our own ADR", true);

		await runMigration0087();

		const pages = await pagesOf(ws);
		expect(pages.filter((p) => p.project_id === old).map((p) => [p.slug, p.content])).toEqual([
			["page-templates", ""],
			["templates-adr", "---\ntemplate: true\n---\n# Our own ADR"],
		]);
		const seeded = pages.filter((p) => p.project_id === shop);
		expect(seeded.map((p) => p.slug)).toEqual([
			"page-templates-shop",
			"templates-adr-shop",
			"templates-runbook-shop",
			"templates-spec-shop",
		]);
		const parent = await env.DB.prepare(
			"SELECT id FROM wiki_pages WHERE slug = 'page-templates-shop' AND workspace_id = ?"
		)
			.bind(ws)
			.first<{ id: string }>();
		expect(seeded.filter((p) => p.is_template === 1).map((p) => p.parent_id)).toEqual([
			parent?.id,
			parent?.id,
			parent?.id,
		]);
		const fts = await env.DB.prepare("SELECT title FROM wiki_fts WHERE page_id = ?")
			.bind(parent?.id)
			.first<{ title: string }>();
		expect(fts?.title).toBe("Templates");
	});

	it("writes the same templates createProject seeds", async () => {
		const ws = await workspace();
		await project(ws, "MIG");
		await runMigration0087();
		await createProject(
			{ db: env.DB, kv: env.KV, r2: env.R2, workspaceId: ws, userId, role: "owner" },
			{ name: "Live", key: "LIVE" }
		);

		const pages = (await pagesOf(ws)).filter((p) => p.is_template === 1);
		const bodies = (sfx: string) =>
			["adr", "runbook", "spec"].map((t) => {
				const row = pages.find((p) => p.slug === `templates-${t}${sfx}`);
				return [row?.type, row?.content];
			});
		expect(bodies("-mig")).toEqual(bodies(""));
		expect(bodies("-mig")[0][1]).toMatch(
			/^---\ntype: adr\nstatus: draft\ntemplate: true\n---\n# ADR/
		);
	});

	it("is idempotent and seeds archived projects too", async () => {
		const ws = await workspace();
		await project(ws, "ONE");
		const archived = await project(ws, "ARC", true);

		await runMigration0087();
		const once = await pagesOf(ws);
		await runMigration0087();

		expect(await pagesOf(ws)).toEqual(once);
		expect(once).toHaveLength(8);
		expect(once.filter((p) => p.project_id === archived).map((p) => p.slug)).toEqual([
			"page-templates-arc",
			"templates-adr-arc",
			"templates-runbook-arc",
			"templates-spec-arc",
		]);
	});

	it("runs again after a partial apply left its helper table behind", async () => {
		const ws = await workspace();
		await project(ws, "RETRY");
		await env.DB.prepare(
			"CREATE TABLE _proj309_template_backfill (project_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, sfx TEXT NOT NULL, parent_id TEXT NOT NULL, author_id TEXT NOT NULL)"
		).run();

		await runMigration0087();

		expect((await pagesOf(ws)).map((p) => p.slug)).toEqual([
			"page-templates-retry",
			"templates-adr-retry",
			"templates-runbook-retry",
			"templates-spec-retry",
		]);
	});

	it("writes UUID page ids, so a page can be created under a backfilled Templates page", async () => {
		const ws = await seedWorkspace();
		await seedMember(ws.id, userId, "owner");
		const shop = await project(ws.id, "SHOP");
		await runMigration0087();

		const { results } = await env.DB.prepare(
			"SELECT id FROM wiki_pages WHERE workspace_id = ? ORDER BY slug"
		)
			.bind(ws.id)
			.all<{ id: string }>();
		expect(results).toHaveLength(4);
		for (const { id } of results) expect(id).toMatch(UUID_RE);

		const parentId = results[0].id;
		const res = await SELF.fetch("http://localhost/api/wiki", {
			method: "POST",
			headers: authHeaders(await seedToken(ws.id, userId), ws.slug),
			body: JSON.stringify({ projectId: shop, title: "Child of Templates", parentId }),
		});
		expect(res.status).toBe(201);
	});

	it("falls back to key and id prefix when the key's slugs are taken", async () => {
		const ws = await workspace();
		const other = await project(ws, "OTHER");
		await page(ws, other, "templates-adr-shop", "", false);
		await page(ws, other, "templates-x", "---\ntemplate: true\n---\n", true);
		const shop = await project(ws, "SHOP");

		await runMigration0087();

		const sfx = `-shop-${shop.slice(0, 8)}`;
		expect((await pagesOf(ws)).filter((p) => p.project_id === shop).map((p) => p.slug)).toEqual([
			`page-templates${sfx}`,
			`templates-adr${sfx}`,
			`templates-runbook${sfx}`,
			`templates-spec${sfx}`,
		]);
	});
});
