// PROJ-1300: wiki pages are also stored as blocks in wiki_blocks. wiki_pages.content stays
// the page; the rows must join to it after every content write.

import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConflictError } from "../services/errors";
import { deleteProject } from "../services/projects";
import type { ServiceCtx } from "../services/types";
import {
	createWikiPage,
	deleteWikiPage,
	getWikiPage,
	getWikiRevision,
	listWikiRevisions,
	patchWikiPage,
	purgeExpiredWikiPages,
	undeleteWikiPage,
	updateWikiPage,
	verifyWikiPage,
} from "../services/wiki";
import { MAX_BLOCKS, matchBlocks, splitBlocks } from "../services/wiki-blocks";
import { deleteWorkspace } from "../services/workspaces";
import { seedFixture, seedProject } from "./helpers";

type Row = {
	id: string;
	ord: string;
	type: string;
	markdown: string;
	gap: string;
	updated_at: number;
};

async function setup() {
	const { workspace, user } = await seedFixture({ role: "owner" });
	const ctx: ServiceCtx = {
		db: env.DB,
		kv: env.KV,
		r2: env.R2,
		workspaceId: workspace.id,
		userId: user.id,
		role: "owner",
	};
	const project = await seedProject(workspace.id);
	return { ctx, workspace, projectId: project.id };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function createPage({ ctx, projectId }: Setup, content: string, title = "Doc") {
	return (await createWikiPage(ctx, { title, content, projectId })) as {
		id: string;
		slug: string;
	};
}

async function rowsOf(pageId: string): Promise<Row[]> {
	const res = await env.DB.prepare(
		"SELECT id, ord, type, markdown, gap, updated_at FROM wiki_blocks WHERE page_id = ? ORDER BY ord"
	)
		.bind(pageId)
		.all<Row>();
	return res.results;
}

const join = (rows: readonly Row[]) => rows.map((r) => r.markdown + r.gap).join("");

async function contentOf(ctx: ServiceCtx, slug: string) {
	return ((await getWikiPage(ctx, slug)) as { content: string }).content;
}

async function expectRowsMatch(ctx: ServiceCtx, page: { id: string; slug: string }) {
	const content = await contentOf(ctx, page.slug);
	expect(join(await rowsOf(page.id))).toBe(content);
	return rowsOf(page.id);
}

/** Saves `content` and returns the rows that save wrote, plus how many it removed. */
async function save(ctx: ServiceCtx, page: { id: string; slug: string }, content: string) {
	await env.DB.prepare("UPDATE wiki_blocks SET updated_at = 0 WHERE page_id = ?")
		.bind(page.id)
		.run();
	const before = await rowsOf(page.id);
	await updateWikiPage(ctx, page.slug, { content });
	const after = await expectRowsMatch(ctx, page);
	const ids = new Set(after.map((r) => r.id));
	return {
		before,
		after,
		written: after.filter((r) => r.updated_at !== 0),
		removed: before.filter((r) => !ids.has(r.id)).length,
	};
}

/** A ctx that records every statement the service prepares and what it binds. */
function recording(ctx: ServiceCtx) {
	const statements: { sql: string; params: unknown[] }[] = [];
	const db = {
		prepare(sql: string) {
			const entry = { sql, params: [] as unknown[] };
			statements.push(entry);
			const statement = env.DB.prepare(sql);
			const bind = statement.bind.bind(statement);
			statement.bind = (...params: unknown[]) => {
				entry.params = params;
				return bind(...params);
			};
			return statement;
		},
		batch: (list: D1PreparedStatement[]) => env.DB.batch(list),
	} as unknown as D1Database;
	return { ctx: { ...ctx, db }, statements };
}

function interleaveBeforeNextBatch(times: number, concurrent: () => Promise<void>) {
	const orig = env.DB.batch.bind(env.DB);
	let remaining = times;
	vi.spyOn(env.DB, "batch").mockImplementation(async (stmts) => {
		if (remaining > 0) {
			remaining--;
			await concurrent();
		}
		return orig(stmts);
	});
}

afterEach(() => vi.restoreAllMocks());

const ALPHA = "The parser reads each block and keeps its exact text for later.";
const BRAVO = "Deploys run from a tagged release through the config repository.";
const CHARLIE = "Agents claim a ticket before they edit any file in the project.";
const THREE = `${ALPHA}\n\n${BRAVO}\n\n${CHARLIE}\n\n`;

const MADE_UP_PAGES: Record<string, string> = {
	frontmatter: "---\ntype: note\ntags: [a, b]\n---\n\n# Title\n\nText.\n",
	"frontmatter only": "---\ntype: note\n---\n",
	"leading blank lines": "\n\n# Title\n\nText.\n",
	"only blank lines": "\n\n\n",
	"no trailing newline": "# Title\n\nText",
	empty: "",
	"every block kind":
		"# H\n\nPara\nsoft wrapped.\n\n- one\n- two\n\n  more of two\n\n1. first\n\n> quote\n> more\n\n```js\nconst a = 1;\n\n\n```\n\n    indented\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n---\n\n<div>\nhtml\n</div>\n\n[ref]: https://example.com\n\nSetext\n======\n",
	"odd spacing": "  \n\t\n# H\n   \nText  \nmore\n\n\n\n-\ttab item\n\n\n",
	"wiki links and emoji": "See [[Other Page|there]] 🎉\n\n## Ünïcode ##\n",
};

describe("PROJ-1300: splitting a page", () => {
	it.each(Object.entries(MADE_UP_PAGES))("%s: the rows join to the page", async (_, content) => {
		const env = await setup();
		const page = await createPage(env, content);
		await expectRowsMatch(env.ctx, page);
		expect(await contentOf(env.ctx, page.slug)).toBe(content);
	});

	it("puts frontmatter and leading blank lines in a first row of their own type", () => {
		expect(splitBlocks("---\na: 1\n---\n\nText\n")).toEqual([
			{ type: "prefix", markdown: "---\na: 1\n---\n", gap: "\n" },
			{ type: "paragraph", markdown: "Text", gap: "\n" },
		]);
		expect(splitBlocks("\n\nText")?.[0]).toEqual({ type: "prefix", markdown: "", gap: "\n\n" });
		expect(splitBlocks("Text")?.[0].type).toBe("paragraph");
	});

	it("keeps the rows of a page at the block limit, frontmatter and blank lines aside", () => {
		expect(MAX_BLOCKS).toBe(10_000);
		const atLimit = "a\n\n".repeat(MAX_BLOCKS);
		expect(splitBlocks(atLimit)).toHaveLength(MAX_BLOCKS);
		expect(splitBlocks(`---\na: 1\n---\n\n${atLimit}`)).toHaveLength(MAX_BLOCKS + 1);
		expect(splitBlocks(`${atLimit}a\n`)).toBeNull();
	});

	it("handles a long run of blank lines inside a block quickly", () => {
		const content = `\`\`\`\n${"\n".repeat(200_000)}end\n\`\`\`\n`;
		expect(splitBlocks(content)).toHaveLength(1);
	});
});

describe("PROJ-1300: matching blocks", () => {
	it("keeps ids when a block moves", () => {
		expect(matchBlocks([ALPHA, BRAVO, CHARLIE], [CHARLIE, ALPHA, BRAVO])).toEqual([2, 0, 1]);
	});

	it("keeps the id of a reworded block, and gives a copy or unrelated text a new one", () => {
		const reworded = BRAVO.replace("tagged", "signed");
		expect(matchBlocks([ALPHA, BRAVO], [ALPHA, reworded, ALPHA])).toEqual([0, 1, null]);
		expect(matchBlocks([ALPHA, BRAVO], [ALPHA, "Nothing here was on the page."])).toEqual([
			0,
			null,
		]);
	});

	it("pairs thousands of identical blocks in order", () => {
		const before = Array<string>(20_000).fill("same");
		const ids = matchBlocks(before, [ALPHA, ...before]);
		expect(ids).toEqual([null, ...before.map((_, i) => i)]);
	});
});

describe("PROJ-1300: rows after every kind of content write", () => {
	it("create, update, each patch op, verify and restore", async () => {
		const s = await setup();
		const { ctx } = s;
		const page = await createPage(s, `# A\n\n${ALPHA}\n\n## B\n\n${BRAVO}\n`);
		const first = await expectRowsMatch(ctx, page);

		await updateWikiPage(ctx, page.slug, { content: `# A\n\n${ALPHA}\n\n## B\n\n${CHARLIE}\n` });
		await expectRowsMatch(ctx, page);

		const revision = async () =>
			((await getWikiPage(ctx, page.slug)) as { revisionId: string }).revisionId;
		for (const patch of [
			{ op: "append_to_page", text: "Appended." },
			{ op: "set_frontmatter", values: { status: "draft" } },
			{ op: "append_to_section", heading: "B", text: "More in B." },
			{ op: "replace_section", heading: "B", text: "Only this." },
			{ op: "insert_after_heading", heading: "B", text: "Inserted." },
		]) {
			await patchWikiPage(ctx, page.slug, { ...patch, baseRevisionId: await revision() });
			await expectRowsMatch(ctx, page);
		}

		await verifyWikiPage(ctx, page.slug);
		await expectRowsMatch(ctx, page);

		const revisions = (await listWikiRevisions(ctx, page.slug)) as Array<{ id: string }>;
		const oldest = (await getWikiRevision(ctx, page.slug, revisions.at(-1)?.id as string)) as {
			content: string;
		};
		await updateWikiPage(ctx, page.slug, { content: oldest.content });
		const restored = await expectRowsMatch(ctx, page);
		// The heading and first paragraph were never touched.
		expect(restored.slice(0, 2).map((r) => r.id)).toEqual(first.slice(0, 2).map((r) => r.id));
	});

	it("a one-block edit writes one row", async () => {
		const s = await setup();
		const page = await createPage(s, THREE);
		const r = await save(s.ctx, page, THREE.replace("tagged", "signed"));
		expect(r.written.map((row) => row.id)).toEqual([r.before[1].id]);
		expect(r.removed).toBe(0);
	});

	it("moving a block writes one row and keeps every id", async () => {
		const s = await setup();
		const page = await createPage(s, `${THREE}End.\n`);
		const r = await save(s.ctx, page, `${CHARLIE}\n\n${ALPHA}\n\n${BRAVO}\n\nEnd.\n`);
		const [a, b, c, end] = r.before.map((row) => row.id);
		expect(r.after.map((row) => row.id)).toEqual([c, a, b, end]);
		expect(r.written.map((row) => row.id)).toEqual([c]);
		expect(r.removed).toBe(0);
	});

	it("inserting and deleting leave the other rows alone", async () => {
		const s = await setup();
		const page = await createPage(s, THREE);
		const inserted = await save(s.ctx, page, THREE.replace(BRAVO, `New one.\n\n${BRAVO}`));
		expect(inserted.written.map((row) => row.markdown)).toEqual(["New one."]);
		const deleted = await save(s.ctx, page, THREE);
		expect(deleted.written).toEqual([]);
		expect(deleted.removed).toBe(1);
	});

	it("keeps the first row's id when the frontmatter is rewritten", async () => {
		const s = await setup();
		const page = await createPage(s, `---\ntype: note\n---\n\n${ALPHA}\n`);
		const r = await save(
			s.ctx,
			page,
			`---\nstatus: draft\nowners: [someone-else]\n---\n\n${ALPHA}\n`
		);
		expect(r.written.map((row) => row.id)).toEqual([r.before[0].id]);
	});

	it("stays in order after many inserts at one spot", async () => {
		const s = await setup();
		const page = await createPage(s, "first\n\nlast\n");
		let middle = "";
		for (let i = 0; i < 60; i++) {
			middle = `item ${i}\n\n${middle}`;
			await updateWikiPage(s.ctx, page.slug, { content: `first\n\n${middle}last\n` });
		}
		const rows = await expectRowsMatch(s.ctx, page);
		expect(rows).toHaveLength(62);
		expect(Math.max(...rows.map((r) => r.ord.length))).toBeLessThanOrEqual(15);
	});

	it("title and slug changes don't touch blocks", async () => {
		const s = await setup();
		const page = await createPage(s, THREE);
		const before = await rowsOf(page.id);
		const { ctx, statements } = recording(s.ctx);
		await updateWikiPage(ctx, page.slug, { title: "Renamed", slug: "renamed" });
		expect(statements.filter((q) => q.sql.includes("wiki_blocks"))).toEqual([]);
		expect(await rowsOf(page.id)).toEqual(before);
	});
});

describe("PROJ-1300: pages without usable rows", () => {
	async function dropRows(pageId: string) {
		await env.DB.prepare("DELETE FROM wiki_blocks WHERE page_id = ?").bind(pageId).run();
	}

	it("a page with no rows reads as before and is split by its next content save", async () => {
		const s = await setup();
		const page = await createPage(s, THREE);
		await dropRows(page.id);
		expect(await contentOf(s.ctx, page.slug)).toBe(THREE);
		await updateWikiPage(s.ctx, page.slug, { title: "Still unsplit" });
		expect(await rowsOf(page.id)).toEqual([]);
		// Even a save that changes nothing splits it.
		await updateWikiPage(s.ctx, page.slug, { content: THREE });
		expect(await expectRowsMatch(s.ctx, page)).toHaveLength(3);
	});

	it("rows that fell behind the page are repaired by the next save", async () => {
		const s = await setup();
		const page = await createPage(s, THREE);
		const [alpha] = await rowsOf(page.id);
		// What an older app version does: the page moves on and the rows don't.
		await env.DB.prepare("UPDATE wiki_pages SET content = ?, version = version + 1 WHERE id = ?")
			.bind(`${ALPHA}\n\nWritten by the older app.\n`, page.id)
			.run();
		await patchWikiPage(s.ctx, page.slug, { op: "append_to_page", text: "Next save." });
		const rows = await expectRowsMatch(s.ctx, page);
		expect(rows).toHaveLength(3);
		expect(rows[0].id).toBe(alpha.id);
	});

	const UNSPLITTABLE: Record<string, string> = {
		"Windows line endings": "# Secret title\r\n\r\nSecret body.\r\n",
		"a NUL character": "Secret\u0000 body.\n\nMore.\n",
		"a lone surrogate": "Secret \ud800 body.\n",
		"nesting that overflows the parser": `${">".repeat(100_000)} Secret\n`,
	};

	it.each(Object.entries(UNSPLITTABLE))("%s: saves, keeps rows right", async (_, content) => {
		const s = await setup();
		const page = await createPage(s, THREE);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await updateWikiPage(s.ctx, page.slug, { content });
		const stored = await contentOf(s.ctx, page.slug);
		const rows = await rowsOf(page.id);
		if (rows.length) expect(join(rows)).toBe(stored);
		else expect(warn).toHaveBeenCalledWith("wiki page not stored as blocks", { pageId: page.id });
		expect(JSON.stringify(warn.mock.calls)).not.toContain("Secret");
	});

	it("saves a page just over the block limit byte for byte, and drops its rows", async () => {
		const s = await setup();
		const page = await createPage(s, THREE);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const content = "a\n\n".repeat(MAX_BLOCKS + 1);
		await updateWikiPage(s.ctx, page.slug, { content });
		expect(await contentOf(s.ctx, page.slug)).toBe(content);
		expect(await rowsOf(page.id)).toEqual([]);
		expect(warn).toHaveBeenCalledWith("wiki page not stored as blocks", { pageId: page.id });
	});

	it("saves a page with Windows line endings byte for byte, with no rows", async () => {
		const s = await setup();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const content = UNSPLITTABLE["Windows line endings"];
		const page = await createPage(s, content);
		expect(await contentOf(s.ctx, page.slug)).toBe(content);
		expect(await rowsOf(page.id)).toEqual([]);
		expect(warn).toHaveBeenCalledWith("wiki page not stored as blocks", { pageId: page.id });
	});
});

describe("PROJ-1300: a save that loses the race", () => {
	const winner = `${ALPHA}\n\nThe winner.\n`;

	it("update: changes no block row", async () => {
		const s = await setup();
		const page = await createPage(s, THREE);
		let won: Row[] = [];
		interleaveBeforeNextBatch(1, async () => {
			await updateWikiPage(s.ctx, page.slug, { content: winner });
			won = await rowsOf(page.id);
		});
		await expect(
			updateWikiPage(s.ctx, page.slug, { content: `${BRAVO}\n` })
		).rejects.toBeInstanceOf(ConflictError);
		expect(await rowsOf(page.id)).toEqual(won);
		expect(join(won)).toBe(winner);
	});

	it("append: the retry reads the rows again", async () => {
		const s = await setup();
		const page = await createPage(s, THREE);
		let won: Row[] = [];
		interleaveBeforeNextBatch(1, async () => {
			await updateWikiPage(s.ctx, page.slug, { content: winner });
			won = await rowsOf(page.id);
		});
		await patchWikiPage(s.ctx, page.slug, { op: "append_to_page", text: "Appended." });
		const rows = await expectRowsMatch(s.ctx, page);
		expect(rows.slice(0, 2).map((r) => r.id)).toEqual(won.map((r) => r.id));
		expect(rows).toHaveLength(3);
	});
});

describe("PROJ-1300: moving, trashing and deleting", () => {
	it("keeps rows through a move, a trash and a restore; a purge removes them", async () => {
		const s = await setup();
		const page = await createPage(s, THREE);
		const rows = await rowsOf(page.id);
		const other = await seedProject(s.workspace.id, "OTHER");

		await updateWikiPage(s.ctx, page.slug, { projectId: other.id });
		await deleteWikiPage(s.ctx, page.slug);
		expect(await rowsOf(page.id)).toEqual(rows);
		await undeleteWikiPage(s.ctx, page.id);
		expect(await rowsOf(page.id)).toEqual(rows);

		await deleteWikiPage(s.ctx, page.slug);
		await env.DB.prepare("UPDATE wiki_pages SET deleted_at = 0 WHERE id = ?").bind(page.id).run();
		const { ctx, statements } = recording(s.ctx);
		await purgeExpiredWikiPages(ctx);
		expect(await rowsOf(page.id)).toEqual([]);
		// The database's cascade would hide a missing delete.
		expect(statements.some((q) => /delete from "?wiki_blocks/i.test(q.sql))).toBe(true);
	});

	it("deleting a project or a workspace removes its rows", async () => {
		const s = await setup();
		const page = await createPage(s, THREE);
		await deleteProject(s.ctx, s.projectId);
		expect(await rowsOf(page.id)).toEqual([]);

		const next = await seedProject(s.workspace.id, "NEXT");
		const kept = await createPage({ ...s, projectId: next.id }, THREE, "Kept");
		// A workspace can only go once its projects have; a page can outlive its project.
		await env.DB.prepare("UPDATE wiki_pages SET project_id = NULL WHERE id = ?")
			.bind(kept.id)
			.run();
		await env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(next.id).run();
		const { ctx, statements } = recording(s.ctx);
		await deleteWorkspace(ctx, s.workspace.slug, "some-other-default");
		expect(await rowsOf(kept.id)).toEqual([]);
		expect(statements.some((q) => q.sql.includes("DELETE FROM wiki_blocks"))).toBe(true);
	});
});

describe("PROJ-1300: cost", () => {
	it("opening a page reads no block rows", async () => {
		const s = await setup();
		const page = await createPage(s, THREE);
		const { ctx, statements } = recording(s.ctx);
		await getWikiPage(ctx, page.slug);
		expect(statements.length).toBeGreaterThan(0);
		expect(statements.filter((q) => q.sql.includes("wiki_blocks"))).toEqual([]);
	});

	it("every block query of a save searches an index", async () => {
		const s = await setup();
		const page = await createPage(s, `${THREE}Four.\n`);
		const { ctx, statements } = recording(s.ctx);
		// One save that deletes, updates and inserts, then one that drops every row.
		await updateWikiPage(ctx, page.slug, {
			content: `${BRAVO.replace("tagged", "signed")}\n\n${CHARLIE}\n\nNew.\n`,
		});
		vi.spyOn(console, "warn").mockImplementation(() => {});
		await updateWikiPage(ctx, page.slug, { content: "a\r\n" });

		const queries = statements.filter((q) => q.sql.includes("wiki_blocks"));
		const kinds = new Set(queries.map((q) => q.sql.trim().split(/\s/)[0]));
		expect(kinds).toEqual(new Set(["SELECT", "DELETE", "UPDATE", "INSERT"]));
		for (const q of queries.filter((q) => !q.sql.trim().startsWith("INSERT"))) {
			const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${q.sql}`)
				.bind(...q.params)
				.all<{ detail: string }>();
			const steps = plan.results.map((r) => r.detail).filter((d) => d.includes("wiki_blocks"));
			expect(steps).toHaveLength(1);
			expect(steps[0]).toMatch(
				q.sql.includes("json_each")
					? /^SEARCH wiki_blocks USING .*\(id=\?\)/
					: /^SEARCH wiki_blocks USING (COVERING )?INDEX wiki_blocks_page_ord_idx/
			);
		}
	});

	it("a page at the size limit saves and is rewritten within D1's limits", async () => {
		const s = await setup();
		const text = (seed: string) =>
			Array.from({ length: 5000 }, (_, i) => `${seed}${i} `.padEnd(98, `${seed}w `)).join("\n\n");
		const content = text("a");
		expect(content.length).toBeGreaterThan(499_000);
		expect(content.length).toBeLessThanOrEqual(500_000);
		const { ctx, statements } = recording(s.ctx);
		const page = await createPage({ ...s, ctx }, content);
		await updateWikiPage(ctx, page.slug, { content: text("b") });
		expect(await expectRowsMatch(s.ctx, page)).toHaveLength(5000);

		const bound = statements.filter((q) => q.sql.includes("wiki_blocks"));
		// Two JSON parameters for the insert, so the split into parts is exercised.
		expect(bound.filter((q) => q.sql.includes("INSERT")).length).toBeGreaterThan(1);
		for (const q of bound) {
			expect(q.params.length).toBeLessThanOrEqual(100);
			for (const p of q.params) {
				expect(new TextEncoder().encode(String(p)).length).toBeLessThanOrEqual(1_000_000);
			}
		}
	});
});
