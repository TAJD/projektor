// PROJ-1335: ticking a checklist item with patch_wiki_page's set_tasks op.

import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConflictError, ValidationError } from "../services/errors";
import type { ServiceCtx } from "../services/types";
import {
	createWikiPage,
	getWikiPage,
	listWikiRevisions,
	patchWikiPage,
	updateWikiPage,
} from "../services/wiki";
import { authHeaders, seedFixture, seedProject } from "./helpers";

afterEach(() => vi.restoreAllMocks());

async function setup(content: string) {
	const { workspace, user, token } = await seedFixture({ role: "owner" });
	const ctx: ServiceCtx = {
		db: env.DB,
		kv: env.KV,
		r2: env.R2,
		workspaceId: workspace.id,
		userId: user.id,
		role: "owner",
	};
	const project = await seedProject(workspace.id);
	const { slug } = (await createWikiPage(ctx, {
		title: "Doc",
		content,
		projectId: project.id,
	})) as { slug: string };
	const read = async () =>
		(await getWikiPage(ctx, slug)) as { content: string; revisionId: string | null };
	const revisions = async () => ((await listWikiRevisions(ctx, slug)) as unknown[]).length;
	const tick = (
		baseRevisionId: string | null,
		...tasks: Array<{ line: number; checked: boolean }>
	) => patchWikiPage(ctx, slug, { op: "set_tasks", baseRevisionId, tasks });
	return { ctx, slug, token, wsSlug: workspace.slug, read, revisions, tick };
}

describe("PROJ-1335: set_tasks", () => {
	it("changes only the state of the named lines, in every kind of list", async () => {
		const content = [
			"---",
			"type: note",
			"---",
			"",
			"- [ ] same",
			"  - [ ] nested",
			"1. [ ] numbered",
			"> * [X] quoted",
			"- [ ] same",
		].join("\r\n");
		const p = await setup(content);

		await p.tick(
			null,
			{ line: 6, checked: true },
			{ line: 7, checked: true },
			{ line: 8, checked: false },
			{ line: 9, checked: true }
		);

		expect((await p.read()).content).toBe(
			content
				.replace("[ ] nested", "[x] nested")
				.replace("[ ] numbered", "[x] numbered")
				.replace("[X] quoted", "[ ] quoted")
				.replace(/\[ \] same$/, "[x] same")
		);
		expect(await p.revisions()).toBe(1);
	});

	it.each([
		["plain text", "text\n- [ ] a", 1],
		["a code block", "```\n- [ ] a\n```", 2],
		["a fence inside a list item", "- ~~~\n  - [ ] a\n  ~~~", 2],
		["front matter", "---\nverified_by: |\n  - [ ] a\n---\nb", 3],
		["past the end", "- [ ] a", 5],
	])("refuses a line that is %s", async (_name, content, line) => {
		const p = await setup(content);
		await expect(p.tick(null, { line, checked: true })).rejects.toThrow(ValidationError);
		expect((await p.read()).content).toBe(content);
	});

	it("lets two people tick different boxes from the same revision", async () => {
		const p = await setup("- [ ] a\n- [ ] b");
		await p.tick(null, { line: 2, checked: true });
		await p.tick(null, { line: 1, checked: true });
		expect((await p.read()).content).toBe("- [x] a\n- [x] b");
	});

	it("accepts a change below the ticked line", async () => {
		const p = await setup("- [ ] a\n\ntext");
		await updateWikiPage(p.ctx, p.slug, { content: "- [ ] a\n\nother text" });
		await p.tick(null, { line: 1, checked: true });
		expect((await p.read()).content).toBe("- [x] a\n\nother text");
	});

	it.each([
		["the ticked line changed", "- [ ] a\n- [ ] changed"],
		["an item with the same text was added above", "- [ ] b\n- [ ] a\n- [ ] b"],
		["the line is gone", "- [ ] a"],
	])("refuses with a conflict when %s", async (_name, next) => {
		const p = await setup("- [ ] a\n- [ ] b");
		await updateWikiPage(p.ctx, p.slug, { content: next });
		await expect(p.tick(null, { line: 2, checked: true })).rejects.toThrow(ConflictError);
		expect((await p.read()).content).toBe(next);
	});

	it("writes nothing when nothing changes", async () => {
		const p = await setup("- [X] a");
		const result = await p.tick(null, { line: 1, checked: true });
		expect(result).toMatchObject({ ok: true, revisionId: null });
		expect((await p.read()).content).toBe("- [X] a");
		expect(await p.revisions()).toBe(0);
	});

	it("re-applies when another write lands first", async () => {
		const p = await setup("- [ ] a\n- [ ] b");
		const batch = env.DB.batch.bind(env.DB);
		vi.spyOn(env.DB, "batch").mockImplementationOnce(async (stmts) => {
			await p.tick(null, { line: 2, checked: true });
			return batch(stmts);
		});
		await p.tick(null, { line: 1, checked: true });
		expect((await p.read()).content).toBe("- [x] a\n- [x] b");
	});

	it("shows at once on a current page and leaves a draft alone", async () => {
		const content = "---\nstatus: current\n---\n- [ ] a";
		const p = await setup(content);
		const url = `http://localhost/api/wiki/${p.slug}/draft`;
		const headers = { ...authHeaders(p.token, p.wsSlug), "Content-Type": "application/json" };
		const draft = { title: "Doc", content: `${content}\nunpublished`, baseRevisionId: null };
		await SELF.fetch(url, { method: "PUT", headers, body: JSON.stringify(draft) });

		await p.tick(null, { line: 4, checked: true });

		expect((await p.read()).content).toBe("---\nstatus: current\n---\n- [x] a");
		const kept = await SELF.fetch(url, { headers });
		expect(await kept.json()).toMatchObject({ content: draft.content });
	});

	it("needs write access", async () => {
		const p = await setup("- [ ] a");
		await expect(
			patchWikiPage({ ...p.ctx, role: "viewer", userId: "nobody" }, p.slug, {
				op: "set_tasks",
				baseRevisionId: null,
				tasks: [{ line: 1, checked: true }],
			})
		).rejects.toThrow(/permission|not found/i);
	});

	it("is reachable over REST", async () => {
		const p = await setup("- [ ] a");
		const res = await SELF.fetch(`http://localhost/api/wiki/${p.slug}`, {
			method: "PATCH",
			headers: { ...authHeaders(p.token, p.wsSlug), "Content-Type": "application/json" },
			body: JSON.stringify({
				op: "set_tasks",
				baseRevisionId: null,
				tasks: [{ line: 1, checked: true }],
			}),
		});
		expect(res.status).toBe(200);
		expect((await p.read()).content).toBe("- [x] a");
	});
});
