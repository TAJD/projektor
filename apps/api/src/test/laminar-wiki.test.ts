// Laminar (fork): wiki sibling order from frontmatter `order:`, [[slug]] links, and
// substring search for Japanese queries.
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { authHeaders, seedFixture } from "./helpers";
import { resetRateLimits } from "./rate-limit-reset";

type Fixture = Awaited<ReturnType<typeof seedFixture>>;

async function createPage(
	f: Fixture,
	body: { title: string; content?: string; slug?: string; parentId?: string }
) {
	await resetRateLimits();
	const res = await SELF.fetch("http://localhost/api/wiki", {
		method: "POST",
		headers: authHeaders(f.token, f.workspace.slug),
		body: JSON.stringify({ content: "", ...body }),
	});
	expect(res.status).toBe(201);
	return (await res.json()) as { id: string; slug: string };
}

async function get(f: Fixture, path: string) {
	await resetRateLimits();
	const res = await SELF.fetch(`http://localhost${path}`, {
		headers: authHeaders(f.token, f.workspace.slug),
	});
	expect(res.status).toBe(200);
	return res.json();
}

async function search(f: Fixture, q: string) {
	return (await get(f, `/api/wiki/search?q=${encodeURIComponent(q)}`)) as Array<{
		id: string;
		title: string;
		excerpt: string;
	}>;
}

describe("wiki sibling order (frontmatter order)", () => {
	it("orders children by `order`, then pages without one by title", async () => {
		const f = await seedFixture({ role: "admin" });
		const root = await createPage(f, { title: "概要", slug: "overview" });
		const kids = [
			["リンク集", 6],
			["協賛・企業", 3],
			["申込の数え方", 2],
			["Zeta", null],
			["Alpha", null],
		] as const;
		for (const [title, order] of kids) {
			const content = order === null ? "" : `---\norder: ${order}\n---\nbody`;
			await createPage(f, { title, content, parentId: root.id });
		}
		const tree = (await get(f, "/api/wiki/tree")) as Array<{
			id: string;
			children: Array<{ title: string }>;
		}>;
		const node = tree.find((n) => n.id === root.id);
		expect(node?.children.map((c) => c.title)).toEqual([
			"申込の数え方",
			"協賛・企業",
			"リンク集",
			"Alpha",
			"Zeta",
		]);

		const list = (await get(f, "/api/wiki")) as Array<{ title: string }>;
		expect(list.map((p) => p.title).slice(0, 3)).toEqual([
			"申込の数え方",
			"協賛・企業",
			"リンク集",
		]);
	});

	it("updating `order` moves the page", async () => {
		const f = await seedFixture({ role: "admin" });
		const a = await createPage(f, { title: "A", content: "---\norder: 1\n---\n" });
		await createPage(f, { title: "B", content: "---\norder: 2\n---\n" });
		const res = await SELF.fetch(`http://localhost/api/wiki/${a.slug}`, {
			method: "PUT",
			headers: authHeaders(f.token, f.workspace.slug),
			body: JSON.stringify({ content: "---\norder: 3\n---\n" }),
		});
		expect(res.status).toBe(200);
		const tree = (await get(f, "/api/wiki/tree")) as Array<{ title: string }>;
		expect(tree.map((n) => n.title)).toEqual(["B", "A"]);
	});

	it("rejects a non-integer order", async () => {
		const f = await seedFixture({ role: "admin" });
		const res = await SELF.fetch("http://localhost/api/wiki", {
			method: "POST",
			headers: authHeaders(f.token, f.workspace.slug),
			body: JSON.stringify({ title: "X", content: "---\norder: first\n---\n" }),
		});
		expect(res.status).toBe(400);
	});
});

describe("[[slug]] wikilinks", () => {
	it("resolves [[slug]] to the page when no page has that title", async () => {
		const f = await seedFixture({ role: "admin" });
		const target = await createPage(f, { title: "役割分担", slug: "ksh2027-roles" });
		const source = await createPage(f, { title: "概要", content: "See [[ksh2027-roles]]." });
		const row = await env.DB.prepare(
			"SELECT target_page_id AS t FROM wiki_links WHERE source_page_id = ?"
		)
			.bind(source.id)
			.first<{ t: string | null }>();
		expect(row?.t).toBe(target.id);
	});

	it("a title match still wins over a slug match", async () => {
		const f = await seedFixture({ role: "admin" });
		await createPage(f, { title: "Other", slug: "roadmap" });
		const byTitle = await createPage(f, { title: "roadmap", slug: "plan" });
		const source = await createPage(f, { title: "Home", content: "[[roadmap]]" });
		const row = await env.DB.prepare(
			"SELECT target_page_id AS t FROM wiki_links WHERE source_page_id = ?"
		)
			.bind(source.id)
			.first<{ t: string | null }>();
		expect(row?.t).toBe(byTitle.id);
	});
});

describe("Japanese wiki search", () => {
	it("finds a word inside an unspaced Japanese run", async () => {
		const f = await seedFixture({ role: "admin" });
		const p = await createPage(f, {
			title: "協賛・企業",
			content: "協賛の方針：金銭の協賛は受けない。",
		});
		const other = await createPage(f, { title: "予定", content: "審査基準は 1/10 まで。" });
		expect((await search(f, "方針")).map((r) => r.id)).toEqual([p.id]);
		expect((await search(f, "協賛")).map((r) => r.id)).toEqual([p.id]);
		expect((await search(f, "審査")).map((r) => r.id)).toEqual([other.id]);
		expect((await search(f, "方針")).at(0)?.excerpt).toContain("方針");
	});

	it("needs every term and ranks title matches first", async () => {
		const f = await seedFixture({ role: "admin" });
		const body = await createPage(f, { title: "メモ", content: "申込 の数と HHKB" });
		const title = await createPage(f, { title: "申込の数え方", content: "HHKB" });
		await createPage(f, { title: "別", content: "申込だけ" });
		expect((await search(f, "申込 HHKB")).map((r) => r.id)).toEqual([title.id, body.id]);
	});

	it("treats % and _ in the query literally", async () => {
		const f = await seedFixture({ role: "admin" });
		await createPage(f, { title: "割合", content: "半分" });
		const pct = await createPage(f, { title: "率", content: "達成 50% 協賛" });
		expect((await search(f, "% 協賛")).map((r) => r.id)).toEqual([pct.id]);
	});

	it("stays inside the caller's workspace", async () => {
		const a = await seedFixture({ role: "admin" });
		const b = await seedFixture({ role: "admin" });
		const pa = await createPage(a, { title: "協賛", content: "" });
		await createPage(b, { title: "協賛", content: "" });
		expect((await search(a, "協賛")).map((r) => r.id)).toEqual([pa.id]);
	});
});
