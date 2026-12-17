import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { ServiceCtx } from "../services/types";
import { updateWikiPage } from "../services/wiki";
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
		opts: Readonly<{ projectId?: string; parentId?: string; content?: string }> = {}
	) => {
		const res = await api(roles.owner, "/api/wiki", "POST", {
			title,
			content: opts.content ?? `body of ${title}`,
			projectId: opts.projectId ?? projectA,
			...(opts.parentId ? { parentId: opts.parentId } : {}),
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

	it("treats the page's own project as no move", async () => {
		const parent = await createPage("Keeps Parent");
		const page = await createPage("Same Project", { parentId: parent.id });
		const res = await move(roles.owner, page.slug, { projectId: projectA });
		expect(res.status).toBe(200);
		expect(await res.json()).not.toHaveProperty("movedPageCount");
		expect(await rowOf(page.id)).toMatchObject({ project_id: projectA, parent_id: parent.id });
	});

	describe("permissions", () => {
		const cases: Array<{
			name: string;
			grantA: string | null;
			grantB: string | null;
			status: number;
		}> = [
			{ name: "no grant on the target", grantA: "member", grantB: null, status: 404 },
			{ name: "view-only on the target", grantA: "member", grantB: "viewer", status: 403 },
			{ name: "view-only on the source", grantA: "viewer", grantB: "member", status: 403 },
			{ name: "no grant on the source", grantA: null, grantB: "member", status: 404 },
		];

		for (const c of cases) {
			it(`refuses a member with ${c.name} (${c.status})`, async () => {
				if (c.grantA) {
					await seedGroupGrant(roles.workspace.id, roles.member.user.id, projectA, c.grantA);
				}
				if (c.grantB) {
					await seedGroupGrant(roles.workspace.id, roles.member.user.id, projectB, c.grantB);
				}
				const root = await createPage(`Guarded ${c.name}`);
				const child = await createPage(`Guarded child ${c.name}`, { parentId: root.id });

				const res = await move(roles.member, root.slug, { projectId: projectB });
				expect(res.status).toBe(c.status);
				expect((await rowOf(root.id))?.project_id).toBe(projectA);
				expect((await rowOf(child.id))?.project_id).toBe(projectA);
			});
		}

		it("lets a member with write access to both projects move a page", async () => {
			await seedGroupGrant(roles.workspace.id, roles.member.user.id, projectA, "member");
			await seedGroupGrant(roles.workspace.id, roles.member.user.id, projectB, "member");
			const page = await createPage("Member Move");
			expect((await move(roles.member, page.slug, { projectId: projectB })).status).toBe(200);
			expect((await rowOf(page.id))?.project_id).toBe(projectB);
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

		await updateWikiPage(ownerCtx(), page.id, { projectId: projectB });
		await updateWikiPage(ownerCtx(), page.id, { content: "after the move" });

		const lists = async (who: Principal) => {
			const watches = (await (await api(who, "/api/wiki/watches")).json()) as Array<{
				pageId: string;
			}>;
			const notes = (await (await api(who, "/api/wiki/notifications")).json()) as Array<{
				pageId: string;
			}>;
			return { watches: watches.map((w) => w.pageId), notes: notes.map((n) => n.pageId) };
		};
		const a = await lists(onlyA);
		expect(a.watches).toEqual([]);
		expect(a.notes).toEqual([]);
		const b = await lists(both);
		expect(b.watches).toEqual([page.id]);
		expect(b.notes.length).toBeGreaterThan(0);
		expect(new Set(b.notes)).toEqual(new Set([page.id]));

		const rows = await env.DB.prepare("SELECT user_id FROM wiki_watchers WHERE page_id = ?")
			.bind(page.id)
			.all<{ user_id: string }>();
		expect(new Set(rows.results.map((r) => r.user_id))).toEqual(
			new Set([onlyA.user.id, both.user.id])
		);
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
