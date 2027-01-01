import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import m0107 from "../../../../packages/db/migrations/0107_wiki_title_aliases.sql?raw";
import { seedProjectFixture } from "./helpers";

it("0107 takes earlier titles from page history and reconnects the links to them", async () => {
	const f = await seedProjectFixture({ role: "owner" });
	const page = async (title: string, deletedAt: number | null = null) => {
		const id = crypto.randomUUID();
		await env.DB.prepare(
			`INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, title_fold, content, created_by_id, updated_by_id, created_at, updated_at, deleted_at)
			 VALUES (?1, ?2, ?3, ?1, ?4, lower(?4), '', ?5, ?5, 1, 1, ?6)`
		)
			.bind(id, f.workspaceId, f.projectId, title, f.userId, deletedAt)
			.run();
		return id;
	};
	const revision = (pageId: string, title: string, at: number) =>
		env.DB.prepare(
			"INSERT INTO wiki_revisions (id, page_id, content, title, author_id, created_at) VALUES (?, ?, '', ?, ?, ?)"
		)
			.bind(crypto.randomUUID(), pageId, title, f.userId, at)
			.run();
	const first = await page("First now");
	const second = await page("Second now");
	const trashed = await page("Trashed now", 5);
	await revision(first, "Shared", 10);
	await revision(second, "Shared", 20);
	await revision(first, "First now", 30);
	await revision(first, "Çay", 30);
	await revision(trashed, "Gone", 10);
	const link = (text: string) =>
		env.DB.prepare(
			`INSERT INTO wiki_links (id, workspace_id, source_page_id, target_title, target_fold, target_text, target_kind, created_at)
			 VALUES (?1, ?2, ?3, ?4, lower(?4), ?4, 'title', 1)`
		)
			.bind(crypto.randomUUID(), f.workspaceId, first, text)
			.run();
	await link("Shared");
	await link("Gone");
	await link("Never");

	await env.DB.prepare("DROP TABLE wiki_title_aliases").run();
	for (const stmt of m0107.replace(/--[^\n]*/g, "").split(";")) {
		if (stmt.trim()) await env.DB.prepare(stmt).run();
	}

	const aliases = await env.DB.prepare(
		"SELECT title_fold AS t, page_id AS id FROM wiki_title_aliases WHERE workspace_id = ? ORDER BY t"
	)
		.bind(f.workspaceId)
		.all();
	expect(aliases.results).toEqual([
		{ t: "gone", id: trashed },
		{ t: "shared", id: second },
	]);
	const links = await env.DB.prepare(
		"SELECT target_text AS t, target_page_id AS id FROM wiki_links WHERE workspace_id = ? ORDER BY t"
	)
		.bind(f.workspaceId)
		.all();
	expect(links.results).toEqual([
		{ t: "Gone", id: null },
		{ t: "Never", id: null },
		{ t: "Shared", id: second },
	]);
});
