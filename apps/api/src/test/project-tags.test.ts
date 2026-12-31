import { env, SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	authHeaders,
	seedGroupGrant,
	seedMember,
	seedProject,
	seedToken,
	seedUser,
	seedWorkspace,
	toolError,
} from "./helpers";

type Principal = { token: string; userId: string };
type TagItem = { id: string; name: string; color: string; usageCount: number };
type TagRef = { id: string; name: string; color: string };
type IssueRow = { id: string; labels: string[]; tags: TagRef[] };
type Body = TagItem & {
	items: Array<IssueRow & TagItem>;
	results: Array<{ id?: string }>;
	labels: string[];
	tags: TagRef[];
};

const PALETTE = ["#e5484d", "#f76b15", "#ffb224", "#46a758", "#12a594", "#0090ff"];

describe("PROJ-1163: project tags", () => {
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	let owner: Principal;
	let wsAdmin: Principal;
	let projAdmin: Principal;
	let projMember: Principal;
	let projViewer: Principal;
	let noGrant: Principal;

	const prevApiMax = env.RATE_LIMIT_API_MAX;
	beforeAll(() => {
		env.RATE_LIMIT_API_MAX = "10000";
	});
	afterAll(() => {
		env.RATE_LIMIT_API_MAX = prevApiMax;
	});

	async function principal(wsId: string, role: string, grant?: string): Promise<Principal> {
		const user = await seedUser(`${role}-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(wsId, user.id, role);
		if (grant) await seedGroupGrant(wsId, user.id, projectId, grant);
		return { token: await seedToken(wsId, user.id), userId: user.id };
	}

	beforeEach(async () => {
		const ws = await seedWorkspace();
		slug = ws.slug;
		workspaceId = ws.id;
		projectId = (await seedProject(workspaceId, "TAGS")).id;
		owner = await principal(workspaceId, "owner");
		wsAdmin = await principal(workspaceId, "admin");
		projAdmin = await principal(workspaceId, "member", "admin");
		projMember = await principal(workspaceId, "member", "member");
		projViewer = await principal(workspaceId, "viewer", "viewer");
		noGrant = await principal(workspaceId, "member");
	});

	async function rest(
		who: Principal,
		method: string,
		path: string,
		body?: unknown,
		wsSlug = slug
	): Promise<{ status: number; body: Body }> {
		const res = await SELF.fetch(`http://localhost${path}`, {
			method,
			headers: authHeaders(who.token, wsSlug),
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		const text = await res.text();
		return { status: res.status, body: text ? JSON.parse(text) : undefined };
	}

	async function mcp(who: Principal, name: string, args: Record<string, unknown>) {
		const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: authHeaders(who.token, slug),
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name, arguments: args },
			}),
		});
		const json = await res.json();
		const err = toolError(json);
		const text = (json as { result?: { content?: Array<{ text?: string }> } }).result?.content?.[0]
			?.text;
		return {
			err,
			data: (text && !err ? JSON.parse(text) : undefined) as Body,
			json: json as { error?: unknown },
		};
	}

	const tagsPath = (project = projectId) => `/api/projects/${project}/tags`;

	async function createIssue(labels: unknown, title = "issue") {
		const res = await rest(owner, "POST", "/api/issues", { projectId, title, labels });
		expect(res.status).toBe(201);
		return { id: res.body.id };
	}

	async function getIssue(id: string) {
		const res = await rest(owner, "GET", `/api/issues/${id}`);
		expect(res.status).toBe(200);
		return res.body as {
			labels: string[];
			tags: Array<{ id: string; name: string; color: string }>;
		};
	}

	async function listTags(who: Principal = owner): Promise<TagItem[]> {
		const res = await rest(who, "GET", tagsPath());
		expect(res.status).toBe(200);
		return res.body.items;
	}

	async function tagCount(): Promise<number> {
		const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM project_tags WHERE project_id = ?")
			.bind(projectId)
			.first<{ n: number }>();
		return row?.n ?? 0;
	}

	describe("permissions", () => {
		it.each<[string, () => Principal, number, number]>([
			["owner", () => owner, 200, 201],
			["workspace admin", () => wsAdmin, 200, 201],
			["project admin grant", () => projAdmin, 200, 201],
			["project member grant", () => projMember, 200, 403],
			["project viewer grant", () => projViewer, 200, 403],
			["no grant", () => noGrant, 404, 404],
		])(
			"%s can list and create tags only as their role allows",
			async (label, who, listStatus, createStatus) => {
				expect((await rest(who(), "GET", tagsPath())).status).toBe(listStatus);
				const created = await rest(who(), "POST", tagsPath(), { name: `t-${label}` });
				expect(created.status).toBe(createStatus);
			}
		);

		it("only project admins can change or delete a tag, and it is hidden without a grant", async () => {
			const tag = (await rest(owner, "POST", tagsPath(), { name: "shared" })).body as TagItem;
			for (const [who, status] of [
				[projMember, 403],
				[projViewer, 403],
				[noGrant, 404],
			] as const) {
				expect((await rest(who, "PATCH", `${tagsPath()}/${tag.id}`, { name: "x" })).status).toBe(
					status
				);
				expect((await rest(who, "DELETE", `${tagsPath()}/${tag.id}`)).status).toBe(status);
			}
			expect(
				(await rest(projAdmin, "PATCH", `${tagsPath()}/${tag.id}`, { color: "#000000" })).status
			).toBe(200);
			expect((await rest(projAdmin, "DELETE", `${tagsPath()}/${tag.id}`)).status).toBe(200);
		});

		it("applies the same rules over MCP", async () => {
			expect(
				(await mcp(projMember, "create_project_tag", { projectId, name: "x" })).err?.code
			).toBe("forbidden");
			expect((await mcp(noGrant, "list_project_tags", { projectId })).err?.code).toBe("not_found");
			const created = await mcp(projAdmin, "create_project_tag", {
				projectId: "TAGS",
				name: "mcp",
			});
			expect(created.err).toBeUndefined();
			expect(created.data.name).toBe("mcp");
			const listed = await mcp(projViewer, "list_project_tags", { projectId });
			expect(listed.data.items.map((t: TagItem) => t.name)).toEqual(["mcp"]);
		});

		it("members can still create tags by labelling issues", async () => {
			const res = await rest(projMember, "POST", "/api/issues", {
				projectId,
				title: "by member",
				labels: ["member-made"],
			});
			expect(res.status).toBe(201);
			expect((await listTags()).map((t) => t.name)).toEqual(["member-made"]);
		});
	});

	describe("managing tags", () => {
		it("creates tags with palette colours, rejects duplicates ignoring case, and validates colour", async () => {
			const names = ["one", "two", "three"];
			for (const name of names) {
				expect((await rest(owner, "POST", tagsPath(), { name })).status).toBe(201);
			}
			const custom = await rest(owner, "POST", tagsPath("TAGS"), {
				name: "custom",
				color: "#123abc",
			});
			expect(custom.status).toBe(201);
			expect(custom.body).toMatchObject({ name: "custom", color: "#123abc", usageCount: 0 });

			const dup = await rest(owner, "POST", tagsPath(), { name: "ONE" });
			expect(dup.status).toBe(409);
			expect((await rest(owner, "POST", tagsPath(), { name: "bad", color: "red" })).status).toBe(
				400
			);
			expect((await rest(owner, "POST", tagsPath(), { name: "   " })).status).toBe(400);

			const tags = await listTags();
			expect(tags.map((t) => t.name)).toEqual(["custom", "one", "three", "two"]);
			const colorOf = (n: string) => tags.find((t) => t.name === n)?.color;
			expect([colorOf("one"), colorOf("two"), colorOf("three")]).toEqual(PALETTE.slice(0, 3));
		});

		it("lists usage counts", async () => {
			await createIssue(["bug", "ui"]);
			await createIssue(["bug"]);
			await rest(owner, "POST", tagsPath(), { name: "unused" });
			const tags = await listTags();
			expect(tags.map((t) => [t.name, t.usageCount])).toEqual([
				["bug", 2],
				["ui", 1],
				["unused", 0],
			]);
		});

		it("rename and recolour show on every issue that carries the tag", async () => {
			const a = await createIssue(["frontend"]);
			const b = await createIssue(["frontend", "api"]);
			const tag = (await listTags()).find((t) => t.name === "frontend") as TagItem;

			const renamed = await rest(owner, "PATCH", `${tagsPath()}/${tag.id}`, {
				name: "Web",
				color: "#111111",
			});
			expect(renamed.status).toBe(200);
			expect(renamed.body).toMatchObject({
				id: tag.id,
				name: "Web",
				color: "#111111",
				usageCount: 2,
			});

			expect((await getIssue(a.id)).labels).toEqual(["Web"]);
			expect((await getIssue(b.id)).labels).toEqual(["api", "Web"]);
			expect((await getIssue(b.id)).tags.find((t) => t.name === "Web")?.color).toBe("#111111");
			const filtered = await rest(owner, "GET", "/api/issues?labels=web");
			expect(filtered.body.items.map((i: { id: string }) => i.id).sort()).toEqual(
				[a.id, b.id].sort()
			);

			const caseOnly = await rest(owner, "PATCH", `${tagsPath()}/${tag.id}`, { name: "WEB" });
			expect(caseOnly.body).toMatchObject({ id: tag.id, name: "WEB" });
		});

		it("renaming onto another tag's name merges them", async () => {
			const onlyA = await createIssue(["frontend"]);
			const onlyB = await createIssue(["ui"]);
			const both = await createIssue(["frontend", "ui"]);
			const tags = await listTags();
			const frontend = tags.find((t) => t.name === "frontend") as TagItem;
			const ui = tags.find((t) => t.name === "ui") as TagItem;

			const merged = await rest(owner, "PATCH", `${tagsPath()}/${frontend.id}`, { name: "UI" });
			expect(merged.status).toBe(200);
			expect(merged.body).toMatchObject({
				id: ui.id,
				name: "UI",
				color: ui.color,
				usageCount: 3,
				mergedFrom: frontend.id,
			});
			expect((await listTags()).map((t) => [t.name, t.usageCount])).toEqual([["UI", 3]]);
			for (const issue of [onlyA, onlyB, both]) {
				expect((await getIssue(issue.id)).labels).toEqual(["UI"]);
			}
			expect(
				(await rest(owner, "PATCH", `${tagsPath()}/${frontend.id}`, { name: "x" })).status
			).toBe(404);
		});

		it("delete removes the tag from its issues and reports how many", async () => {
			const a = await createIssue(["doomed", "kept"]);
			const b = await createIssue(["doomed"]);
			const doomed = (await listTags()).find((t) => t.name === "doomed") as TagItem;
			const res = await rest(owner, "DELETE", `${tagsPath()}/${doomed.id}`);
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ ok: true, removedFromIssues: 2 });
			expect((await getIssue(a.id)).labels).toEqual(["kept"]);
			expect((await getIssue(b.id)).labels).toEqual([]);
			expect((await listTags()).map((t) => t.name)).toEqual(["kept"]);
			expect((await rest(owner, "DELETE", `${tagsPath()}/${doomed.id}`)).status).toBe(404);
		});
	});

	describe("issue labels resolve to tags", () => {
		it("auto-creates missing tags with palette colours and reuses existing ones ignoring case", async () => {
			const first = await createIssue(["Bug", "ui"]);
			const second = await createIssue(["bug", "BACKEND"]);
			expect((await getIssue(first.id)).labels).toEqual(["Bug", "ui"]);
			expect((await getIssue(second.id)).labels).toEqual(["BACKEND", "Bug"]);
			const tags = await listTags();
			expect(tags.map((t) => [t.name, t.color])).toEqual([
				["BACKEND", PALETTE[2]],
				["Bug", PALETTE[0]],
				["ui", PALETTE[1]],
			]);

			const updated = await rest(owner, "PATCH", `/api/issues/${first.id}`, {
				labels: ["UI", "new-one"],
			});
			expect(updated.status).toBe(200);
			expect((await getIssue(first.id)).labels).toEqual(["new-one", "ui"]);
			expect(await tagCount()).toBe(4);
		});

		it("an update that writes labels returns the issue's tags with ids and colours", async () => {
			const issue = await createIssue(["bug"]);
			const updated = await rest(owner, "PATCH", `/api/issues/${issue.id}`, {
				labels: ["BUG", "fresh"],
			});
			expect(updated.status).toBe(200);
			expect(updated.body.tags).toEqual((await getIssue(issue.id)).tags);
			const fresh = (await listTags()).find((t) => t.name === "fresh");
			expect(updated.body.tags).toContainEqual({
				id: fresh?.id,
				name: "fresh",
				color: fresh?.color,
			});

			const titleOnly = await rest(owner, "PATCH", `/api/issues/${issue.id}`, { title: "renamed" });
			expect(titleOnly.body.tags).toBeUndefined();
		});

		it("concurrent and batched creates of the same new tag end with one tag", async () => {
			const raced = await Promise.all(
				Array.from({ length: 5 }, (_, n) => createIssue([n % 2 ? "Race" : "race"], `race ${n}`))
			);
			const batch = await rest(owner, "POST", "/api/issues/bulk", {
				projectId,
				items: [
					{ title: "b1", labels: ["batch"] },
					{ title: "b2", labels: ["BATCH", "race"] },
					{ title: "b3", labels: ["Batch"] },
				],
			});
			expect(batch.status).toBe(200);
			expect(batch.body.results.every((r: { id?: string }) => r.id)).toBe(true);
			const tags = await listTags();
			expect(tags.map((t) => [t.name.toLowerCase(), t.usageCount])).toEqual([
				["batch", 3],
				["race", 6],
			]);
			for (const issue of raced) {
				expect((await getIssue(issue.id)).labels).toHaveLength(1);
			}
		});

		it("returns labels as an array and tags as {id, name, color} on REST and MCP full views", async () => {
			const issue = await createIssue(["bug"]);
			const restIssue = await getIssue(issue.id);
			expect(restIssue.labels).toEqual(["bug"]);
			expect(restIssue.tags).toEqual([{ id: expect.any(String), name: "bug", color: PALETTE[0] }]);

			const full = await mcp(owner, "get_issue", { id: issue.id });
			expect(full.data.labels).toEqual(["bug"]);
			expect(full.data.tags).toEqual(restIssue.tags);
			const summary = await mcp(owner, "get_issue", { id: issue.id, view: "summary" });
			expect(summary.data).not.toHaveProperty("tags");
			const plain = await createIssue([]);
			expect((await mcp(owner, "get_issue", { id: plain.id })).data).not.toHaveProperty("tags");

			const listed = await rest(owner, "GET", `/api/issues?projectId=${projectId}`);
			const row = listed.body.items.find((i: { id: string }) => i.id === issue.id);
			expect(row?.labels).toEqual(["bug"]);
			expect(row?.tags).toEqual(restIssue.tags);
		});

		it("PROJ-1109: a JSON-array string is parsed, and a label holding a JSON array is refused", async () => {
			const fromString = await createIssue('["import","found-by-agent"]');
			expect((await getIssue(fromString.id)).labels).toEqual(["found-by-agent", "import"]);

			const plain = await createIssue("single");
			expect((await getIssue(plain.id)).labels).toEqual(["single"]);

			const blanks = await createIssue(["  spaced  ", "", "   "]);
			expect((await getIssue(blanks.id)).labels).toEqual(["spaced"]);

			for (const labels of [['["import","found-by-agent"]'], '[1,"a"]', ["ok", '["x"]']]) {
				const res = await rest(owner, "POST", "/api/issues", { projectId, title: "bad", labels });
				expect(res.status, JSON.stringify(labels)).toBe(400);
			}
			const tooLong = await rest(owner, "POST", "/api/issues", {
				projectId,
				title: "bad",
				labels: ["x".repeat(51)],
			});
			expect(tooLong.status).toBe(400);

			const viaMcp = await mcp(owner, "update_issue", {
				id: plain.id,
				labels: '["flaky-test","ci"]',
			});
			expect(viaMcp.err).toBeUndefined();
			expect(viaMcp.json.error).toBeUndefined();
			expect((await getIssue(plain.id)).labels).toEqual(["ci", "flaky-test"]);

			const refused = await mcp(owner, "create_issue", {
				projectId,
				title: "bad",
				labels: ['["flaky-test"]'],
			});
			expect(refused.err?.code).toBe("validation");
			expect(await tagCount()).toBe(6);
		});
	});

	describe("workspace isolation", () => {
		it("a tag or project in another workspace can't be read, changed or matched", async () => {
			const tag = (await rest(owner, "POST", tagsPath(), { name: "secret" })).body as TagItem;
			const issue = await createIssue(["secret"]);

			const other = await seedWorkspace();
			const otherOwnerUser = await seedUser(`o-${crypto.randomUUID().slice(0, 8)}@example.com`);
			await seedMember(other.id, otherOwnerUser.id, "owner");
			const otherOwner = {
				token: await seedToken(other.id, otherOwnerUser.id),
				userId: otherOwnerUser.id,
			};
			const otherProject = await seedProject(other.id, "TAGS");

			expect((await rest(otherOwner, "GET", tagsPath(), undefined, other.slug)).status).toBe(404);
			expect(
				(
					await rest(
						otherOwner,
						"PATCH",
						`${tagsPath(otherProject.id)}/${tag.id}`,
						{ name: "x" },
						other.slug
					)
				).status
			).toBe(404);
			expect(
				(
					await rest(
						otherOwner,
						"DELETE",
						`${tagsPath(otherProject.id)}/${tag.id}`,
						undefined,
						other.slug
					)
				).status
			).toBe(404);
			expect(
				(await rest(otherOwner, "PATCH", `${tagsPath()}/${tag.id}`, { name: "x" }, other.slug))
					.status
			).toBe(404);

			const created = await rest(
				otherOwner,
				"POST",
				"/api/issues",
				{ projectId: otherProject.id, title: "theirs", labels: ["Secret"] },
				other.slug
			);
			expect(created.status).toBe(201);
			const theirs = await rest(
				otherOwner,
				"GET",
				"/api/issues?labels=secret",
				undefined,
				other.slug
			);
			expect(theirs.body.items.map((i: { id: string }) => i.id)).toEqual([created.body.id]);
			const ours = await rest(owner, "GET", "/api/issues?labels=secret");
			expect(ours.body.items.map((i: { id: string }) => i.id)).toEqual([issue.id]);
			expect((await listTags()).map((t) => [t.name, t.usageCount])).toEqual([["secret", 1]]);
		});
	});
});
