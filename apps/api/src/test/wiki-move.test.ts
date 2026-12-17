import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConflictError, ValidationError } from "../services/errors";
import type { ServiceCtx } from "../services/types";
import { createWikiPage, deleteWikiPage, updateWikiPage } from "../services/wiki";
import {
	authHeaders,
	seedGroupGrant,
	seedMember,
	seedProject,
	seedToken,
	seedUser,
	seedWorkspaceRoles,
	toolError,
} from "./helpers";
import { resetRateLimits } from "./rate-limit-reset";

type Roles = Awaited<ReturnType<typeof seedWorkspaceRoles>>;
type Principal = Roles["owner"];

describe("moving a wiki page to another project (PROJ-1158)", () => {
	let roles: Roles;
	let slug: string;
	let projectA: string;
	let projectB: string;

	const api = async (who: Principal, path: string, method = "GET", body?: unknown) => {
		await resetRateLimits();
		return SELF.fetch(`http://localhost${path}`, {
			method,
			headers: authHeaders(who.token, slug),
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	};

	const createPage = async (
		title: string,
		opts: Readonly<{ projectId?: string; parentId?: string; content?: string; slug?: string }> = {}
	) => {
		const res = await api(roles.owner, "/api/wiki", "POST", {
			title,
			content: opts.content ?? `body of ${title}`,
			projectId: opts.projectId ?? projectA,
			...(opts.parentId ? { parentId: opts.parentId } : {}),
			...(opts.slug ? { slug: opts.slug } : {}),
		});
		expect(res.status).toBe(201);
		return (await res.json()) as { id: string; slug: string };
	};

	const move = (who: Principal, pageSlug: string, body: Record<string, unknown>) =>
		api(who, `/api/wiki/${pageSlug}`, "PUT", body);

	const rowOf = (id: string) =>
		env.DB.prepare("SELECT project_id, parent_id, deleted_at FROM wiki_pages WHERE id = ?")
			.bind(id)
			.first<{ project_id: string; parent_id: string | null; deleted_at: number | null }>();

	const ownerCtx = (): ServiceCtx => ({
		db: env.DB,
		kv: env.KV,
		r2: env.R2,
		workspaceId: roles.workspace.id,
		userId: roles.owner.user.id,
		role: "owner",
	});

	beforeEach(async () => {
		await resetRateLimits();
		roles = await seedWorkspaceRoles();
		slug = roles.workspace.slug;
		projectA = (await seedProject(roles.workspace.id, "AAA")).id;
		projectB = (await seedProject(roles.workspace.id, "BBB")).id;
		await env.DB.prepare("UPDATE projects SET name = 'Project B' WHERE id = ?")
			.bind(projectB)
			.run();
	});

	it("moves the page with its live and trashed descendants and detaches it from its old parent", async () => {
		const parent = await createPage("Old Parent");
		const root = await createPage("Root", { parentId: parent.id });
		const child = await createPage("Child", { parentId: root.id });
		const grandchild = await createPage("Grandchild", { parentId: child.id });
		const trashed = await createPage("Trashed Grandchild", { parentId: child.id });
		const sibling = await createPage("Sibling", { parentId: parent.id });
		expect((await api(roles.owner, `/api/wiki/${trashed.slug}`, "DELETE")).status).toBe(200);

		const res = await move(roles.owner, root.slug, { projectId: projectB });
		expect(res.status).toBe(200);
		const body = (await res.json()) as { ok: boolean; projectId: string; movedPageCount: number };
		expect(body.ok).toBe(true);
		expect(body.projectId).toBe(projectB);
		expect(body.movedPageCount).toBe(4);

		expect(await rowOf(root.id)).toMatchObject({ project_id: projectB, parent_id: null });
		expect(await rowOf(child.id)).toMatchObject({ project_id: projectB, parent_id: root.id });
		expect(await rowOf(grandchild.id)).toMatchObject({ project_id: projectB, parent_id: child.id });
		expect((await rowOf(trashed.id))?.project_id).toBe(projectB);
		expect((await rowOf(trashed.id))?.deleted_at).not.toBeNull();
		expect((await rowOf(parent.id))?.project_id).toBe(projectA);
		expect((await rowOf(sibling.id))?.project_id).toBe(projectA);

		const tree = await api(roles.owner, `/api/wiki/tree?projectId=${projectB}`);
		const nodes = (await tree.json()) as Array<{ id: string; children: Array<{ id: string }> }>;
		expect(nodes.map((n) => n.id)).toEqual([root.id]);
		expect(nodes[0].children.map((n) => n.id)).toEqual([child.id]);

		const activity = await env.DB.prepare(
			"SELECT diff FROM activity WHERE entity_type = 'wiki_page' AND entity_id = ? AND action = 'updated'"
		)
			.bind(root.id)
			.first<{ diff: string }>();
		expect(JSON.parse(activity?.diff ?? "{}")).toMatchObject({
			movedFromProjectId: projectA,
			movedToProjectId: projectB,
			movedPageCount: 4,
		});
	});

	it("restores a trashed descendant into the target project", async () => {
		const root = await createPage("Restore Root");
		const child = await createPage("Restore Child", { parentId: root.id });
		expect((await api(roles.owner, `/api/wiki/${child.slug}`, "DELETE")).status).toBe(200);
		expect((await move(roles.owner, root.slug, { projectId: projectB })).status).toBe(200);

		const restored = await api(roles.owner, `/api/wiki/trash/${child.id}/undelete`, "POST");
		expect(restored.status).toBeLessThan(300);
		expect(await rowOf(child.id)).toMatchObject({
			project_id: projectB,
			parent_id: root.id,
			deleted_at: null,
		});
	});

	it("puts the page under a parent in the target project when one is given", async () => {
		const target = await createPage("Target Parent", { projectId: projectB });
		const page = await createPage("Mover");
		const res = await move(roles.owner, page.slug, { projectId: projectB, parentId: target.id });
		expect(res.status).toBe(200);
		expect(await rowOf(page.id)).toMatchObject({ project_id: projectB, parent_id: target.id });
	});

	it("rejects a parent in another project, with or without a move, and changes nothing", async () => {
		const parentA = await createPage("Parent In A");
		const parentB = await createPage("Parent In B", { projectId: projectB });
		const root = await createPage("Stays Put", { parentId: parentA.id });
		const child = await createPage("Stays Put Child", { parentId: root.id });

		const intoSource = await move(roles.owner, root.slug, {
			projectId: projectB,
			parentId: parentA.id,
		});
		expect(intoSource.status).toBe(400);
		expect(JSON.stringify(await intoSource.json())).toContain("same project");

		const acrossWithoutMove = await move(roles.owner, root.slug, { parentId: parentB.id });
		expect(acrossWithoutMove.status).toBe(400);

		expect(await rowOf(root.id)).toMatchObject({ project_id: projectA, parent_id: parentA.id });
		expect((await rowOf(child.id))?.project_id).toBe(projectA);
	});

	it("treats the page's own project as no change: no write, activity or notification", async () => {
		const parent = await createPage("Keeps Parent");
		const page = await createPage("Same Project", { parentId: parent.id });
		const watcher = await seedUser(`w-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(roles.workspace.id, watcher.id, "member");
		await seedGroupGrant(roles.workspace.id, watcher.id, projectA, "viewer");
		await env.DB.prepare(
			"INSERT INTO wiki_watchers (id, workspace_id, page_id, user_id, subtree, created_at) VALUES (?, ?, ?, ?, 0, 0)"
		)
			.bind(crypto.randomUUID(), roles.workspace.id, page.id, watcher.id)
			.run();
		const state = () =>
			env.DB.prepare(
				`SELECT version, updated_at,
				   (SELECT COUNT(*) FROM activity WHERE entity_id = ?1) AS activity,
				   (SELECT COUNT(*) FROM wiki_notifications WHERE page_id = ?1) AS notes
				 FROM wiki_pages WHERE id = ?1`
			)
				.bind(page.id)
				.first();
		const before = await state();

		const result = await updateWikiPage(ownerCtx(), page.id, { projectId: projectA });
		expect(result).not.toHaveProperty("movedPageCount");
		expect(await state()).toEqual(before);
		expect(await rowOf(page.id)).toMatchObject({ project_id: projectA, parent_id: parent.id });
	});

	describe("permissions", () => {
		const cases: Array<{ grantA: string | null; grantB: string | null; status: number }> = [
			{ grantA: "admin", grantB: null, status: 404 },
			{ grantA: "admin", grantB: "viewer", status: 403 },
			{ grantA: "admin", grantB: "member", status: 200 },
			{ grantA: "admin", grantB: "admin", status: 200 },
			{ grantA: "member", grantB: "admin", status: 403 },
			{ grantA: "member", grantB: "member", status: 403 },
			{ grantA: "viewer", grantB: "admin", status: 403 },
			{ grantA: null, grantB: "admin", status: 404 },
		];

		for (const c of cases) {
			it(`source ${c.grantA ?? "none"}, target ${c.grantB ?? "none"} → ${c.status}`, async () => {
				if (c.grantA) {
					await seedGroupGrant(roles.workspace.id, roles.member.user.id, projectA, c.grantA);
				}
				if (c.grantB) {
					await seedGroupGrant(roles.workspace.id, roles.member.user.id, projectB, c.grantB);
				}
				const root = await createPage(`Guarded ${c.grantA} ${c.grantB}`);
				const child = await createPage(`Guarded child ${c.grantA} ${c.grantB}`, {
					parentId: root.id,
				});

				const res = await move(roles.member, root.slug, { projectId: projectB });
				expect(res.status).toBe(c.status);
				const expected = c.status === 200 ? projectB : projectA;
				expect((await rowOf(root.id))?.project_id).toBe(expected);
				expect((await rowOf(child.id))?.project_id).toBe(expected);
			});
		}

		it("doesn't let a source member (who can't delete there) take a page out by moving it", async () => {
			await seedGroupGrant(roles.workspace.id, roles.member.user.id, projectA, "member");
			await seedGroupGrant(roles.workspace.id, roles.member.user.id, projectB, "admin");
			const root = await createPage("Delete Bypass");
			const child = await createPage("Delete Bypass Child", { parentId: root.id });
			expect((await api(roles.owner, `/api/wiki/${child.slug}`, "DELETE")).status).toBe(200);

			expect((await api(roles.member, `/api/wiki/${root.slug}`, "DELETE")).status).toBe(403);
			expect((await move(roles.member, root.slug, { projectId: projectB })).status).toBe(403);
			expect((await api(roles.member, `/api/wiki/${root.slug}`, "DELETE")).status).toBe(403);
			const undelete = await api(roles.member, `/api/wiki/trash/${child.id}/undelete`, "POST");
			expect(undelete.status).toBe(403);
		});

		it("returns 404 for a target project in another workspace, even for the owner", async () => {
			const other = await seedWorkspaceRoles();
			const foreign = await seedProject(other.workspace.id, "FOR");
			const page = await createPage("Cross Tenant");
			expect((await move(roles.owner, page.slug, { projectId: foreign.id })).status).toBe(404);
			expect((await rowOf(page.id))?.project_id).toBe(projectA);
		});
	});

	describe("templates", () => {
		const template = (title: string) => `---\ntemplate: true\ntype: runbook\n---\n# ${title}`;

		it("refuses to move a page that holds templates", async () => {
			const templatesRoot = await createPage("Templates");
			const tpl = await createPage("Runbook Tpl", {
				parentId: templatesRoot.id,
				content: template("Runbook"),
			});
			const res = await move(roles.owner, templatesRoot.slug, { projectId: projectB });
			expect(res.status).toBe(400);
			expect(JSON.stringify(await res.json())).toContain("templates");
			expect((await rowOf(templatesRoot.id))?.project_id).toBe(projectA);
			expect((await rowOf(tpl.id))?.project_id).toBe(projectA);
		});

		it("moves a single template, which the target project's picker then offers", async () => {
			const templatesRoot = await createPage("Templates Folder");
			const tpl = await createPage("ADR Tpl", {
				parentId: templatesRoot.id,
				content: template("ADR"),
			});
			expect((await move(roles.owner, tpl.slug, { projectId: projectB })).status).toBe(200);
			expect(await rowOf(tpl.id)).toMatchObject({ project_id: projectB, parent_id: null });

			const inB = await api(roles.owner, `/api/wiki/templates?projectId=${projectB}`);
			expect(((await inB.json()) as Array<{ id: string }>).map((t) => t.id)).toEqual([tpl.id]);
			const inA = await api(roles.owner, `/api/wiki/templates?projectId=${projectA}`);
			expect((await inA.json()) as unknown[]).toEqual([]);
		});

		it("puts a moved template under the target project's Templates page", async () => {
			const targetTemplates = await createPage("B Templates", { projectId: projectB });
			await createPage("B Spec Tpl", {
				projectId: projectB,
				parentId: targetTemplates.id,
				content: template("Spec"),
			});
			await createPage("Templates Lookalike", { projectId: projectB, slug: "page-templates-zzz" });
			const sourceTemplates = await createPage("A Templates");
			const tpl = await createPage("Move Me Tpl", {
				parentId: sourceTemplates.id,
				content: template("Move"),
			});

			expect((await move(roles.owner, tpl.slug, { projectId: projectB })).status).toBe(200);
			expect(await rowOf(tpl.id)).toMatchObject({
				project_id: projectB,
				parent_id: targetTemplates.id,
			});
		});

		it("falls back to the target's seeded Templates page when it holds no templates yet", async () => {
			const seeded = await createPage("Templates", {
				projectId: projectB,
				slug: "page-templates-bbb",
			});
			const tpl = await createPage("Lonely Tpl", { content: template("Lonely") });
			expect((await move(roles.owner, tpl.slug, { projectId: projectB })).status).toBe(200);
			expect(await rowOf(tpl.id)).toMatchObject({ project_id: projectB, parent_id: seeded.id });
		});

		it("doesn't take a page that only looks like the Templates page", async () => {
			await createPage("Templates Guide", { projectId: projectB, slug: "page-templates-guide" });
			const tpl = await createPage("Guide Tpl", { content: template("Guide") });
			expect((await move(roles.owner, tpl.slug, { projectId: projectB })).status).toBe(200);
			expect(await rowOf(tpl.id)).toMatchObject({ project_id: projectB, parent_id: null });
		});

		it("places a page that becomes a template in the same call under the Templates page", async () => {
			const seeded = await createPage("Templates", {
				projectId: projectB,
				slug: "page-templates-bbb",
			});
			const page = await createPage("Becoming Tpl");
			const res = await move(roles.owner, page.slug, {
				projectId: projectB,
				content: template("Becoming"),
			});
			expect(res.status).toBe(200);
			expect(await rowOf(page.id)).toMatchObject({ project_id: projectB, parent_id: seeded.id });
		});

		it("still honours an explicit parentId for a template", async () => {
			await createPage("Templates", { projectId: projectB, slug: "page-templates-ccc" });
			const elsewhere = await createPage("Elsewhere", { projectId: projectB });
			const tpl = await createPage("Placed Tpl", { content: template("Placed") });
			const res = await move(roles.owner, tpl.slug, {
				projectId: projectB,
				parentId: elsewhere.id,
			});
			expect(res.status).toBe(200);
			expect((await rowOf(tpl.id))?.parent_id).toBe(elsewhere.id);
		});
	});

	it("keeps share links whose creator can read the target and stops the others", async () => {
		await seedGroupGrant(roles.workspace.id, roles.member.user.id, projectA, "member");
		const page = await createPage("Shared Page");
		const ownerLink = (await (
			await api(roles.owner, `/api/wiki/${page.slug}/share`, "POST")
		).json()) as {
			token: string;
		};
		const memberLink = (await (
			await api(roles.member, `/api/wiki/${page.slug}/share`, "POST")
		).json()) as { token: string };
		expect((await SELF.fetch(`http://localhost/api/share/${memberLink.token}`)).status).toBe(200);

		expect((await move(roles.owner, page.slug, { projectId: projectB })).status).toBe(200);

		const viaOwner = await SELF.fetch(`http://localhost/api/share/${ownerLink.token}`);
		expect(viaOwner.status).toBe(200);
		expect(((await viaOwner.json()) as { projectName: string }).projectName).toBe("Project B");
		expect((await SELF.fetch(`http://localhost/api/share/${memberLink.token}`)).status).toBe(404);

		await seedGroupGrant(roles.workspace.id, roles.member.user.id, projectB, "viewer");
		expect((await SELF.fetch(`http://localhost/api/share/${memberLink.token}`)).status).toBe(200);
	});

	it("keeps watchers, and notifies only those who can read the target project", async () => {
		const page = await createPage("Watched Page");
		const watcher = async (grants: string[]) => {
			const user = await seedUser(`w-${crypto.randomUUID().slice(0, 8)}@example.com`);
			await seedMember(roles.workspace.id, user.id, "member");
			for (const p of grants) await seedGroupGrant(roles.workspace.id, user.id, p, "viewer");
			const who = { user, token: await seedToken(roles.workspace.id, user.id) };
			expect((await api(who, `/api/wiki/${page.id}/watch`, "POST", {})).status).toBeLessThan(300);
			return who;
		};
		const onlyA = await watcher([projectA]);
		const both = await watcher([projectA, projectB]);

		const lists = async (who: Principal) => {
			const watches = (await (await api(who, "/api/wiki/watches")).json()) as Array<{
				pageId: string;
			}>;
			const notes = (await (await api(who, "/api/wiki/notifications")).json()) as Array<{
				pageId: string;
				summary: string;
			}>;
			return { watches: watches.map((w) => w.pageId), notes };
		};

		await updateWikiPage(ownerCtx(), page.id, { projectId: projectB });

		const afterMove = await lists(both);
		expect(afterMove.watches).toEqual([page.id]);
		expect(afterMove.notes.map((n) => [n.pageId, n.summary])).toEqual([
			[page.id, "Moved to Project B: Watched Page"],
		]);
		expect((await lists(onlyA)).notes).toEqual([]);

		await updateWikiPage(ownerCtx(), page.id, { content: "after the move" });

		const a = await lists(onlyA);
		expect(a.watches).toEqual([]);
		expect(a.notes).toEqual([]);
		expect((await lists(both)).notes).toHaveLength(2);

		const rows = await env.DB.prepare("SELECT user_id FROM wiki_watchers WHERE page_id = ?")
			.bind(page.id)
			.all<{ user_id: string }>();
		expect(new Set(rows.results.map((r) => r.user_id))).toEqual(
			new Set([onlyA.user.id, both.user.id])
		);
	});

	describe("archived projects", () => {
		const archive = (id: string) =>
			env.DB.prepare("UPDATE projects SET archived_at = 1 WHERE id = ?").bind(id).run();

		it("refuses to move a page into an archived project and keeps its share link working", async () => {
			const page = await createPage("Not Into Archive");
			const link = (await (
				await api(roles.owner, `/api/wiki/${page.slug}/share`, "POST")
			).json()) as {
				token: string;
			};
			await archive(projectB);

			const res = await move(roles.owner, page.slug, { projectId: projectB });
			expect(res.status).toBe(400);
			expect(JSON.stringify(await res.json())).toContain("archived");
			expect((await rowOf(page.id))?.project_id).toBe(projectA);
			expect((await SELF.fetch(`http://localhost/api/share/${link.token}`)).status).toBe(200);
		});

		it("refuses to create a page in an archived project", async () => {
			await archive(projectB);
			const res = await api(roles.owner, "/api/wiki", "POST", {
				title: "Into Archive",
				projectId: projectB,
			});
			expect(res.status).toBe(400);
			const row = await env.DB.prepare(
				"SELECT id FROM wiki_pages WHERE title = 'Into Archive'"
			).first();
			expect(row).toBeNull();
		});
	});

	describe("races with the move's batch", () => {
		afterEach(() => vi.restoreAllMocks());

		const interleaveBeforeNextBatch = (concurrent: () => Promise<unknown>) => {
			const orig = env.DB.batch.bind(env.DB);
			let fired = false;
			vi.spyOn(env.DB, "batch").mockImplementation(async (stmts) => {
				if (!fired) {
					fired = true;
					await concurrent();
				}
				return orig(stmts);
			});
			return () => fired;
		};

		const ownProp = (target: object, prop: string | symbol) => {
			const value = Reflect.get(target, prop);
			return typeof value === "function" ? value.bind(target) : value;
		};

		const dbFiringBeforeFirstWrite = (concurrent: () => Promise<unknown>) => {
			let fired = false;
			const fireOnce = async () => {
				if (fired) return;
				fired = true;
				await concurrent();
			};
			const db = new Proxy(env.DB, {
				get(target, prop) {
					if (prop === "batch") {
						return async (stmts: D1PreparedStatement[]) => {
							await fireOnce();
							return target.batch(stmts);
						};
					}
					if (prop === "prepare") {
						return (query: string) => {
							const stmt = target.prepare(query);
							if (!/^\s*update\b/i.test(query)) return stmt;
							return new Proxy(stmt, {
								get(s, p) {
									if (p !== "bind") return ownProp(s, p);
									return (...args: unknown[]) => {
										const bound = s.bind(...args);
										return new Proxy(bound, {
											get(b, q) {
												const orig = Reflect.get(b, q);
												if (q !== "run" && q !== "all") return ownProp(b, q);
												return async (...a: unknown[]) => {
													await fireOnce();
													return orig.apply(b, a);
												};
											},
										});
									};
								},
							});
						};
					}
					const value = Reflect.get(target, prop);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
			return { db, fired: () => fired };
		};

		it("a non-cascade delete racing a move doesn't promote children across projects", async () => {
			const parent = await createPage("Delete Race Parent");
			const middle = await createPage("Delete Race Middle", { parentId: parent.id });
			const child = await createPage("Delete Race Child", { parentId: middle.id });
			const racing = dbFiringBeforeFirstWrite(() =>
				updateWikiPage(ownerCtx(), middle.id, { projectId: projectB })
			);

			await expect(
				deleteWikiPage({ ...ownerCtx(), db: racing.db }, middle.id)
			).rejects.toBeInstanceOf(ConflictError);
			expect(racing.fired()).toBe(true);
			expect(await rowOf(middle.id)).toMatchObject({
				project_id: projectB,
				parent_id: null,
				deleted_at: null,
			});
			expect(await rowOf(child.id)).toMatchObject({ project_id: projectB, parent_id: middle.id });
		});

		it("a non-cascade delete still promotes children when nothing races it", async () => {
			const parent = await createPage("Calm Parent");
			const middle = await createPage("Calm Middle", { parentId: parent.id });
			const child = await createPage("Calm Child", { parentId: middle.id });
			await deleteWikiPage(ownerCtx(), middle.id);
			expect((await rowOf(middle.id))?.deleted_at).not.toBeNull();
			expect(await rowOf(child.id)).toMatchObject({ project_id: projectA, parent_id: parent.id });
		});

		it("a live page under a trashed parent can still be deleted without cascade", async () => {
			const middle = await createPage("Trashed Middle");
			const child = await createPage("Restored Child", { parentId: middle.id });
			const cascade = await api(roles.owner, `/api/wiki/${middle.slug}?cascade=true`, "DELETE");
			expect(cascade.status).toBe(200);
			const undelete = await api(roles.owner, `/api/wiki/trash/${child.id}/undelete`, "POST");
			expect(undelete.status).toBe(200);
			expect(await rowOf(child.id)).toMatchObject({ parent_id: middle.id, deleted_at: null });

			expect((await api(roles.owner, `/api/wiki/${child.slug}`, "DELETE")).status).toBe(200);
			expect((await rowOf(child.id))?.deleted_at).not.toBeNull();
		});

		it("a failed watcher notification after a delete leaves the trash, share links and activity consistent", async () => {
			const page = await createPage("Notify Fails");
			const link = (await (
				await api(roles.owner, `/api/wiki/${page.slug}/share`, "POST")
			).json()) as {
				token: string;
			};
			const watchersDown = new Proxy(env.DB, {
				get(target, prop) {
					if (prop === "prepare") {
						return (query: string) => {
							if (/wiki_watchers/i.test(query)) throw new Error("watchers unavailable");
							return target.prepare(query);
						};
					}
					return ownProp(target, prop);
				},
			});

			await expect(
				deleteWikiPage({ ...ownerCtx(), db: watchersDown }, page.id)
			).resolves.toMatchObject({
				ok: true,
			});
			expect((await rowOf(page.id))?.deleted_at).not.toBeNull();
			expect((await SELF.fetch(`http://localhost/api/share/${link.token}`)).status).toBe(404);
			const left = await env.DB.prepare(
				`SELECT (SELECT COUNT(*) FROM wiki_share_tokens WHERE wiki_page_id = ?1) AS tokens,
				        (SELECT COUNT(*) FROM activity WHERE entity_id = ?1 AND action = 'deleted') AS deletes`
			)
				.bind(page.id)
				.first();
			expect(left).toEqual({ tokens: 0, deletes: 1 });
		});

		it("a page created under the subtree while it moves is refused, not left behind", async () => {
			const root = await createPage("Race Root");
			const fired = interleaveBeforeNextBatch(() =>
				updateWikiPage(ownerCtx(), root.id, { projectId: projectB })
			);

			await expect(
				createWikiPage(ownerCtx(), { title: "Late Child", projectId: projectA, parentId: root.id })
			).rejects.toBeInstanceOf(ConflictError);
			expect(fired()).toBe(true);
			expect((await rowOf(root.id))?.project_id).toBe(projectB);
			const late = await env.DB.prepare(
				"SELECT id FROM wiki_pages WHERE title = 'Late Child'"
			).first();
			expect(late).toBeNull();
		});

		it("a page reparented into the subtree while it moves is refused", async () => {
			const root = await createPage("Reparent Race Root");
			const stray = await createPage("Stray");
			const fired = interleaveBeforeNextBatch(() =>
				updateWikiPage(ownerCtx(), root.id, { projectId: projectB })
			);

			await expect(
				updateWikiPage(ownerCtx(), stray.id, { parentId: root.id })
			).rejects.toBeInstanceOf(ConflictError);
			expect(fired()).toBe(true);
			expect((await rowOf(root.id))?.project_id).toBe(projectB);
			expect(await rowOf(stray.id)).toMatchObject({ project_id: projectA, parent_id: null });
		});

		it("a template added under the subtree while it moves stops the move", async () => {
			const root = await createPage("Template Race Root");
			const fired = interleaveBeforeNextBatch(() =>
				createWikiPage(ownerCtx(), {
					title: "Late Template",
					projectId: projectA,
					parentId: root.id,
					content: "---\ntemplate: true\n---\n# Late",
				})
			);

			await expect(
				updateWikiPage(ownerCtx(), root.id, { projectId: projectB })
			).rejects.toBeInstanceOf(ValidationError);
			expect(fired()).toBe(true);
			expect((await rowOf(root.id))?.project_id).toBe(projectA);
			const late = await env.DB.prepare(
				"SELECT project_id FROM wiki_pages WHERE title = 'Late Template'"
			).first<{ project_id: string }>();
			expect(late?.project_id).toBe(projectA);
		});
	});

	it("moves a page over MCP with the same operation", async () => {
		const root = await createPage("Mcp Root");
		const child = await createPage("Mcp Child", { parentId: root.id });
		const call = async (args: Record<string, unknown>) => {
			await resetRateLimits();
			const res = await SELF.fetch(`http://localhost/mcp/${roles.workspace.id}`, {
				method: "POST",
				headers: authHeaders(roles.owner.token, slug),
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: "update_wiki_page", arguments: args },
				}),
			});
			return res.json();
		};

		const ok = (await call({ slug: root.slug, projectId: projectB })) as {
			result: { content: Array<{ text: string }> };
		};
		expect(toolError(ok)).toBeUndefined();
		expect(JSON.parse(ok.result.content[0].text)).toMatchObject({
			projectId: projectB,
			movedPageCount: 2,
		});
		expect((await rowOf(child.id))?.project_id).toBe(projectB);

		const parentInA = await createPage("Mcp Parent A");
		const mismatch = await call({ slug: root.slug, parentId: parentInA.id });
		expect(toolError(mismatch)?.code).toBe("validation");
		const back = await call({ slug: root.slug, projectId: projectA, parentId: parentInA.id });
		expect(toolError(back)).toBeUndefined();
		expect(await rowOf(root.id)).toMatchObject({ project_id: projectA, parent_id: parentInA.id });
		expect((await rowOf(child.id))?.project_id).toBe(projectA);
	});
});
