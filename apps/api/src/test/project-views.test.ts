// PROJ-1197: recording project views, and the per-user "recent" project order.
import { env, SELF } from "cloudflare:test";
import type { Role } from "@projektor/types";
import { beforeEach, describe, expect, it } from "vitest";
import {
	deleteProject,
	listProjects,
	listProjectsAcrossWorkspaces,
	recordProjectView,
} from "../services/projects";
import type { ServiceCtx } from "../services/types";
import {
	authHeaders,
	seedGroupGrant,
	seedMember,
	seedToken,
	seedUser,
	seedWorkspace,
} from "./helpers";

function ctxFor(workspaceId: string, userId: string, role: Role = "owner"): ServiceCtx {
	return { db: env.DB, kv: env.KV, r2: env.R2, workspaceId, userId, role, authKind: "human" };
}

async function seedNamedProject(workspaceId: string, name: string) {
	const id = crypto.randomUUID();
	await env.DB.prepare(
		"INSERT INTO projects (id, workspace_id, name, key, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)"
	)
		.bind(id, workspaceId, name, name.toUpperCase())
		.run();
	return id;
}

async function seedPerson(workspaceId: string, role: Role = "owner") {
	const user = await seedUser(`u-${crypto.randomUUID()}@example.com`);
	await seedMember(workspaceId, user.id, role);
	return ctxFor(workspaceId, user.id, role);
}

async function setViewedAt(ctx: ServiceCtx, projectId: string, secondsAgo: number) {
	const at = Math.floor(Date.now() / 1000) - secondsAgo;
	await env.DB.prepare(
		`INSERT INTO project_views (user_id, project_id, workspace_id, viewed_at) VALUES (?, ?, ?, ?)
		 ON CONFLICT DO UPDATE SET viewed_at = excluded.viewed_at`
	)
		.bind(ctx.userId, projectId, ctx.workspaceId, at)
		.run();
	return at;
}

async function viewedAt(ctx: ServiceCtx, projectId: string) {
	const row = await env.DB.prepare(
		"SELECT viewed_at FROM project_views WHERE user_id = ? AND project_id = ?"
	)
		.bind(ctx.userId, projectId)
		.first<{ viewed_at: number }>();
	return row?.viewed_at ?? null;
}

async function names(p: Promise<unknown>) {
	return ((await p) as Array<{ name: string }>).map((r) => r.name);
}

const listRecent = (ctx: ServiceCtx) => names(listProjects(ctx, { orderBy: "recent" }));
const listRecentAcross = (ctx: ServiceCtx, workspaceId?: string) =>
	names(listProjectsAcrossWorkspaces(ctx.userId, env.DB, false, workspaceId, "recent"));

let ws: { id: string; slug: string };
let owner: ServiceCtx;
let alpha: string;
let bravo: string;
let delta: string;

beforeEach(async () => {
	ws = await seedWorkspace();
	owner = await seedPerson(ws.id);
	delta = await seedNamedProject(ws.id, "Delta");
	bravo = await seedNamedProject(ws.id, "Bravo");
	alpha = await seedNamedProject(ws.id, "Alpha");
	await seedNamedProject(ws.id, "Charlie");
});

describe("orderBy recent", () => {
	it("lists viewed projects newest first, then the rest by name, on both lists", async () => {
		await setViewedAt(owner, bravo, 60);
		await setViewedAt(owner, delta, 10);
		const expected = ["Delta", "Bravo", "Alpha", "Charlie"];
		expect(await listRecent(owner)).toEqual(expected);
		expect(await listRecentAcross(owner)).toEqual(expected);
	});

	it("keeps name order by default, also after a recent read of the shared cached list", async () => {
		await setViewedAt(owner, delta, 10);
		await listRecent(owner);
		const byName = ["Alpha", "Bravo", "Charlie", "Delta"];
		expect(await names(listProjects(owner))).toEqual(byName);
		expect(await names(listProjectsAcrossWorkspaces(owner.userId, env.DB))).toEqual(byName);
	});

	it("breaks ties by name on both lists", async () => {
		const at = await setViewedAt(owner, delta, 10);
		await setViewedAt(owner, bravo, 10);
		await env.DB.prepare("UPDATE project_views SET viewed_at = ? WHERE user_id = ?")
			.bind(at, owner.userId)
			.run();
		const expected = ["Bravo", "Delta", "Alpha", "Charlie"];
		expect(await listRecent(owner)).toEqual(expected);
		expect(await listRecentAcross(owner)).toEqual(expected);
	});

	it("is per user", async () => {
		const other = await seedPerson(ws.id);
		await setViewedAt(owner, delta, 10);
		await setViewedAt(other, bravo, 5);
		expect(await listRecent(owner)).toEqual(["Delta", "Alpha", "Bravo", "Charlie"]);
		expect(await listRecentAcross(owner)).toEqual(["Delta", "Alpha", "Bravo", "Charlie"]);
		expect(await listRecent(other)).toEqual(["Bravo", "Alpha", "Charlie", "Delta"]);
	});

	it("applies with writable and includeArchived too", async () => {
		await setViewedAt(owner, delta, 10);
		for (const opts of [{ writable: true }, { includeArchived: true }]) {
			expect(await names(listProjects(owner, { ...opts, orderBy: "recent" }))).toEqual([
				"Delta",
				"Alpha",
				"Bravo",
				"Charlie",
			]);
		}
	});

	it("never lists a viewed project whose grant is gone, or one from another workspace", async () => {
		const member = await seedPerson(ws.id, "member");
		await seedGroupGrant(ws.id, member.userId, alpha, "viewer");
		await setViewedAt(member, delta, 5);
		expect(await listRecent(member)).toEqual(["Alpha"]);
		expect(await listRecentAcross(member)).toEqual(["Alpha"]);

		const ws2 = await seedWorkspace();
		await seedMember(ws2.id, owner.userId, "owner");
		const elsewhere = ctxFor(ws2.id, owner.userId);
		await setViewedAt(elsewhere, await seedNamedProject(ws2.id, "Zulu"), 1);
		expect(await listRecent(owner)).not.toContain("Zulu");
		expect(await listRecentAcross(owner, ws.id)).not.toContain("Zulu");
		expect(await listRecentAcross(owner)).toEqual(["Zulu", "Alpha", "Bravo", "Charlie", "Delta"]);
	});
});

