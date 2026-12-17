import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { ServiceCtx } from "../services/types";
import { createWikiPage, updateWikiPage } from "../services/wiki";
import {
	authHeaders,
	seedFixture,
	seedGroupGrant,
	seedMember,
	seedProject,
	seedToken,
	seedUser,
} from "./helpers";

// PROJ-821: a watcher who loses access to a page (grant revoked, or removed from the
// workspace) must stop receiving its notifications, which carry the page title.
describe("wiki watch notifications respect current access (PROJ-821)", () => {
	let adminToken: string;
	let adminId: string;
	let slug: string;
	let workspaceId: string;
	let watcherId: string;
	let watcherToken: string;

	beforeEach(async () => {
		const fixture = await seedFixture({ role: "admin" });
		adminToken = fixture.token;
		adminId = fixture.user.id;
		slug = fixture.workspace.slug;
		workspaceId = fixture.workspace.id;
		const watcher = await seedUser(`w-${crypto.randomUUID().slice(0, 8)}@example.com`);
		watcherId = watcher.id;
		await seedMember(workspaceId, watcherId, "member");
		watcherToken = await seedToken(workspaceId, watcherId);
	});

	async function createPage(body: Record<string, unknown>): Promise<string> {
		const res = await SELF.fetch("http://localhost/api/wiki", {
			method: "POST",
			headers: authHeaders(adminToken, slug),
			body: JSON.stringify(body),
		});
		expect(res.status).toBe(201);
		return ((await res.json()) as { id: string }).id;
	}

	async function watch(pageId: string): Promise<void> {
		const res = await SELF.fetch(`http://localhost/api/wiki/${pageId}/watch`, {
			method: "POST",
			headers: authHeaders(watcherToken, slug),
			body: JSON.stringify({}),
		});
		expect(res.status).toBeLessThan(300);
	}

	function adminCtx(): ServiceCtx {
		return { db: env.DB, kv: env.KV, r2: env.R2, workspaceId, userId: adminId, role: "admin" };
	}

	async function edit(pageId: string, content: string): Promise<void> {
		await updateWikiPage(adminCtx(), pageId, { content });
	}

	async function notificationCount(): Promise<number> {
		const row = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM wiki_notifications WHERE user_id = ? AND workspace_id = ?"
		)
			.bind(watcherId, workspaceId)
			.first<{ n: number }>();
		return row?.n ?? 0;
	}

	it("stops notifying a watcher once their group's project grant is revoked", async () => {
		const project = await seedProject(workspaceId);
		const { groupId } = await seedGroupGrant(workspaceId, watcherId, project.id, "viewer");
		const pageId = await createPage({ title: "Secret Plan", content: "v1", projectId: project.id });
		await watch(pageId);

		await edit(pageId, "v2");
		expect(await notificationCount()).toBe(1);

		await env.DB.prepare("DELETE FROM group_project_grants WHERE group_id = ? AND project_id = ?")
			.bind(groupId, project.id)
			.run();

		await edit(pageId, "v3");
		expect(await notificationCount()).toBe(1);
	});

	it("stops notifying a watcher removed from the workspace", async () => {
		const project = await seedProject(workspaceId);
		await seedGroupGrant(workspaceId, watcherId, project.id, "viewer");
		const pageId = await createPage({ title: "Handbook", content: "v1", projectId: project.id });
		await watch(pageId);

		await edit(pageId, "v2");
		expect(await notificationCount()).toBe(1);

		await env.DB.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
			.bind(workspaceId, watcherId)
			.run();

		await edit(pageId, "v3");
		expect(await notificationCount()).toBe(1);
	});

	it("still notifies a subtree watcher who keeps access", async () => {
		const project = await seedProject(workspaceId);
		await seedGroupGrant(workspaceId, watcherId, project.id, "viewer");
		const parentId = await createPage({ title: "Parent", content: "p", projectId: project.id });
		const res = await SELF.fetch(`http://localhost/api/wiki/${parentId}/watch`, {
			method: "POST",
			headers: authHeaders(watcherToken, slug),
			body: JSON.stringify({ subtree: true }),
		});
		expect(res.status).toBeLessThan(300);

		await createWikiPage(adminCtx(), {
			title: "Child",
			content: "c",
			parentId,
			projectId: project.id,
		});
		expect(await notificationCount()).toBe(1);
	});
});

describe("wiki watch and notification lists re-check project visibility (PROJ-1129)", () => {
	async function setup() {
		const fixture = await seedFixture({ role: "admin" });
		const workspaceId = fixture.workspace.id;
		const slug = fixture.workspace.slug;
		const watcher = await seedUser(`w-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, watcher.id, "member");
		const watcherToken = await seedToken(workspaceId, watcher.id);
		const project = await seedProject(workspaceId);
		const { groupId } = await seedGroupGrant(workspaceId, watcher.id, project.id, "viewer");
		const adminCtx: ServiceCtx = {
			db: env.DB,
			kv: env.KV,
			r2: env.R2,
			workspaceId,
			userId: fixture.user.id,
			role: "admin",
		};
		const page = await createWikiPage(adminCtx, {
			title: "Hidden Later",
			content: "v1",
			projectId: project.id,
		});
		const watchRes = await SELF.fetch(`http://localhost/api/wiki/${page.id}/watch`, {
			method: "POST",
			headers: authHeaders(watcherToken, slug),
			body: JSON.stringify({}),
		});
		expect(watchRes.status).toBeLessThan(300);
		await updateWikiPage(adminCtx, page.id, { content: "v2" });
		return { fixture, slug, watcherToken, project, groupId, pageId: page.id };
	}

	async function listIds(token: string, slug: string) {
		const w = await SELF.fetch("http://localhost/api/wiki/watches", {
			headers: authHeaders(token, slug),
		});
		const n = await SELF.fetch("http://localhost/api/wiki/notifications", {
			headers: authHeaders(token, slug),
		});
		expect(w.status).toBe(200);
		expect(n.status).toBe(200);
		const watches = (await w.json()) as Array<{ pageId: string }>;
		const notes = (await n.json()) as Array<{ pageId: string }>;
		return { watches: watches.map((r) => r.pageId), notes: notes.map((r) => r.pageId) };
	}

	it("hides the page from watches and notifications once the grant is removed", async () => {
		const { slug, watcherToken, groupId, project, pageId } = await setup();
		const before = await listIds(watcherToken, slug);
		expect(before.watches).toEqual([pageId]);
		expect(before.notes).toEqual([pageId]);

		await env.DB.prepare("DELETE FROM group_project_grants WHERE group_id = ? AND project_id = ?")
			.bind(groupId, project.id)
			.run();

		const after = await listIds(watcherToken, slug);
		expect(after.watches).toEqual([]);
		expect(after.notes).toEqual([]);
	});

	it("still shows an admin their own watch on a project page", async () => {
		const { fixture, slug, pageId } = await setup();
		const res = await SELF.fetch(`http://localhost/api/wiki/${pageId}/watch`, {
			method: "POST",
			headers: authHeaders(fixture.token, slug),
			body: JSON.stringify({}),
		});
		expect(res.status).toBeLessThan(300);
		const { watches } = await listIds(fixture.token, slug);
		expect(watches).toEqual([pageId]);
	});
});
