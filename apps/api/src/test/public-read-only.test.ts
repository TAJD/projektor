// PROJ-1210: the anonymous PUBLIC_READ_ONLY viewer can only read, on REST and MCP, whatever
// membership or grant rows exist for it.

import { env, SELF } from "cloudflare:test";
import type { HonoEnv } from "@projektor/types";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PUBLIC_VIEWER_READ_ONLY } from "../auth/public-viewer";
import { app } from "../index";
import { ALL_OPERATIONS } from "../openapi";
import { operationsRouter, toMcpTool } from "../operations/define";
import { workspaceOperations } from "../operations/workspaces";
import {
	effectiveProjectRole,
	hasProjectAccess,
	visibleProjectIds,
	visibleProjectPredicate,
	visibleProjectSqlFragment,
	writableProjectPredicate,
} from "../services/access";
import { getLinkPreview, getLinkPreviewImage } from "../services/link-previews";
import type { ServiceCtx } from "../services/types";
import {
	type JsonRpcResult,
	seedGroupGrant,
	seedIssue,
	seedMember,
	seedProject,
	seedToken,
	seedUser,
	seedWorkspace,
	toolError,
} from "./helpers";

const HOST = "http://localhost";
const FORBIDDEN = { error: PUBLIC_VIEWER_READ_ONLY };

// Hand-written routes that change something: every one must refuse the anonymous viewer.
const HAND_WRITTEN_WRITES = [
	"DELETE /api/issues/:id/share",
	"DELETE /api/wiki/:slug/share",
	"DELETE /api/workspaces/:slug/brand/logo",
	"DELETE /api/workspaces/:slug/connectors/:grantId",
	"DELETE /api/workspaces/:slug/tokens/:tokenId",
	"PATCH /api/workspaces/:slug/credential-limits",
	"POST /api/files",
	"POST /api/issues/:id/share",
	"POST /api/projects/:id/feedback/bulk-convert-to-issue",
	"POST /api/projects/:id/feedback/bulk-mark-reviewed",
	"POST /api/wiki/:slug/share",
	"POST /api/workspaces/:slug/brand/logo",
	"POST /api/workspaces/:slug/tokens",
];
const NOT_REFUSED: Record<string, string> = {
	"POST /api/feedback/submit": "authenticates with a feedback source token, not a user",
	"POST /api/projects/:id/view": "a no-op for the anonymous viewer (recordProjectView)",
};

let slug: string;
let workspaceId: string;
let viewerId: string;
let projectId: string;
let issueId: string;

// A fresh IP per request: anonymous traffic is rate limited by IP, and these tests send more
// than the low test limit.
let ip = 0;
const freshIp = () => ({ "CF-Connecting-IP": `10.12.${ip >> 8}.${ip++ & 255}` });

function anon(path: string, init: { method?: string; body?: unknown; headers?: HeadersInit } = {}) {
	return SELF.fetch(`${HOST}${path}`, {
		method: init.method ?? "GET",
		headers: {
			"X-Workspace-Slug": slug,
			"Content-Type": "application/json",
			...freshIp(),
			...init.headers,
		},
		...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
	});
}

async function anonTool(name: string, args: unknown) {
	const res = await SELF.fetch(`${HOST}/mcp/${workspaceId}`, {
		method: "POST",
		headers: { "Content-Type": "application/json", ...freshIp() },
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name, arguments: args },
		}),
	});
	expect(res.status).toBe(200);
	return (await res.json()) as JsonRpcResult<{ content: Array<{ text: string }> }>;
}

function publicCtx(role: ServiceCtx["role"] = "owner"): ServiceCtx {
	return {
		db: env.DB,
		kv: env.KV,
		r2: env.R2,
		workspaceId,
		userId: viewerId,
		role,
		authKind: "human",
		auth: { kind: "human", method: "public" },
	};
}