describe("recordProjectView", () => {
	it("skips the write while the stored view is under five minutes old", async () => {
		const recent = await setViewedAt(owner, alpha, 200);
		await recordProjectView(owner, alpha);
		expect(await viewedAt(owner, alpha)).toBe(recent);

		const stale = await setViewedAt(owner, alpha, 301);
		await recordProjectView(owner, alpha);
		expect(await viewedAt(owner, alpha)).toBeGreaterThanOrEqual(stale + 301);
	});

	it("puts a project first again when the user switches back to it inside five minutes", async () => {
		await setViewedAt(owner, alpha, 270);
		await setViewedAt(owner, bravo, 30);
		await recordProjectView(owner, alpha);
		expect(await listRecent(owner)).toEqual(["Alpha", "Bravo", "Charlie", "Delta"]);
	});

	it("keeps the throttle when only another workspace has a newer view", async () => {
		const ws2 = await seedWorkspace();
		await seedMember(ws2.id, owner.userId, "owner");
		const zulu = await seedNamedProject(ws2.id, "Zulu");
		const stored = await setViewedAt(owner, alpha, 200);
		await setViewedAt(ctxFor(ws2.id, owner.userId), zulu, 10);
		await recordProjectView(owner, alpha);
		expect(await viewedAt(owner, alpha)).toBe(stored);
	});

	it("404s for a project in another workspace or without a grant, and stores nothing", async () => {
		const ws2 = await seedWorkspace();
		const foreign = await seedNamedProject(ws2.id, "Foreign");
		await expect(recordProjectView(owner, foreign)).rejects.toThrow("Project not found");
		expect(await viewedAt(owner, foreign)).toBeNull();

		const member = await seedPerson(ws.id, "member");
		await expect(recordProjectView(member, alpha)).rejects.toThrow("Project not found");
		expect(await viewedAt(member, alpha)).toBeNull();
	});

	it("records a workspace viewer's views but not the shared public viewer's", async () => {
		const viewer = await seedPerson(ws.id, "viewer");
		await seedGroupGrant(ws.id, viewer.userId, alpha, "viewer");
		await recordProjectView({ ...viewer, auth: { kind: "human", method: "public" } }, alpha);
		expect(await viewedAt(viewer, alpha)).toBeNull();
		await recordProjectView(viewer, alpha);
		expect(await viewedAt(viewer, alpha)).not.toBeNull();
	});

	it("goes away with the project", async () => {
		await recordProjectView(owner, alpha);
		await recordProjectView(owner, bravo);
		await deleteProject(owner, alpha);
		expect(await viewedAt(owner, alpha)).toBeNull();
		expect(await viewedAt(owner, bravo)).not.toBeNull();
	});
});

describe("REST and MCP", () => {
	it("POST /view reorders every list for that user", async () => {
		const { email } = (await env.DB.prepare("SELECT email FROM users WHERE id = ?")
			.bind(owner.userId)
			.first<{ email: string }>()) as { email: string };
		// The dev bypass (DEV_USER_EMAIL, no Authorization header) is the human session here.
		const prev = env.DEV_USER_EMAIL;
		env.DEV_USER_EMAIL = email;
		try {
			const viewed = await SELF.fetch(`http://localhost/api/projects/${delta}/view`, {
				method: "POST",
				headers: { "X-Workspace-Slug": ws.slug },
			});
			expect(viewed.status).toBe(204);
		} finally {
			env.DEV_USER_EMAIL = prev;
		}

		const headers = authHeaders(await seedToken(ws.id, owner.userId), ws.slug);
		const get = async (path: string) =>
			names((await SELF.fetch(`http://localhost${path}`, { headers })).json());
		const expected = ["Delta", "Alpha", "Bravo", "Charlie"];
		expect(await get("/api/projects?orderBy=recent")).toEqual(expected);
		expect(await get(`/api/workspaces/${ws.slug}/projects?orderBy=recent`)).toEqual(expected);

		const mcp = await SELF.fetch(`http://localhost/mcp/${ws.id}`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "list_projects", arguments: { orderBy: "recent" } },
			}),
		});
		const { result } = (await mcp.json()) as { result: { content: Array<{ text: string }> } };
		expect(await names(Promise.resolve(JSON.parse(result.content[0].text)))).toEqual(expected);
	});

	it("POST /view with an API token records nothing", async () => {
		const res = await SELF.fetch(`http://localhost/api/projects/${delta}/view`, {
			method: "POST",
			headers: authHeaders(await seedToken(ws.id, owner.userId), ws.slug),
		});
		expect(res.status).toBe(204);
		expect(await viewedAt(owner, delta)).toBeNull();
	});

	it("rejects an unknown orderBy on both REST lists", async () => {
		const headers = authHeaders(await seedToken(ws.id, owner.userId), ws.slug);
		for (const path of ["/api/projects", `/api/workspaces/${ws.slug}/projects`]) {
			const res = await SELF.fetch(`http://localhost${path}?orderBy=popular`, { headers });
			expect(res.status).toBe(400);
			expect(await res.json()).toMatchObject({
				error: { fieldErrors: { orderBy: expect.any(Array) } },
			});
		}
	});
});