async function seedFor(role: "viewer" | "owner") {
	({ id: workspaceId, slug } = await seedWorkspace());
	const me = (await (await anon("/auth/me")).json()) as { user: { id: string } };
	viewerId = me.user.id;
	await seedMember(workspaceId, viewerId, role);
	({ id: projectId } = await seedProject(workspaceId, "PUB"));
	await seedGroupGrant(workspaceId, viewerId, projectId, "admin");
	const author = await seedUser(`author-${crypto.randomUUID().slice(0, 8)}@example.com`);
	({ id: issueId } = await seedIssue(workspaceId, projectId, author.id, { title: "Published" }));
}

beforeEach(() => {
	env.PUBLIC_READ_ONLY = "true";
});
afterEach(() => {
	env.PUBLIC_READ_ONLY = undefined;
	vi.restoreAllMocks();
});

describe.each(["viewer", "owner"] as const)("anonymous visitor whose row says %s", (role) => {
	beforeEach(() => seedFor(role));

	it("can't create a workspace, over REST or MCP", async () => {
		const body = { name: "Mine", slug: `mine-${crypto.randomUUID().slice(0, 8)}` };
		const res = await anon("/api/workspaces", { method: "POST", body });
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual(FORBIDDEN);

		expect(toolError(await anonTool("create_workspace", body))).toMatchObject({
			code: "forbidden",
			message: PUBLIC_VIEWER_READ_ONLY,
		});
		const row = await env.DB.prepare("SELECT id FROM workspaces WHERE slug = ?")
			.bind(body.slug)
			.first();
		expect(row).toBeNull();
	});

	it("can't write over REST", async () => {
		const writes: Array<[string, string, unknown]> = [
			["POST", "/api/projects", { name: "Nope", key: "NOPE" }],
			["POST", "/api/issues", { projectId, title: "Nope" }],
			["PATCH", `/api/issues/${issueId}`, { title: "Defaced" }],
			["DELETE", `/api/issues/${issueId}`, undefined],
			["POST", `/api/workspaces/${slug}/members`, { email: "x@example.com", role: "owner" }],
			["POST", `/api/issues/${issueId}/comments`, { body: "Defaced" }],
			[
				"POST",
				"/api/files/links",
				{ kind: "url", entityType: "issue", entityId: issueId, url: "https://example.com" },
			],
			["DELETE", "/api/files/some-id", undefined],
		];
		for (const [method, path, body] of writes) {
			const res = await anon(path, { method, body });
			expect(res.status, `${method} ${path}`).toBe(403);
			expect(await res.json(), `${method} ${path}`).toEqual(FORBIDDEN);
		}
	});

	it("can't write over MCP", async () => {
		const writes: Array<[string, unknown]> = [
			["create_project", { name: "Nope", key: "NOPE" }],
			["create_issue", { projectId, title: "Nope" }],
			["update_issue", { id: issueId, title: "Defaced" }],
			["delete_issue", { id: issueId }],
			["invite_member", { email: "x@example.com", role: "owner" }],
			["add_comment", { issueId, body: "Defaced" }],
			[
				"create_link_attachment",
				{ kind: "url", entityType: "issue", entityId: issueId, url: "https://example.com" },
			],
			["delete_attachment", { id: "some-id" }],
		];
		for (const [name, args] of writes) {
			expect(toolError(await anonTool(name, args)), name).toMatchObject({
				code: "forbidden",
				message: PUBLIC_VIEWER_READ_ONLY,
			});
		}
	});

	it("still reads published content, and only that", async () => {
		const { id: hiddenId } = await seedProject(workspaceId, "HID");

		const issue = await anon(`/api/issues/${issueId}`);
		expect(issue.status).toBe(200);
		expect(((await issue.json()) as { title: string }).title).toBe("Published");
		// What the quick switcher asks for.
		const { project_key, number } = (await (await anon(`/api/issues/${issueId}`)).json()) as {
			project_key: string;
			number: number;
		};
		for (const path of [
			`/api/issues/${project_key}-${number}`,
			"/api/issues/search?q=Publ&titlePrefix=true",
			"/api/wiki/search?q=Publ&titlePrefix=true",
		]) {
			expect((await anon(path)).status, path).toBe(200);
		}
		expect((await anon("/api/issues")).status).toBe(200);
		expect((await anon(`/api/projects/${projectId}`)).status).toBe(200);
		expect((await anon(`/api/projects/${hiddenId}`)).status).toBe(404);

		const viaMcp = await anonTool("get_issue", { id: issueId });
		expect(JSON.parse(viaMcp.result.content[0].text).title).toBe("Published");

		const workspace = await anon(`/api/workspaces/${slug}`);
		expect(((await workspace.json()) as { currentUserRole: string }).currentUserRole).toBe(
			"viewer"
		);
	});

	it("reads which published pages link to a page", async () => {
		const { id: hiddenId } = await seedProject(workspaceId, "HID");
		const author = await seedUser(`writer-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, author.id, "owner");
		const token = await seedToken(workspaceId, author.id);
		for (const [title, content, inProject] of [
			["Target", "x", projectId],
			["Published Source", "see [[Target]]", projectId],
			["Hidden Source", "see [[Target]]", hiddenId],
		]) {
			const made = await SELF.fetch(`${HOST}/api/wiki`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"X-Workspace-Slug": slug,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ title, content, projectId: inProject }),
			});
			expect(made.status).toBe(201);
		}

		const res = await anon("/api/wiki/target/backlinks");
		expect(res.status).toBe(200);
		const titles = ((await res.json()) as Array<{ title: string }>).map((b) => b.title);
		expect(titles).toEqual(["Published Source"]);
	});

	it("lists only published projects across workspaces, and reports the viewer role", async () => {
		await seedProject(workspaceId, "HID");

		const projects = (await (await anon("/api/projects")).json()) as Array<{ key: string }>;
		expect(projects.map((p) => p.key)).toEqual(["PUB"]);

		const me = (await (await anon("/auth/me")).json()) as {
			workspaces: Array<{ slug: string; role: string }>;
		};
		expect(me.workspaces.find((w) => w.slug === slug)?.role).toBe("viewer");
	});

	it("can open a project page, whose view ping stays a no-op", async () => {
		expect((await anon(`/api/projects/${projectId}/view`, { method: "POST" })).status).toBe(204);
		const views = await env.DB.prepare("SELECT COUNT(*) AS n FROM project_views WHERE user_id = ?")
			.bind(viewerId)
			.first<{ n: number }>();
		expect(views?.n).toBe(0);
	});
});

describe("every operation that isn't a read", () => {
	const writes = ALL_OPERATIONS.filter((op) => op.tier !== "read");
	beforeEach(() => seedFor("owner"));

	it("is refused by the MCP adapter before its input is checked", async () => {
		expect(writes.length).toBeGreaterThan(50);
		for (const op of writes) {
			await expect(toMcpTool(op).handler({}, publicCtx()), op.id).rejects.toThrow(
				PUBLIC_VIEWER_READ_ONLY
			);
		}
	});

	it("is refused by the REST adapter itself, without the auth middleware's help", async () => {
		const bare = new Hono<HonoEnv>();
		bare.use("*", async (c, next) => {
			c.set("user", { id: viewerId } as HonoEnv["Variables"]["user"]);
			c.set("workspace", { id: workspaceId, name: "W", slug });
			c.set("role", "owner");
			c.set("auth", { kind: "human", method: "public" });
			await next();
		});
		bare.route("/api", operationsRouter("/api", [...writes]));
		for (const op of writes) {
			const res = await bare.request(op.path.replace(/:\w+/g, "x"), { method: op.method }, env, {
				waitUntil() {},
				passThroughOnException() {},
				props: {},
			} as unknown as ExecutionContext);
			expect(res.status, op.id).toBe(403);
			expect(await res.json(), op.id).toEqual(FORBIDDEN);
		}
	});

	it("create_workspace also refuses the viewer in the operation itself", async () => {
		const op = workspaceOperations.find((o) => o.id === "create_workspace");
		await expect(op?.run(publicCtx(), { name: "Mine", slug: "mine" })).rejects.toThrow(
			PUBLIC_VIEWER_READ_ONLY
		);
	});
});

describe("hand-written routes", () => {
	beforeEach(() => seedFor("owner"));

	it("lists every one that changes something", () => {
		const generated = new Set(ALL_OPERATIONS.map((op) => `${op.method} ${op.path}`));
		const found = new Set(
			app.routes
				.filter((r) => r.path.startsWith("/api/") && !["GET", "OPTIONS", "ALL"].includes(r.method))
				.map((r) => `${r.method} ${r.path}`)
				.filter((r) => !generated.has(r))
		);
		expect([...found].sort()).toEqual([...HAND_WRITTEN_WRITES, ...Object.keys(NOT_REFUSED)].sort());
	});

	it.each(HAND_WRITTEN_WRITES)("%s is refused", async (route) => {
		const [method, path] = route.split(" ");
		const res = await anon(path.replace(":slug", slug).replace(/:\w+/g, issueId), { method });
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual(FORBIDDEN);
	});

	it.each([
		["PATCH", "/auth/me"],
		["POST", "/auth/tokens"],
		["DELETE", "/auth/tokens/some-id"],
		["GET", "/auth/tokens"],
		["GET", "/auth/admin/tokens"],
		["DELETE", "/auth/admin/tokens/some-id"],
		["POST", "/oauth/authorize"],
	])("%s %s, outside /api, is refused", async (method, path) => {
		expect((await anon(path, { method })).status).toBe(403);
	});

	it("refuses the realtime socket", async () => {
		for (const path of ["/api/realtime", `/api/workspaces/${slug}/realtime`]) {
			const res = await anon(path, { headers: { Upgrade: "websocket" } });
			expect(res.status, path).toBe(403);
			expect(await res.json(), path).toEqual(FORBIDDEN);
		}
	});
});

describe("link previews", () => {
	beforeEach(() => seedFor("owner"));

	it("refuses external links and images over REST and MCP", async () => {
		const url = "https://example.com/page";
		for (const path of ["/api/link-preview", "/api/link-preview/image"]) {
			const res = await anon(`${path}?url=${encodeURIComponent(url)}`);
			expect(res.status, path).toBe(403);
			expect(await res.json(), path).toEqual(FORBIDDEN);
		}
		expect(toolError(await anonTool("get_link_preview", { url }))).toMatchObject({
			code: "forbidden",
		});
	});

	it("makes no outbound fetch and no KV write for a refused link", async () => {
		const fetchImpl = vi.fn();
		const put = vi.spyOn(env.KV, "put");
		const input = { url: "https://example.com/page" };
		const deps = { fetch: fetchImpl as unknown as typeof fetch };
		await expect(getLinkPreview(publicCtx(), input, deps)).rejects.toThrow(PUBLIC_VIEWER_READ_ONLY);
		await expect(getLinkPreviewImage(publicCtx(), input, deps)).rejects.toThrow(
			PUBLIC_VIEWER_READ_ONLY
		);
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(put).not.toHaveBeenCalled();
	});

	it("still previews a link to a published issue", async () => {
		const url = `/issues/view?id=${issueId}`;
		const res = await anon(`/api/link-preview?url=${encodeURIComponent(url)}`);
		expect(res.status).toBe(200);
		expect(((await res.json()) as { title: string }).title).toBe("Published");
	});
});

describe("access.ts clamps the public caller before the owner/admin bypass", () => {
	it("gives an owner row no more than its viewer grants", async () => {
		await seedFor("owner");
		const { id: hiddenId } = await seedProject(workspaceId, "HID");
		const ctx = publicCtx("owner");
		expect(await effectiveProjectRole(ctx, projectId)).toBe("viewer");
		expect(await effectiveProjectRole(ctx, hiddenId)).toBeNull();
		expect(await hasProjectAccess(ctx, projectId, "read")).toBe(true);
		expect(await hasProjectAccess(ctx, projectId, "edit")).toBe(false);
		expect(await visibleProjectIds(ctx)).toEqual([projectId]);
		expect(visibleProjectPredicate(ctx, "p.id" as never)).toBeDefined();
		expect(writableProjectPredicate(ctx, "p.id" as never)).toBeDefined();
		expect(visibleProjectSqlFragment(ctx, "p.id")).not.toBeNull();

		const signedIn: ServiceCtx = { ...ctx, auth: { kind: "human", method: "access" } };
		expect(await effectiveProjectRole(signedIn, hiddenId)).toBe("owner");
	});
});
