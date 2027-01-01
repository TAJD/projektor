import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { issuesTools } from "../mcp/issues";
import { ListIssuesSchema } from "../schemas/issues";
import {
	authHeaders,
	seedCustomFieldDef,
	seedCustomFieldValue,
	seedFixture,
	seedGroupGrant,
	seedIssue,
	seedIssues,
	seedMember,
	seedProject,
	seedProjectFixture,
	seedTaskStatus,
	seedTaskType,
	seedUser,
	seedWorkspaceRoles,
	toolError,
} from "./helpers";
import { resetRateLimits } from "./rate-limit-reset";

async function callMcpTool(
	workspaceId: string,
	token: string,
	slug: string,
	params: unknown
): Promise<{
	result?: { content: Array<{ text: string }> };
	error?: { code?: number; message: string };
}> {
	const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers: { ...authHeaders(token, slug), "Content-Type": "application/json" },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }),
	});
	return res.json();
}

async function seedOwnerProjectFixture(): Promise<{
	token: string;
	slug: string;
	workspaceId: string;
	projectId: string;
}> {
	const fixture = await seedFixture({ role: "owner" });
	const project = await seedProject(fixture.workspace.id);
	return {
		token: fixture.token,
		slug: fixture.workspace.slug,
		workspaceId: fixture.workspace.id,
		projectId: project.id,
	};
}

describe("Issues API", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	let userId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture({ role: "owner" }));
	});

	type IssuesPage = {
		items: Array<Record<string, unknown>>;
		nextCursor: number | null;
		total: number;
	};

	async function listIssues(url = "http://localhost/api/issues") {
		const res = await SELF.fetch(url, { headers: authHeaders(token, slug) });
		return { res, page: (await res.json()) as IssuesPage };
	}

	it("GET /api/issues returns empty list initially", async () => {
		const { res, page } = await listIssues();
		expect(res.status).toBe(200);
		expect(Array.isArray(page.items)).toBe(true);
		expect(page.items).toHaveLength(0);
		expect(page.nextCursor).toBeNull();
	});

	it("POST /api/issues creates an issue", async () => {
		const res = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "First issue", priority: "high" }),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as { id: string };
		expect(body.id).toBeTruthy();
	});

	// PROJ-396: author_kind is stamped from the authenticated principal type, not a
	// caller-supplied field — same convention as issue_comments.author_kind (PROJ-328).
	// Tests authenticate over Bearer tokens (see authHeaders), same as agents.
	it("stamps author_kind from the auth transport, not a caller-supplied field", async () => {
		const res = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Author kind test" }),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as { id: string };

		const row = await env.DB.prepare("SELECT author_kind FROM issues WHERE id = ?")
			.bind(body.id)
			.first<{ author_kind: string | null }>();
		expect(row?.author_kind).toBe("agent");
	});

	it("PROJ-712: rejects an unrecognized field (e.g. a spoofed authorKind) instead of silently ignoring it", async () => {
		const res = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Author kind test", authorKind: "human" }),
		});
		expect(res.status).toBe(400);
	});

	it("POST then GET returns the created issue", async () => {
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Visible issue" }),
		});

		const { page } = await listIssues();
		expect(page.items).toHaveLength(1);
		expect(page.items[0].title).toBe("Visible issue");
	});

	it("exposes a resolvable url on list items and single-issue fetches (PROJ-307)", async () => {
		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Wiki full-text search" }),
		});
		const created = (await createRes.json()) as { id: string; number: number };

		const { page } = await listIssues();
		expect(page.items[0].url).toBe(`/projects/PROJ/issues/${created.number}/wiki-full-text-search`);

		const getRes = await SELF.fetch(`http://localhost/api/issues/${created.id}`, {
			headers: authHeaders(token, slug),
		});
		const fetched = (await getRes.json()) as { url: string };
		expect(fetched.url).toBe(`/projects/PROJ/issues/${created.number}/wiki-full-text-search`);
	});

	it("auto-increments issue number per project", async () => {
		for (const title of ["Issue A", "Issue B", "Issue C"]) {
			await SELF.fetch("http://localhost/api/issues", {
				method: "POST",
				headers: authHeaders(token, slug),
				body: JSON.stringify({ projectId, title }),
			});
		}
		const { page } = await listIssues();
		const numbers = (page.items as Array<{ number: number }>)
			.map((i) => i.number)
			.sort((a, b) => a - b);
		expect(numbers).toEqual([1, 2, 3]);
	});

	it("concurrent creates in the same project receive distinct issue numbers", async () => {
		const [res1, res2] = await Promise.all([
			SELF.fetch("http://localhost/api/issues", {
				method: "POST",
				headers: authHeaders(token, slug),
				body: JSON.stringify({ projectId, title: "Concurrent A" }),
			}),
			SELF.fetch("http://localhost/api/issues", {
				method: "POST",
				headers: authHeaders(token, slug),
				body: JSON.stringify({ projectId, title: "Concurrent B" }),
			}),
		]);
		expect(res1.status).toBe(201);
		expect(res2.status).toBe(201);
		const { number: n1 } = (await res1.json()) as { number: number };
		const { number: n2 } = (await res2.json()) as { number: number };
		expect(n1).not.toBe(n2);
	});

	it("PATCH /api/issues/:id updates status", async () => {
		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "To update" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		const patchRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ status: "in_progress" }),
		});
		expect(patchRes.status).toBe(200);

		const getRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as { status: string };
		expect(issue.status).toBe("in_progress");
	});

	it("DELETE /api/issues/:id removes the issue", async () => {
		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "To delete" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "DELETE",
			headers: authHeaders(token, slug),
		});

		const getRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		expect(getRes.status).toBe(404);
	});

	it("filters issues by status", async () => {
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Backlog item" }),
		});
		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "In progress item" }),
		});
		const { id } = (await createRes.json()) as { id: string };
		await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ status: "in_progress" }),
		});

		const { page } = await listIssues("http://localhost/api/issues?status=in_progress");
		expect(page.items).toHaveLength(1);
		expect((page.items[0] as { title: string }).title).toBe("In progress item");
	});

	it("rejects requests from non-members", async () => {
		const other = await seedFixture();
		const res = await SELF.fetch("http://localhost/api/issues", {
			headers: authHeaders(other.token, slug),
		});
		expect(res.status).toBe(403);
	});

	it("POST with assigneeId and labels persists them", async () => {
		const assignee = await seedUser("assignee@example.com");
		await seedMember(workspaceId, assignee.id);

		const res = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({
				projectId,
				title: "Assigned",
				assigneeId: assignee.id,
				labels: ["bug", "urgent"],
			}),
		});
		expect(res.status).toBe(201);
		const { id } = (await res.json()) as { id: string };

		const getRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as { assignee_id: string; labels: string[] };
		expect(issue.assignee_id).toBe(assignee.id);
		expect(issue.labels).toEqual(["bug", "urgent"]);
	});

	it("PATCH with assigneeId (camelCase) updates the assignee", async () => {
		const assignee = await seedUser("patch-assignee@example.com");
		await seedMember(workspaceId, assignee.id);

		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Unassigned" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		const patchRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ assigneeId: assignee.id }),
		});
		expect(patchRes.status).toBe(200);

		const getRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as { assignee_id: string };
		expect(issue.assignee_id).toBe(assignee.id);
	});

	it("PATCH with labels updates labels", async () => {
		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Label test", labels: ["old"] }),
		});
		const { id } = (await createRes.json()) as { id: string };

		await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ labels: ["new", "tag"] }),
		});

		const getRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as { labels: string[] };
		expect(issue.labels).toEqual(["new", "tag"]);
	});

	it("filters issues by assignee", async () => {
		const assignee = await seedUser("filter-assignee@example.com");
		await seedMember(workspaceId, assignee.id);

		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Unassigned issue" }),
		});
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Assigned issue", assigneeId: assignee.id }),
		});

		const { page } = await listIssues(`http://localhost/api/issues?assignee=${assignee.id}`);
		expect(page.items).toHaveLength(1);
		expect((page.items[0] as { title: string }).title).toBe("Assigned issue");
	});

	it("cursor pagination returns next page", async () => {
		// Seed with explicit distinct timestamps so cursor (created_at <) math works correctly
		const base = 1_700_000_000;
		await seedIssue(workspaceId, projectId, userId, { title: "Issue 1", createdAt: base + 100 });
		await seedIssue(workspaceId, projectId, userId, { title: "Issue 2", createdAt: base + 200 });
		await seedIssue(workspaceId, projectId, userId, { title: "Issue 3", createdAt: base + 300 });

		const { page: first } = await listIssues("http://localhost/api/issues?limit=2");
		expect(first.items).toHaveLength(2);
		expect(first.nextCursor).not.toBeNull();

		const { page: second } = await listIssues(
			`http://localhost/api/issues?limit=2&cursor=${first.nextCursor}`
		);
		expect(second.items).toHaveLength(1);
		expect(second.nextCursor).toBeNull();
	});

	it("defaults to 30 rows per page when no limit is given (PROJ-201)", async () => {
		const base = 1_700_000_000;
		await seedIssues(
			workspaceId,
			projectId,
			userId,
			Array.from({ length: 35 }, (_, i) => ({ title: `Issue ${i}`, createdAt: base + i }))
		);

		// No explicit limit → the service default (30) applies, with a cursor for the rest.
		const { page: first } = await listIssues("http://localhost/api/issues");
		expect(first.items).toHaveLength(30);
		expect(first.nextCursor).not.toBeNull();

		const { page: second } = await listIssues(
			`http://localhost/api/issues?cursor=${first.nextCursor}`
		);
		expect(second.items).toHaveLength(5);
		expect(second.nextCursor).toBeNull();
	});

	it("reports the real total match count, not just the loaded page size (PROJ-303)", async () => {
		const base = 1_700_000_000;
		await seedIssues(
			workspaceId,
			projectId,
			userId,
			Array.from({ length: 35 }, (_, i) => ({ title: `Issue ${i}`, createdAt: base + i }))
		);

		// The first page only loads 30 rows, but `total` must reflect all 35 matches —
		// this is what the frontend header count relies on instead of items.length.
		const { page: first } = await listIssues("http://localhost/api/issues");
		expect(first.items).toHaveLength(30);
		expect(first.total).toBe(35);

		// PROJ-857: later pages skip the COUNT(*) — the client keeps the first page's total.
		const { page: second } = await listIssues(
			`http://localhost/api/issues?cursor=${first.nextCursor}`
		);
		expect(second.total).toBeNull();
		expect(second.items).toHaveLength(5);
	});

	it("projectId filter scopes results to that project only", async () => {
		const otherProject = await seedProject(workspaceId, "OTH");
		await seedIssue(workspaceId, projectId, userId, { title: "Project A issue" });
		await seedIssue(workspaceId, otherProject.id, userId, { title: "Project B issue" });

		const { page } = await listIssues(`http://localhost/api/issues?project=${projectId}`);
		expect(page.items).toHaveLength(1);
		expect((page.items[0] as { title: string }).title).toBe("Project A issue");
	});

	it("projectId filter returns all project issues up to limit, not just newest workspace-wide", async () => {
		// Seed a second project with many newer issues so workspace-wide listing would return them first
		const newerProject = await seedProject(workspaceId, "NEW");
		const base = Math.floor(Date.now() / 1000);
		await seedIssues(
			workspaceId,
			newerProject.id,
			userId,
			Array.from({ length: 55 }, (_, i) => ({
				title: `Newer issue ${i}`,
				createdAt: base + i + 1,
			}))
		);
		// Seed issues in projectId with older timestamps — would be cut off by workspace-wide limit=50
		await seedIssues(
			workspaceId,
			projectId,
			userId,
			Array.from({ length: 10 }, (_, i) => ({
				title: `Older issue ${i}`,
				createdAt: base - 1000 + i,
			}))
		);

		// Without projectId: only newest 50 come back — all from newerProject
		const { page: all } = await listIssues("http://localhost/api/issues?limit=50");
		const allTitles = all.items.map((i) => (i as { title: string }).title);
		expect(allTitles.some((t) => t.startsWith("Older issue"))).toBe(false);

		// With projectId: all 10 project-scoped issues come back regardless of workspace age
		const { page: scoped } = await listIssues(
			`http://localhost/api/issues?project=${projectId}&limit=100`
		);
		expect(scoped.items).toHaveLength(10);
		expect(
			scoped.items.every((i) => (i as { title: string }).title.startsWith("Older issue"))
		).toBe(true);
	});

	it("GET /api/issues/:id returns 404 for unknown id", async () => {
		const res = await SELF.fetch(`http://localhost/api/issues/${crypto.randomUUID()}`, {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(404);
	});

	it("GET /api/issues/KEY-NUMBER looks up by ref", async () => {
		// beforeEach seeds a project with key='PROJ'; first issue in it is PROJ-1
		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Ref issue" }),
		});
		expect(createRes.status).toBe(201);

		const getRes = await SELF.fetch("http://localhost/api/issues/PROJ-1", {
			headers: authHeaders(token, slug),
		});
		expect(getRes.status).toBe(200);
		const issue = (await getRes.json()) as { title: string; project_key: string };
		expect(issue.title).toBe("Ref issue");
		expect(issue.project_key).toBe("PROJ");
	});

	it("GET /api/issues/KEY-NUMBER resolves for a project key containing digits (PROJ-440)", async () => {
		const digitProject = await seedProject(workspaceId, "WEB2");
		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId: digitProject.id, title: "Digit-key ref issue" }),
		});
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as { id: string; number: number };

		const getRes = await SELF.fetch(`http://localhost/api/issues/WEB2-${created.number}`, {
			headers: authHeaders(token, slug),
		});
		expect(getRes.status).toBe(200);
		const issue = (await getRes.json()) as { title: string; project_key: string };
		expect(issue.title).toBe("Digit-key ref issue");
		expect(issue.project_key).toBe("WEB2");

		const commentsRes = await SELF.fetch(
			`http://localhost/api/issues/WEB2-${created.number}/comments`,
			{ headers: authHeaders(token, slug) }
		);
		expect(commentsRes.status).toBe(200);

		const linksRes = await SELF.fetch(`http://localhost/api/issues/WEB2-${created.number}/links`, {
			headers: authHeaders(token, slug),
		});
		expect(linksRes.status).toBe(200);
	});

	it("GET /api/issues/:ref with an absurdly long number is a 404, not a 500 (PROJ-440)", async () => {
		const res = await SELF.fetch(`http://localhost/api/issues/PROJ-${"9".repeat(400)}`, {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(404);
	});

	it("GET /api/issues/:id includes project_key (PROJ-226 tab title regression)", async () => {
		const created = await seedIssue(workspaceId, projectId, userId, { title: "By id" });

		const getRes = await SELF.fetch(`http://localhost/api/issues/${created.id}`, {
			headers: authHeaders(token, slug),
		});
		expect(getRes.status).toBe(200);
		const issue = (await getRes.json()) as { project_key: string };
		expect(issue.project_key).toBe("PROJ");
	});

	it("GET /api/issues/search finds issues by title keyword", async () => {
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({
				projectId,
				title: "Authentication bug",
				body: "Login fails on Safari",
			}),
		});
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({
				projectId,
				title: "Performance regression",
				body: "Slow query on dashboard",
			}),
		});

		const res = await SELF.fetch("http://localhost/api/issues/search?q=Authentication", {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(200);
		const results = (await res.json()) as Array<{ title: string }>;
		expect(results).toHaveLength(1);
		expect(results[0].title).toBe("Authentication bug");
	});

	it("GET /api/issues/search finds issues by body keyword", async () => {
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Some issue", body: "Contains wrangler reference" }),
		});
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Other issue", body: "Unrelated content" }),
		});

		const res = await SELF.fetch("http://localhost/api/issues/search?q=wrangler", {
			headers: authHeaders(token, slug),
		});
		const results = (await res.json()) as Array<{ title: string }>;
		expect(results).toHaveLength(1);
		expect(results[0].title).toBe("Some issue");
	});

	it("GET /api/issues/search respects workspace scoping", async () => {
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Workspace A issue", body: "unique-sentinel" }),
		});

		const other = await seedFixture();
		const otherProject = await seedProject(other.workspace.id, "OTH");
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(other.token, other.workspace.slug),
			body: JSON.stringify({
				projectId: otherProject.id,
				title: "Workspace B issue",
				body: "unique-sentinel",
			}),
		});

		const res = await SELF.fetch("http://localhost/api/issues/search?q=unique-sentinel", {
			headers: authHeaders(token, slug),
		});
		const results = (await res.json()) as Array<{ title: string }>;
		expect(results).toHaveLength(1);
		expect(results[0].title).toBe("Workspace A issue");
	});

	it("GET /api/issues/search with projectId filters to that project", async () => {
		const otherProject = await seedProject(workspaceId, "SEC");
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Alpha project issue", body: "shared-term" }),
		});
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({
				projectId: otherProject.id,
				title: "Beta project issue",
				body: "shared-term",
			}),
		});

		const res = await SELF.fetch(
			`http://localhost/api/issues/search?q=shared-term&projectId=${projectId}`,
			{
				headers: authHeaders(token, slug),
			}
		);
		const results = (await res.json()) as Array<{ title: string }>;
		expect(results).toHaveLength(1);
		expect(results[0].title).toBe("Alpha project issue");
	});

	it("MCP search_issues with projectId (UUID or key) scopes results instead of emptying them (PROJ-584)", async () => {
		const prevApiMax = env.RATE_LIMIT_API_MAX;
		env.RATE_LIMIT_API_MAX = "1000";
		onTestFinished(() => {
			env.RATE_LIMIT_API_MAX = prevApiMax;
		});
		const other = await seedProject(workspaceId, "SEC");
		for (const [pid, title] of [
			[projectId, "Alpha project issue"],
			[other.id, "Beta project issue"],
		]) {
			await SELF.fetch("http://localhost/api/issues", {
				method: "POST",
				headers: authHeaders(token, slug),
				body: JSON.stringify({ projectId: pid, title, body: "shared-term" }),
			});
		}

		const search = async (args: Record<string, unknown>) => {
			const res = await callMcpTool(workspaceId, token, slug, {
				name: "search_issues",
				arguments: { query: "shared-term", ...args },
			});
			expect(res.error).toBeUndefined();
			const body = JSON.parse(res.result!.content[0].text) as { items: Array<{ title: string }> };
			return body.items.map((i) => i.title).sort();
		};

		expect(await search({})).toEqual(["Alpha project issue", "Beta project issue"]);
		expect(await search({ projectId })).toEqual(["Alpha project issue"]);
		expect(await search({ projectId: "PROJ" })).toEqual(["Alpha project issue"]);
		expect(await search({ projectId: other.id })).toEqual(["Beta project issue"]);
		expect(await search({ projectId: "SEC" })).toEqual(["Beta project issue"]);
	});

	it("GET /api/issues/search returns project fields in results", async () => {
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Field check issue" }),
		});

		const res = await SELF.fetch("http://localhost/api/issues/search?q=Field+check", {
			headers: authHeaders(token, slug),
		});
		const results = (await res.json()) as Array<{
			id: string;
			number: number;
			title: string;
			status: string;
			priority: string;
			project_key: string;
		}>;
		expect(results).toHaveLength(1);
		expect(results[0].project_key).toBe("PROJ");
		expect(results[0].status).toBeDefined();
		expect(results[0].priority).toBeDefined();
		expect(results[0].number).toBeDefined();
	});

	it("GET /api/issues/search returns 400 when query is missing", async () => {
		const res = await SELF.fetch("http://localhost/api/issues/search", {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(400);
	});

	it("GET /api/issues/search ranks by bm25 (title+body match scores higher than body-only)", async () => {
		// Issue with the term in both title AND body — higher bm25 score
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({
				projectId,
				title: "Authentication bug",
				body: "authentication flow is broken",
			}),
		});
		// Issue with the term only in body — lower bm25 score
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({
				projectId,
				title: "Performance regression",
				body: "unrelated to authentication",
			}),
		});

		const res = await SELF.fetch("http://localhost/api/issues/search?q=authentication", {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(200);
		const results = (await res.json()) as Array<{ title: string }>;
		expect(results).toHaveLength(2);
		expect(results[0].title).toBe("Authentication bug");
	});

	it("GET /api/issues/search FTS workspace isolation prevents cross-tenant results", async () => {
		// Seed an issue in the primary workspace
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Primary workspace fts-sentinel", body: "" }),
		});

		// Seed the same term in a completely separate workspace
		const other = await seedFixture();
		const otherProject = await seedProject(other.workspace.id, "OTH");
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(other.token, other.workspace.slug),
			body: JSON.stringify({
				projectId: otherProject.id,
				title: "Other workspace fts-sentinel",
				body: "",
			}),
		});

		// Search from the primary workspace must not see the other workspace's issue
		const res = await SELF.fetch("http://localhost/api/issues/search?q=fts-sentinel", {
			headers: authHeaders(token, slug),
		});
		const results = (await res.json()) as Array<{ title: string }>;
		expect(results).toHaveLength(1);
		expect(results[0].title).toBe("Primary workspace fts-sentinel");
	});

	it("GET /api/issues/search returns empty results for whitespace-only query", async () => {
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Noise issue" }),
		});
		const res = await SELF.fetch("http://localhost/api/issues/search?q=+++", {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(200);
		const results = (await res.json()) as unknown[];
		expect(results).toHaveLength(0);
	});

	it("GET /api/issues/search returns empty results for punctuation-only query", async () => {
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Noise issue" }),
		});
		const res = await SELF.fetch("http://localhost/api/issues/search?q=!!!", {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(200);
		const results = (await res.json()) as unknown[];
		expect(results).toHaveLength(0);
	});

	// ---- Hierarchy (parent_id) tests ----

	it("POST creates a child issue with parentId", async () => {
		const parentRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Parent issue" }),
		});
		const { id: parentId } = (await parentRes.json()) as { id: string };

		const childRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Child issue", parentId }),
		});
		expect(childRes.status).toBe(201);
		const { id: childId } = (await childRes.json()) as { id: string };

		const getRes = await SELF.fetch(`http://localhost/api/issues/${childId}`, {
			headers: authHeaders(token, slug),
		});
		const child = (await getRes.json()) as { parent_id: string };
		expect(child.parent_id).toBe(parentId);
	});

	it("GET issue includes rollup of child status counts", async () => {
		const parentRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Parent for rollup" }),
		});
		const { id: parentId } = (await parentRes.json()) as { id: string };

		// Create 3 children: 2 backlog, 1 done
		await seedIssue(workspaceId, projectId, userId, { parentId, status: "backlog" });
		await seedIssue(workspaceId, projectId, userId, { parentId, status: "backlog" });
		await seedIssue(workspaceId, projectId, userId, { parentId, status: "done" });

		const getRes = await SELF.fetch(`http://localhost/api/issues/${parentId}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as {
			rollup: { total: number; byStatus: Record<string, number> };
		};
		expect(issue.rollup.total).toBe(3);
		expect(issue.rollup.byStatus.backlog).toBe(2);
		expect(issue.rollup.byStatus.done).toBe(1);
	});

	it("GET issue with no children returns empty rollup", async () => {
		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Childless issue" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		const getRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as {
			rollup: { total: number; byStatus: Record<string, number> };
		};
		expect(issue.rollup.total).toBe(0);
		expect(issue.rollup.byStatus).toEqual({});
	});

	it("PATCH sets parentId on an existing issue", async () => {
		const parentRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Parent" }),
		});
		const { id: parentId } = (await parentRes.json()) as { id: string };

		const childRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Child (no parent yet)" }),
		});
		const { id: childId } = (await childRes.json()) as { id: string };

		const patchRes = await SELF.fetch(`http://localhost/api/issues/${childId}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ parentId }),
		});
		expect(patchRes.status).toBe(200);

		const getRes = await SELF.fetch(`http://localhost/api/issues/${childId}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as { parent_id: string };
		expect(issue.parent_id).toBe(parentId);
	});

	it("PATCH clears parentId by setting it to null", async () => {
		const parentRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Parent to detach from" }),
		});
		const { id: parentId } = (await parentRes.json()) as { id: string };

		const childRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Child", parentId }),
		});
		const { id: childId } = (await childRes.json()) as { id: string };

		await SELF.fetch(`http://localhost/api/issues/${childId}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ parentId: null }),
		});

		const getRes = await SELF.fetch(`http://localhost/api/issues/${childId}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as { parent_id: string | null };
		expect(issue.parent_id).toBeNull();
	});

	it("POST rejects self as parent", async () => {
		// Create issue first, then try to set itself as parent via PATCH
		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Self-ref" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		const patchRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ parentId: id }),
		});
		expect(patchRes.status).toBe(400);
	});

	it("PATCH rejects a parentId that would create a cycle", async () => {
		// A → B → C; try to set A.parentId = C (cycle: A is ancestor of C)
		const a = await seedIssue(workspaceId, projectId, userId, { title: "A" });
		const b = await seedIssue(workspaceId, projectId, userId, { title: "B", parentId: a.id });
		const c = await seedIssue(workspaceId, projectId, userId, { title: "C", parentId: b.id });

		const res = await SELF.fetch(`http://localhost/api/issues/${a.id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ parentId: c.id }),
		});
		expect(res.status).toBe(400);
	});

	it("POST rejects parent that would exceed depth cap of 5", async () => {
		// Build a chain root → L1 → L2 → L3 → L4 → L5 (L5 is at depth 5)
		const root = await seedIssue(workspaceId, projectId, userId, { title: "Root" });
		const l1 = await seedIssue(workspaceId, projectId, userId, { title: "L1", parentId: root.id });
		const l2 = await seedIssue(workspaceId, projectId, userId, { title: "L2", parentId: l1.id });
		const l3 = await seedIssue(workspaceId, projectId, userId, { title: "L3", parentId: l2.id });
		const l4 = await seedIssue(workspaceId, projectId, userId, { title: "L4", parentId: l3.id });
		const l5 = await seedIssue(workspaceId, projectId, userId, { title: "L5", parentId: l4.id });

		// L5 is at depth 5; adding a child would be depth 6 — must be rejected
		const res = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "L6 (should fail)", parentId: l5.id }),
		});
		expect(res.status).toBe(400);
	});

	it("POST accepts parent at depth 4 (child at depth 5 is allowed)", async () => {
		const root = await seedIssue(workspaceId, projectId, userId, { title: "Root" });
		const l1 = await seedIssue(workspaceId, projectId, userId, { title: "L1", parentId: root.id });
		const l2 = await seedIssue(workspaceId, projectId, userId, { title: "L2", parentId: l1.id });
		const l3 = await seedIssue(workspaceId, projectId, userId, { title: "L3", parentId: l2.id });
		const l4 = await seedIssue(workspaceId, projectId, userId, { title: "L4", parentId: l3.id });

		// L4 is at depth 4; adding a child would be depth 5 — must be allowed
		const res = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "L5 (should succeed)", parentId: l4.id }),
		});
		expect(res.status).toBe(201);
	});

	it("GET /api/issues?parentId= filters to direct children", async () => {
		const parent = await seedIssue(workspaceId, projectId, userId, { title: "Parent" });
		await seedIssue(workspaceId, projectId, userId, { title: "Child 1", parentId: parent.id });
		await seedIssue(workspaceId, projectId, userId, { title: "Child 2", parentId: parent.id });
		await seedIssue(workspaceId, projectId, userId, { title: "Top-level issue" });

		const { page } = await listIssues(`http://localhost/api/issues?parentId=${parent.id}`);
		expect(page.items).toHaveLength(2);
		const titles = (page.items as Array<{ title: string }>).map((i) => i.title);
		expect(titles).toContain("Child 1");
		expect(titles).toContain("Child 2");
	});

	it("POST rejects parentId from a different workspace", async () => {
		const other = await seedFixture();
		const otherProject = await seedProject(other.workspace.id, "OTH");
		const otherIssue = await seedIssue(other.workspace.id, otherProject.id, other.user.id, {
			title: "Other ws issue",
		});

		const res = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Cross-ws child", parentId: otherIssue.id }),
		});
		expect(res.status).toBe(404);
	});

	it("PROJ-389: another workspace's owner cannot create an issue in this project", async () => {
		const other = await seedFixture({ role: "owner" });
		const res = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(other.token, other.workspace.slug),
			body: JSON.stringify({ projectId, title: "Cross-workspace write" }),
		});
		expect(res.status).toBe(404);
	});

	it("filters by multiple statusIds (OR)", async () => {
		const s1 = await seedTaskStatus(workspaceId, { key: "todo", name: "Todo", category: "todo" });
		const s2 = await seedTaskStatus(workspaceId, { key: "done", name: "Done", category: "done" });
		const s3 = await seedTaskStatus(workspaceId, {
			key: "in_progress",
			name: "In Progress",
			category: "in_progress",
		});

		await seedIssue(workspaceId, projectId, userId, {
			title: "Todo item",
			statusId: s1.id,
		});
		await seedIssue(workspaceId, projectId, userId, {
			title: "Done item",
			statusId: s2.id,
		});
		await seedIssue(workspaceId, projectId, userId, {
			title: "In progress item",
			statusId: s3.id,
		});

		const { page } = await listIssues(`http://localhost/api/issues?statusIds=${s1.id},${s2.id}`);
		expect(page.items).toHaveLength(2);
		const titles = (page.items as Array<{ title: string }>).map((i) => i.title).sort();
		expect(titles).toEqual(["Done item", "Todo item"]);
	});

	it("filters by multiple priorities (OR)", async () => {
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Urgent issue", priority: "urgent" }),
		});
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "High issue", priority: "high" }),
		});
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Low issue", priority: "low" }),
		});

		const { page } = await listIssues("http://localhost/api/issues?priorities=urgent,high");
		expect(page.items).toHaveLength(2);
		const titles = (page.items as Array<{ title: string }>).map((i) => i.title).sort();
		expect(titles).toEqual(["High issue", "Urgent issue"]);
	});

	it("priorities ignores unknown and repeated values; only-unknown matches nothing", async () => {
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "High issue", priority: "high" }),
		});

		// 150 values would exceed D1's 100-bound-parameter cap if bound as given.
		const repeated = Array.from({ length: 150 }, (_, i) => (i % 2 ? "high" : `bogus${i}`));
		const mixed = await listIssues(`http://localhost/api/issues?priorities=${repeated.join(",")}`);
		expect((mixed.page.items as Array<{ title: string }>).map((i) => i.title)).toEqual([
			"High issue",
		]);

		const unknown = await listIssues("http://localhost/api/issues?priorities=bogus,nope");
		expect(unknown.page.items).toHaveLength(0);
	});

	it("filters by projectId", async () => {
		const project2 = await seedProject(workspaceId);

		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Project 1 issue" }),
		});
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId: project2.id, title: "Project 2 issue" }),
		});

		const { page } = await listIssues(`http://localhost/api/issues?project=${project2.id}`);
		expect(page.items).toHaveLength(1);
		expect((page.items[0] as { title: string }).title).toBe("Project 2 issue");
	});

	it("noParent=true returns only issues without a parent", async () => {
		const r1 = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Parent issue" }),
		});
		const { id: parentId } = (await r1.json()) as { id: string };

		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Child issue", parentId }),
		});

		const { page } = await listIssues("http://localhost/api/issues?noParent=true");
		expect(page.items).toHaveLength(1);
		expect((page.items[0] as { title: string }).title).toBe("Parent issue");
	});

	it("excludeTypeIds drops issues of those types but keeps untyped ones (PROJ-202)", async () => {
		const epic = await seedTaskType(workspaceId, { key: "epic", name: "Epic" });
		await seedIssue(workspaceId, projectId, userId, { title: "An epic", typeId: epic.id });
		await seedIssue(workspaceId, projectId, userId, { title: "A plain issue" });

		const { page } = await listIssues(`http://localhost/api/issues?excludeTypeIds=${epic.id}`);
		const titles = (page.items as Array<{ title: string }>).map((i) => i.title).sort();
		// The epic is excluded; the untyped (NULL type_id) issue must NOT be dropped.
		expect(titles).toEqual(["A plain issue"]);
	});

	// ─── PROJ-212: completed_at + date-range filters ──────────────────────────
	// The test rate limiter allows only RATE_LIMIT_API_MAX (5) API requests per
	// window, so set up state via env.DB and assert via env.DB where possible —
	// DB access bypasses the rate limiter.
	async function patch(id: string, body: Record<string, unknown>) {
		return SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify(body),
		});
	}

	async function completedAtOf(id: string): Promise<number | null> {
		const row = await env.DB.prepare("SELECT completed_at FROM issues WHERE id = ?")
			.bind(id)
			.first<{ completed_at: number | null }>();
		return row?.completed_at ?? null;
	}

	it("stamps completed_at when an issue enters a done status and clears it on exit (PROJ-212)", async () => {
		// 3 API requests (DB seed + 3 patch), under the rate-limit window.
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Will complete" });
		const id = issue.id;
		expect(await completedAtOf(id)).toBeNull();

		await patch(id, {
			status: "done",
			completionReport: { summary: "Done", verification: "pnpm test" },
		});
		const completed = await completedAtOf(id);
		expect(typeof completed).toBe("number");

		// Re-saving while still done keeps the original completion time.
		await patch(id, { priority: "high" });
		expect(await completedAtOf(id)).toBe(completed);

		// Leaving done clears it.
		await patch(id, { status: "in_progress" });
		expect(await completedAtOf(id)).toBeNull();
	});

	it("filters by completedAfter / completedBefore (PROJ-212)", async () => {
		// Seed + stamp completion via env.DB so only the 2 list calls hit the API.
		const older = await seedIssue(workspaceId, projectId, userId, { title: "Completed long ago" });
		const recent = await seedIssue(workspaceId, projectId, userId, { title: "Completed just now" });
		const now = Math.floor(Date.now() / 1000);
		await env.DB.prepare("UPDATE issues SET completed_at = ? WHERE id = ?")
			.bind(now - 10 * 86400, older.id)
			.run();
		await env.DB.prepare("UPDATE issues SET completed_at = ? WHERE id = ?")
			.bind(now, recent.id)
			.run();

		const cutoff = now - 86400; // 1 day ago

		const before = await listIssues(`http://localhost/api/issues?completedBefore=${cutoff}`);
		expect((before.page.items as Array<{ title: string }>).map((i) => i.title)).toEqual([
			"Completed long ago",
		]);

		const after = await listIssues(`http://localhost/api/issues?completedAfter=${cutoff}`);
		expect((after.page.items as Array<{ title: string }>).map((i) => i.title)).toEqual([
			"Completed just now",
		]);
	});

	it("filters by updatedAfter / updatedBefore (PROJ-212)", async () => {
		const now = Math.floor(Date.now() / 1000);
		const stale = await seedIssue(workspaceId, projectId, userId, { title: "Edited long ago" });
		const fresh = await seedIssue(workspaceId, projectId, userId, { title: "Edited just now" });
		await env.DB.prepare("UPDATE issues SET updated_at = ? WHERE id = ?")
			.bind(now - 10 * 86400, stale.id)
			.run();
		await env.DB.prepare("UPDATE issues SET updated_at = ? WHERE id = ?").bind(now, fresh.id).run();

		const cutoff = now - 86400;

		const before = await listIssues(`http://localhost/api/issues?updatedBefore=${cutoff}`);
		expect((before.page.items as Array<{ title: string }>).map((i) => i.title)).toEqual([
			"Edited long ago",
		]);

		const after = await listIssues(`http://localhost/api/issues?updatedAfter=${cutoff}`);
		expect((after.page.items as Array<{ title: string }>).map((i) => i.title)).toEqual([
			"Edited just now",
		]);
	});

	// ─── PROJ-252: flow timestamps (ready_at/claimed_at/done_at) ──────────────
	async function flowTimestampsOf(
		id: string
	): Promise<{ ready_at: number | null; claimed_at: number | null; done_at: number | null }> {
		const row = await env.DB.prepare(
			"SELECT ready_at, claimed_at, done_at FROM issues WHERE id = ?"
		)
			.bind(id)
			.first<{ ready_at: number | null; claimed_at: number | null; done_at: number | null }>();
		return row ?? { ready_at: null, claimed_at: null, done_at: null };
	}

	it("stamps ready_at/claimed_at/done_at once, on first entry, and never clears them", async () => {
		// 4 API requests (seed + 4 patches), under the rate-limit window.
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Flows through" });
		const id = issue.id;
		expect(await flowTimestampsOf(id)).toEqual({ ready_at: null, claimed_at: null, done_at: null });

		await patch(id, { status: "todo" });
		const afterReady = await flowTimestampsOf(id);
		expect(typeof afterReady.ready_at).toBe("number");
		expect(afterReady.claimed_at).toBeNull();
		expect(afterReady.done_at).toBeNull();

		await patch(id, { status: "in_progress" });
		const afterClaimed = await flowTimestampsOf(id);
		expect(afterClaimed.ready_at).toBe(afterReady.ready_at);
		expect(typeof afterClaimed.claimed_at).toBe("number");
		expect(afterClaimed.done_at).toBeNull();

		await patch(id, {
			status: "done",
			completionReport: { summary: "Done", verification: "pnpm test" },
		});
		const afterDone = await flowTimestampsOf(id);
		expect(typeof afterDone.done_at).toBe("number");

		// Reopening does not clear done_at (unlike completed_at) — it's write-once history.
		await patch(id, { status: "in_progress" });
		const afterReopen = await flowTimestampsOf(id);
		expect(afterReopen.ready_at).toBe(afterReady.ready_at);
		expect(afterReopen.claimed_at).toBe(afterClaimed.claimed_at);
		expect(afterReopen.done_at).toBe(afterDone.done_at);
	});

	it("stamps ready_at even when an issue skips straight from backlog to in_progress", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, { title: "Fast-tracked" });
		await patch(issue.id, { status: "in_progress" });
		const stamps = await flowTimestampsOf(issue.id);
		expect(typeof stamps.ready_at).toBe("number");
		expect(typeof stamps.claimed_at).toBe("number");
	});

	// ─── PROJ-328: in_review_at + review_bounce_count ──────────────
	async function reviewFieldsOf(
		id: string
	): Promise<{ in_review_at: number | null; review_bounce_count: number }> {
		const row = await env.DB.prepare(
			"SELECT in_review_at, review_bounce_count FROM issues WHERE id = ?"
		)
			.bind(id)
			.first<{ in_review_at: number | null; review_bounce_count: number }>();
		return row ?? { in_review_at: null, review_bounce_count: 0 };
	}

	it("stamps in_review_at once, on first entry, and counts bounces back to in_progress", async () => {
		const issue = await seedIssue(workspaceId, projectId, userId, {
			title: "Reviewed and bounced",
		});
		const id = issue.id;

		await patch(id, { status: "in_progress" });
		expect(await reviewFieldsOf(id)).toEqual({ in_review_at: null, review_bounce_count: 0 });

		await patch(id, { status: "in_review" });
		const afterReview = await reviewFieldsOf(id);
		expect(typeof afterReview.in_review_at).toBe("number");
		expect(afterReview.review_bounce_count).toBe(0);

		await patch(id, { status: "in_progress" });
		const afterBounce = await reviewFieldsOf(id);
		expect(afterBounce.in_review_at).toBe(afterReview.in_review_at);
		expect(afterBounce.review_bounce_count).toBe(1);

		await patch(id, { status: "in_review" });
		const afterReReview = await reviewFieldsOf(id);
		// Write-once: re-entering review does not restamp in_review_at.
		expect(afterReReview.in_review_at).toBe(afterReview.in_review_at);
		expect(afterReReview.review_bounce_count).toBe(1);

		await patch(id, {
			status: "done",
			completionReport: { summary: "Done", verification: "pnpm test" },
		});
		const afterDone = await reviewFieldsOf(id);
		// Going from review straight to done is not a bounce.
		expect(afterDone.review_bounce_count).toBe(1);
	});

	// ─── PROJ-334: gate rejections (in_review -> in_progress specifically) ──────
	async function gateRejectionCountOf(id: string): Promise<number> {
		const row = await env.DB.prepare(
			"SELECT COUNT(*) as n FROM issue_gate_rejections WHERE issue_id = ?"
		)
			.bind(id)
			.first<{ n: number }>();
		return row?.n ?? 0;
	}

	// Split into two tests (each gets a fresh token from beforeEach) — the test rate
	// limiter allows only RATE_LIMIT_API_MAX (5) requests per token per window, and
	// each case alone already needs 3 patches.
	it("records a gate-rejection event for in_review -> in_progress", async () => {
		const rejected = await seedIssue(workspaceId, projectId, userId, { title: "Sent back" });
		await patch(rejected.id, { status: "in_progress" });
		await patch(rejected.id, { status: "in_review" });
		await patch(rejected.id, { status: "in_progress" });
		expect(await gateRejectionCountOf(rejected.id)).toBe(1);
		// review_bounce_count still counts it (PROJ-328's aggregate is unchanged).
		expect((await reviewFieldsOf(rejected.id)).review_bounce_count).toBe(1);
	});

	it("does not record a gate-rejection event for in_review -> cancelled", async () => {
		const killed = await seedIssue(workspaceId, projectId, userId, { title: "Killed in review" });
		await patch(killed.id, { status: "in_progress" });
		await patch(killed.id, { status: "in_review" });
		await patch(killed.id, { status: "cancelled" });
		// Not a gate rejection — the issue was cancelled, not sent back for rework —
		// even though the aggregate reviewBounceCount still increments for it.
		expect(await gateRejectionCountOf(killed.id)).toBe(0);
		expect((await reviewFieldsOf(killed.id)).review_bounce_count).toBe(1);
	});
});

// ─── PROJ-441/442/444: list-endpoint perf sweep ──────────────────────────────
describe("Issues API — includeRollups/includeBody/assignee=me (perf sweep)", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	let userId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture({ role: "owner" }));
	});

	async function listIssues(url: string) {
		const res = await SELF.fetch(url, { headers: authHeaders(token, slug) });
		return { res, page: (await res.json()) as { items: Array<Record<string, unknown>> } };
	}

	// PROJ-441
	it("includeRollups=1 attaches a rollup per item for parents with mixed-status children", async () => {
		const parentRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Parent with children" }),
		});
		const { id: parentId } = (await parentRes.json()) as { id: string };
		await seedIssue(workspaceId, projectId, userId, { parentId, status: "backlog" });
		await seedIssue(workspaceId, projectId, userId, { parentId, status: "backlog" });
		await seedIssue(workspaceId, projectId, userId, { parentId, status: "done" });

		const { page } = await listIssues(`http://localhost/api/issues?noParent=true&includeRollups=1`);
		const parentItem = page.items.find((i) => i.id === parentId) as {
			rollup: { total: number; byStatus: Record<string, number>; done: number; remaining: number };
		};
		expect(parentItem).toBeDefined();
		expect(parentItem.rollup.total).toBe(3);
		expect(parentItem.rollup.byStatus.backlog).toBe(2);
		expect(parentItem.rollup.byStatus.done).toBe(1);
		expect(parentItem.rollup.done).toBe(1);
		expect(parentItem.rollup.remaining).toBe(2);
	});

	it("without includeRollups, items carry no rollup key", async () => {
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "No rollup wanted" }),
		});
		const { page } = await listIssues("http://localhost/api/issues");
		expect(page.items).toHaveLength(1);
		expect("rollup" in page.items[0]).toBe(false);
	});

	it("includeRollups counts children in a different project the same as getIssue's own rollup", async () => {
		const otherProject = await seedProject(workspaceId, "OTH");
		const parentRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Cross-project parent" }),
		});
		const { id: parentId } = (await parentRes.json()) as { id: string };
		await seedIssue(workspaceId, otherProject.id, userId, { parentId, status: "done" });

		// getIssue's own rollup (unaffected by this change) — the baseline to match.
		const getRes = await SELF.fetch(`http://localhost/api/issues/${parentId}`, {
			headers: authHeaders(token, slug),
		});
		const single = (await getRes.json()) as { rollup: { total: number; done: number } };
		expect(single.rollup.total).toBe(1);
		expect(single.rollup.done).toBe(1);

		const { page } = await listIssues(`http://localhost/api/issues?noParent=true&includeRollups=1`);
		const parentItem = page.items.find((i) => i.id === parentId) as {
			rollup: { total: number; done: number };
		};
		expect(parentItem.rollup.total).toBe(single.rollup.total);
		expect(parentItem.rollup.done).toBe(single.rollup.done);
	});

	it("includeRollups groups by raw status even when status_category diverges, matching getIssue", async () => {
		const parentRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Category-divergent parent" }),
		});
		const { id: parentId } = (await parentRes.json()) as { id: string };
		const { id: childId } = await seedIssue(workspaceId, projectId, userId, {
			parentId,
			status: "backlog",
		});
		// Custom-status issues carry a status_category distinct from their raw status;
		// the list rollup must still key byStatus on the raw status like getIssue does.
		await env.DB.prepare("UPDATE issues SET status_category = 'done' WHERE id = ?")
			.bind(childId)
			.run();

		const getRes = await SELF.fetch(`http://localhost/api/issues/${parentId}`, {
			headers: authHeaders(token, slug),
		});
		const single = (await getRes.json()) as {
			rollup: { total: number; byStatus: Record<string, number>; done: number };
		};

		const { page } = await listIssues(`http://localhost/api/issues?noParent=true&includeRollups=1`);
		const parentItem = page.items.find((i) => i.id === parentId) as {
			rollup: { total: number; byStatus: Record<string, number>; done: number };
		};
		expect(parentItem.rollup).toEqual(single.rollup);
		expect(parentItem.rollup.byStatus).toEqual({ backlog: 1 });
		expect(parentItem.rollup.done).toBe(0);
	});

	// PROJ-442
	it("list items omit body by default; includeBody=1 restores it", async () => {
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Has a body", body: "Some body text" }),
		});

		const { page: defaultPage } = await listIssues("http://localhost/api/issues");
		expect(defaultPage.items).toHaveLength(1);
		expect("body" in defaultPage.items[0]).toBe(false);

		const { page: withBody } = await listIssues("http://localhost/api/issues?includeBody=1");
		expect(withBody.items[0].body).toBe("Some body text");
	});

	// PROJ-444
	it("assignee=me returns the calling user's issues", async () => {
		const other = await seedUser("me-filter-other@example.com");
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Assigned to me", assigneeId: userId }),
		});
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Assigned to someone else", assigneeId: other.id }),
		});

		const { page } = await listIssues("http://localhost/api/issues?assignee=me");
		expect(page.items).toHaveLength(1);
		expect(page.items[0].title).toBe("Assigned to me");
	});

	it("assignee filter still accepts a literal user id", async () => {
		const other = await seedUser("literal-id-filter@example.com");
		await seedMember(workspaceId, other.id);
		await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Assigned to other", assigneeId: other.id }),
		});

		const { page } = await listIssues(`http://localhost/api/issues?assignee=${other.id}`);
		expect(page.items).toHaveLength(1);
		expect(page.items[0].title).toBe("Assigned to other");
	});
});

describe("Issues MCP — typeId", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, projectId } = await seedOwnerProjectFixture());
	});

	async function mcpCall(params: unknown) {
		return callMcpTool(workspaceId, token, slug, params);
	}

	it("MCP create_issue with typeId persists the type", async () => {
		const { id: typeId } = await seedTaskType(workspaceId, { key: "epic", name: "Epic" });

		const createResp = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Epic issue", typeId },
		});
		expect(createResp.error).toBeUndefined();
		const { id } = JSON.parse(createResp.result!.content[0].text) as { id: string };

		const getRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as { type_id: string; type_key: string };
		expect(issue.type_id).toBe(typeId);
		expect(issue.type_key).toBe("epic");
	});

	// Regression for PROJ-69: seeded default task types use 32-char hex hash IDs
	// (not dashed UUIDs). The typeId schema must accept them, or the seeded Epic
	// type can never be assigned to an issue.
	it("MCP create_issue accepts a seeded-style 32-hex (non-UUID) typeId", async () => {
		const hashId = "ea3df70345804c3d26ebf139816cae8f";
		const { id: typeId } = await seedTaskType(workspaceId, {
			id: hashId,
			key: "epic",
			name: "Epic",
		});
		expect(typeId).toBe(hashId);

		const createResp = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Epic via hash id", typeId },
		});
		expect(createResp.error).toBeUndefined();
		const { id } = JSON.parse(createResp.result!.content[0].text) as { id: string };

		const getRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as { type_id: string };
		expect(issue.type_id).toBe(hashId);
	});

	it("MCP update_issue sets typeId on an existing issue", async () => {
		const { id: typeId } = await seedTaskType(workspaceId, { key: "story", name: "Story" });

		const createResp = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "No type yet" },
		});
		const { id } = JSON.parse(createResp.result!.content[0].text) as { id: string };

		const updateResp = await mcpCall({ name: "update_issue", arguments: { id, typeId } });
		expect(updateResp.error).toBeUndefined();

		const getRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as { type_id: string };
		expect(issue.type_id).toBe(typeId);
	});

	it("MCP update_issue clears typeId with null", async () => {
		const { id: typeId } = await seedTaskType(workspaceId, { key: "bug", name: "Bug" });

		const createResp = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Typed issue", typeId },
		});
		const { id } = JSON.parse(createResp.result!.content[0].text) as { id: string };

		await mcpCall({ name: "update_issue", arguments: { id, typeId: null } });

		const getRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as { type_id: string | null };
		expect(issue.type_id).toBeNull();
	});

	// PROJ-571: changing an epic's type away from Epic while it still has children
	// silently orphans them from the epic UI/rollups — block it at the service layer
	// so both REST and MCP callers get the guard.
	it("MCP update_issue rejects demoting an epic that still has children", async () => {
		const { id: epicTypeId } = await seedTaskType(workspaceId, { key: "epic", name: "Epic" });
		const { id: storyTypeId } = await seedTaskType(workspaceId, { key: "story", name: "Story" });

		const createResp = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Parent epic", typeId: epicTypeId },
		});
		const { id: epicId } = JSON.parse(createResp.result!.content[0].text) as { id: string };

		await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Child of epic", parentId: epicId },
		});

		const updateResp = await mcpCall({
			name: "update_issue",
			arguments: { id: epicId, typeId: storyTypeId },
		});
		expect(updateResp.error).toBeUndefined();
		expect(toolError(updateResp)?.code).toBe("validation");
		expect(toolError(updateResp)?.message).toContain("child issues");

		const getRes = await SELF.fetch(`http://localhost/api/issues/${epicId}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as { type_id: string };
		expect(issue.type_id).toBe(epicTypeId);
	});

	it("MCP update_issue allows retyping a non-epic parent that still has children", async () => {
		const { id: storyTypeId } = await seedTaskType(workspaceId, { key: "story", name: "Story" });
		const { id: bugTypeId } = await seedTaskType(workspaceId, { key: "bug", name: "Bug" });

		const createResp = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Story parent", typeId: storyTypeId },
		});
		const { id: parentId } = JSON.parse(createResp.result!.content[0].text) as { id: string };

		await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Child of story", parentId },
		});

		const updateResp = await mcpCall({
			name: "update_issue",
			arguments: { id: parentId, typeId: bugTypeId },
		});
		expect(updateResp.error).toBeUndefined();

		const getRes = await SELF.fetch(`http://localhost/api/issues/${parentId}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as { type_id: string };
		expect(issue.type_id).toBe(bugTypeId);
	});

	it("MCP update_issue allows changing an epic's type once it has no children", async () => {
		const { id: epicTypeId } = await seedTaskType(workspaceId, { key: "epic", name: "Epic" });
		const { id: storyTypeId } = await seedTaskType(workspaceId, { key: "story", name: "Story" });

		const createResp = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Childless epic", typeId: epicTypeId },
		});
		const { id: epicId } = JSON.parse(createResp.result!.content[0].text) as { id: string };

		const updateResp = await mcpCall({
			name: "update_issue",
			arguments: { id: epicId, typeId: storyTypeId },
		});
		expect(updateResp.error).toBeUndefined();

		const getRes = await SELF.fetch(`http://localhost/api/issues/${epicId}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as { type_id: string };
		expect(issue.type_id).toBe(storyTypeId);
	});

	it("MCP list_issues typeId filter returns only matching issues", async () => {
		const { id: bugTypeId } = await seedTaskType(workspaceId, { key: "bug", name: "Bug" });
		const { id: storyTypeId } = await seedTaskType(workspaceId, { key: "story", name: "Story" });

		await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Bug issue", typeId: bugTypeId },
		});
		await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Story issue", typeId: storyTypeId },
		});
		await mcpCall({ name: "create_issue", arguments: { projectId, title: "Untyped issue" } });

		const listResp = await mcpCall({ name: "list_issues", arguments: { typeId: bugTypeId } });
		expect(listResp.error).toBeUndefined();
		const page = JSON.parse(listResp.result!.content[0].text) as {
			items: Array<{ title: string }>;
		};
		expect(page.items).toHaveLength(1);
		expect(page.items[0].title).toBe("Bug issue");
	});
});

describe("Issues MCP — list_issues filter parity (PROJ-243)", () => {
	let token: string, slug: string, workspaceId: string, projectId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, projectId } = await seedOwnerProjectFixture());
	});

	async function mcpCall(params: unknown) {
		return callMcpTool(workspaceId, token, slug, params);
	}

	it("advertises all ListIssuesSchema optional filter keys in its inputSchema", async () => {
		const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: { ...authHeaders(token, slug), "Content-Type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		const body = (await res.json()) as {
			result: {
				tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }>;
			};
		};
		const listIssuesTool = body.result.tools.find((t) => t.name === "list_issues");
		expect(listIssuesTool).toBeDefined();
		const advertised = Object.keys(listIssuesTool!.inputSchema.properties);
		for (const key of Object.keys(ListIssuesSchema.shape)) {
			expect(advertised).toContain(key);
		}
	});

	it("respects the noParent filter", async () => {
		const parentResp = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Parent issue" },
		});
		const { id: parentId } = JSON.parse(parentResp.result!.content[0].text) as { id: string };
		await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Child issue", parentId },
		});

		const listResp = await mcpCall({ name: "list_issues", arguments: { noParent: true } });
		expect(listResp.error).toBeUndefined();
		const page = JSON.parse(listResp.result!.content[0].text) as {
			items: Array<{ title: string }>;
		};
		expect(page.items).toHaveLength(1);
		expect(page.items[0].title).toBe("Parent issue");
	});
});

describe("Issue reads are never cached (PROJ-1018)", () => {
	let token: string;
	let slug: string;
	let projectId: string;

	beforeEach(async () => {
		({ token, slug, projectId } = await seedProjectFixture());
	});

	it("getIssue: row and rollup are always read fresh from D1", async () => {
		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"X-Workspace-Slug": slug,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ projectId, title: "Cache me" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		// First GET
		const first = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: {
				Authorization: `Bearer ${token}`,
				"X-Workspace-Slug": slug,
				"Content-Type": "application/json",
			},
		});
		const firstIssue = (await first.json()) as { title: string };
		expect(firstIssue.title).toBe("Cache me");

		// Change the row AND add a child behind the service's back: the row is re-read
		// (fresh title), the rollup is re-read too (child counted).
		await env.DB.prepare("UPDATE issues SET title = 'D1 was read' WHERE id = ?").bind(id).run();
		await env.DB.prepare(
			`INSERT INTO issues (id, workspace_id, project_id, number, title, status, priority,
			   parent_id, created_by_id, created_at, updated_at, rank)
			 SELECT ?, workspace_id, project_id, number + 1000, 'sneaky child', 'todo', 'none',
			   id, created_by_id, created_at, updated_at, rank || 'V' FROM issues WHERE id = ?`
		)
			.bind(crypto.randomUUID(), id)
			.run();

		// Second GET reads D1 again
		const second = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: {
				Authorization: `Bearer ${token}`,
				"X-Workspace-Slug": slug,
				"Content-Type": "application/json",
			},
		});
		const secondIssue = (await second.json()) as { title: string; rollup: { total: number } };
		expect(secondIssue.title).toBe("D1 was read");
		expect(secondIssue.rollup.total).toBe(1);
	});

	it("getIssue after updateIssue returns the updated row", async () => {
		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"X-Workspace-Slug": slug,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ projectId, title: "Before update" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		// Read it once
		await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: {
				Authorization: `Bearer ${token}`,
				"X-Workspace-Slug": slug,
				"Content-Type": "application/json",
			},
		});

		// PATCH it
		await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: {
				Authorization: `Bearer ${token}`,
				"X-Workspace-Slug": slug,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ title: "After update" }),
		});

		// Next GET reflects the new value
		const getRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: {
				Authorization: `Bearer ${token}`,
				"X-Workspace-Slug": slug,
				"Content-Type": "application/json",
			},
		});
		const issue = (await getRes.json()) as { title: string };
		expect(issue.title).toBe("After update");
	});

	// PROJ-359: ref lookups ("PROJ-42", the primary MCP agent read path) resolve
	// via fetchIssueByRef rather than the id-keyed cache check at the top of
	// getIssue, so they never got any cache benefit before this fix.
	it("getIssue by ref: row and rollup are always read fresh from D1", async () => {
		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"X-Workspace-Slug": slug,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ projectId, title: "Cache me by ref" }),
		});
		const { id, number } = (await createRes.json()) as { id: string; number: number };
		const ref = `PROJ-${number}`;

		// First GET by ref
		const first = await SELF.fetch(`http://localhost/api/issues/${ref}`, {
			headers: {
				Authorization: `Bearer ${token}`,
				"X-Workspace-Slug": slug,
				"Content-Type": "application/json",
			},
		});
		const firstIssue = (await first.json()) as { title: string };
		expect(firstIssue.title).toBe("Cache me by ref");

		// Change the row AND add a child behind the service's back: the row is re-read
		// (fresh title), the rollup is re-read too (child counted).
		await env.DB.prepare("UPDATE issues SET title = 'D1 was read' WHERE id = ?").bind(id).run();
		await env.DB.prepare(
			`INSERT INTO issues (id, workspace_id, project_id, number, title, status, priority,
			   parent_id, created_by_id, created_at, updated_at, rank)
			 SELECT ?, workspace_id, project_id, number + 1000, 'sneaky child', 'todo', 'none',
			   id, created_by_id, created_at, updated_at, rank || 'V' FROM issues WHERE id = ?`
		)
			.bind(crypto.randomUUID(), id)
			.run();

		// Second GET by ref reads D1 again
		const second = await SELF.fetch(`http://localhost/api/issues/${ref}`, {
			headers: {
				Authorization: `Bearer ${token}`,
				"X-Workspace-Slug": slug,
				"Content-Type": "application/json",
			},
		});
		const secondIssue = (await second.json()) as { title: string; rollup: { total: number } };
		expect(secondIssue.title).toBe("D1 was read");
		expect(secondIssue.rollup.total).toBe(1);
	});
});

describe("Issues role guards", () => {
	it("viewer cannot create an issue (403)", async () => {
		const roles = await seedWorkspaceRoles();
		const project = await seedProject(roles.workspace.id);
		// PROJ-311: a viewer grant makes the project visible; the write is still denied.
		await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, project.id, "viewer");

		const res = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(roles.viewer.token, roles.workspace.slug),
			body: JSON.stringify({ projectId: project.id, title: "Should fail" }),
		});
		expect(res.status).toBe(403);
	});

	it("viewer cannot update an issue (403)", async () => {
		const roles = await seedWorkspaceRoles();
		const project = await seedProject(roles.workspace.id);
		await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, project.id, "viewer");

		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(roles.owner.token, roles.workspace.slug),
			body: JSON.stringify({ projectId: project.id, title: "Issue to patch" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		const patchRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(roles.viewer.token, roles.workspace.slug),
			body: JSON.stringify({ title: "Hacked" }),
		});
		expect(patchRes.status).toBe(403);
	});

	it("member cannot delete an issue (403)", async () => {
		const roles = await seedWorkspaceRoles();
		const project = await seedProject(roles.workspace.id);

		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(roles.owner.token, roles.workspace.slug),
			body: JSON.stringify({ projectId: project.id, title: "Issue to delete" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		const deleteRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "DELETE",
			headers: authHeaders(roles.member.token, roles.workspace.slug),
		});
		expect(deleteRes.status).toBe(403);
	});

	it("owner can delete an issue", async () => {
		const roles = await seedWorkspaceRoles();
		const project = await seedProject(roles.workspace.id);

		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(roles.owner.token, roles.workspace.slug),
			body: JSON.stringify({ projectId: project.id, title: "Issue to delete" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		const deleteRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "DELETE",
			headers: authHeaders(roles.owner.token, roles.workspace.slug),
		});
		expect(deleteRes.status).toBe(200);
	});
});

describe("get_prioritized_issues MCP tool", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	let userId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture({ role: "owner" }));
	});

	async function callPrioritized(args: Record<string, unknown> = {}) {
		const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "get_prioritized_issues", arguments: { verbose: true, ...args } },
			}),
		});
		return res.json() as Promise<{
			result?: { content: Array<{ text: string }> };
			error?: { code: number; message: string };
		}>;
	}

	it("returns [] (not 500) when no open issues exist", async () => {
		const body = await callPrioritized({ includeNotReady: true });
		expect(body.error).toBeUndefined();
		const data = JSON.parse(body.result!.content[0].text) as { issues: unknown[] };
		expect(Array.isArray(data.issues)).toBe(true);
		expect(data.issues).toHaveLength(0);
	});

	it("returns non-empty array with _score fields when open issues exist", async () => {
		await seedIssue(workspaceId, projectId, userId, { title: "High prio", priority: "high" });
		await seedIssue(workspaceId, projectId, userId, { title: "Low prio", priority: "low" });

		const body = await callPrioritized({ includeNotReady: true });
		expect(body.error).toBeUndefined();
		const data = JSON.parse(body.result!.content[0].text) as {
			issues: Array<{
				title: string;
				_score: number;
				_score_breakdown: { centrality: number; priority: number; story_points: number };
			}>;
		};
		expect(data.issues.length).toBeGreaterThan(0);
		expect(data.issues.some((i) => i.title === "High prio")).toBe(true);
		for (const issue of data.issues) {
			expect(typeof issue._score).toBe("number");
			expect(issue._score_breakdown).toHaveProperty("centrality");
			expect(issue._score_breakdown).toHaveProperty("priority");
			expect(issue._score_breakdown).toHaveProperty("story_points");
		}
	});

	it("handles more open issues than a single D1 query can bind (chunked enrichment)", async () => {
		// getPrioritizedIssues fetches every open issue, then batch-loads links + story points
		// keyed by those ids. On real D1 (100-param cap) an un-chunked load throws once there
		// are ~100 open issues; this guards the inChunks split and that results merge across
		// chunk boundaries. (SQLite's cap is higher, so this asserts correctness, not the cap.)
		const COUNT = 105;
		await seedIssues(
			workspaceId,
			projectId,
			userId,
			Array.from({ length: COUNT }, (_, i) => ({ title: `Open ${i}`, createdAt: 1000 + i }))
		);

		const body = await callPrioritized({ limit: 100, includeNotReady: true });
		expect(body.error).toBeUndefined();
		const data = JSON.parse(body.result!.content[0].text) as { issues: Array<{ title: string }> };
		expect(data.issues).toHaveLength(100);
	});

	it("excludes done and cancelled issues", async () => {
		await seedIssue(workspaceId, projectId, userId, { title: "Open" });
		await seedIssue(workspaceId, projectId, userId, { title: "Done", status: "done" });
		await seedIssue(workspaceId, projectId, userId, { title: "Cancelled", status: "cancelled" });

		const body = await callPrioritized({ includeNotReady: true });
		expect(body.error).toBeUndefined();
		const data = JSON.parse(body.result!.content[0].text) as { issues: Array<{ title: string }> };
		const titles = data.issues.map((i) => i.title);
		expect(titles).toContain("Open");
		expect(titles).not.toContain("Done");
		expect(titles).not.toContain("Cancelled");
	});

	it("scores issues with story points correctly (smaller SP = higher score)", async () => {
		const field = await seedCustomFieldDef(workspaceId, {
			key: "story_points",
			label: "Story Points",
			type: "number",
		});
		const small = await seedIssue(workspaceId, projectId, userId, {
			title: "Small",
			priority: "none",
		});
		const large = await seedIssue(workspaceId, projectId, userId, {
			title: "Large",
			priority: "none",
		});
		await seedCustomFieldValue(small.id, field.id, "1");
		await seedCustomFieldValue(large.id, field.id, "8");

		const body = await callPrioritized({ includeNotReady: true });
		expect(body.error).toBeUndefined();
		const data = JSON.parse(body.result!.content[0].text) as {
			issues: Array<{ title: string; _score: number }>;
		};
		const smallRow = data.issues.find((i) => i.title === "Small");
		const largeRow = data.issues.find((i) => i.title === "Large");
		expect(smallRow!._score).toBeGreaterThan(largeRow!._score);
	});

	// ─── PROJ-253: definition-of-ready filtering ──────────────────────────────
	it("drops not-ready issues by default, and surfaces them with includeNotReady", async () => {
		const ready = await seedIssue(workspaceId, projectId, userId, { title: "Ready" });
		await env.DB.prepare("UPDATE issues SET body = ? WHERE id = ?")
			.bind(
				[
					"## Acceptance criteria",
					"- Does the thing",
					"",
					"## Scope",
					"`src/thing.ts`",
					"",
					"## Verification",
					"`pnpm test`",
				].join("\n"),
				ready.id
			)
			.run();
		await seedIssue(workspaceId, projectId, userId, { title: "Not ready" });

		const defaultBody = await callPrioritized();
		const defaultParsed = JSON.parse(defaultBody.result!.content[0].text) as {
			issues: Array<{ title: string }>;
			droppedNotReady: number;
		};
		const defaultTitles = defaultParsed.issues.map((i) => i.title);
		expect(defaultTitles).toContain("Ready");
		expect(defaultTitles).not.toContain("Not ready");
		// PROJ-291: dropped not-ready issues are surfaced as a count, not silently gone.
		expect(defaultParsed.droppedNotReady).toBeGreaterThanOrEqual(1);

		const withNotReady = await callPrioritized({ includeNotReady: true });
		const data = JSON.parse(withNotReady.result!.content[0].text) as {
			issues: Array<{ title: string; needsGrooming?: boolean; missingCriteria?: string[] }>;
		};
		const notReadyRow = data.issues.find((i) => i.title === "Not ready");
		expect(notReadyRow?.needsGrooming).toBe(true);
		expect(notReadyRow?.missingCriteria).toEqual(
			expect.arrayContaining(["acceptance criteria", "scope/files"])
		);
		const readyRow = data.issues.find((i) => i.title === "Ready");
		expect(readyRow?.needsGrooming).toBeUndefined();
	});

	// ─── PROJ-324: projectId scoping ───────────────────────────────────────────
	it("scopes ranking to projectId, and droppedNotReady reflects only that project", async () => {
		const otherProject = await seedProject(workspaceId, "OTHER");
		await seedIssue(workspaceId, projectId, userId, { title: "In target project" });
		await seedIssue(workspaceId, otherProject.id, userId, { title: "In other project" });

		const body = await callPrioritized({ projectId, includeNotReady: true });
		expect(body.error).toBeUndefined();
		const data = JSON.parse(body.result!.content[0].text) as { issues: Array<{ title: string }> };
		const titles = data.issues.map((i) => i.title);
		expect(titles).toContain("In target project");
		expect(titles).not.toContain("In other project");
	});

	it("degrades to the ranked not-ready list when nothing passes the bar (PROJ-738)", async () => {
		await seedIssue(workspaceId, projectId, userId, { title: "Not ready" });

		const body = await callPrioritized();
		expect(body.error).toBeUndefined();
		const data = JSON.parse(body.result!.content[0].text) as {
			issues: Array<{ title: string; needsGrooming?: boolean }>;
			droppedNotReady: number;
			degraded?: boolean;
		};
		expect(data.issues.map((i) => i.title)).toContain("Not ready");
		expect(data.issues.find((i) => i.title === "Not ready")?.needsGrooming).toBe(true);
		expect(data.droppedNotReady).toBe(1);
		expect(data.degraded).toBe(true);
	});

	it("computes droppedNotReady scoped to projectId", async () => {
		const otherProject = await seedProject(workspaceId, "OTHER");
		// Neither issue has a body, so both fail the definition-of-ready check.
		await seedIssue(workspaceId, projectId, userId, { title: "Not ready in target" });
		await seedIssue(workspaceId, otherProject.id, userId, { title: "Not ready in other" });

		const body = await callPrioritized({ projectId });
		expect(body.error).toBeUndefined();
		const data = JSON.parse(body.result!.content[0].text) as { droppedNotReady: number };
		expect(data.droppedNotReady).toBe(1);
	});

	it("workspace-wide behavior (no projectId) is unchanged", async () => {
		const otherProject = await seedProject(workspaceId, "OTHER");
		await seedIssue(workspaceId, projectId, userId, { title: "In target project" });
		await seedIssue(workspaceId, otherProject.id, userId, { title: "In other project" });

		const body = await callPrioritized({ includeNotReady: true });
		expect(body.error).toBeUndefined();
		const data = JSON.parse(body.result!.content[0].text) as { issues: Array<{ title: string }> };
		const titles = data.issues.map((i) => i.title);
		expect(titles).toContain("In target project");
		expect(titles).toContain("In other project");
	});
});

// PROJ-633: REST parity for get_prioritized_issues
describe("GET /api/issues/prioritized", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	let userId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture({ role: "owner" }));
	});

	async function getPrioritized(query: Record<string, string> = {}) {
		const qs = new URLSearchParams(query).toString();
		const res = await SELF.fetch(`http://localhost/api/issues/prioritized${qs ? `?${qs}` : ""}`, {
			headers: authHeaders(token, slug),
		});
		return { res, body: (await res.json()) as { issues: Array<{ title: string }> } };
	}

	it("ranks higher-priority issues first", async () => {
		await seedIssue(workspaceId, projectId, userId, { title: "Low prio", priority: "low" });
		await seedIssue(workspaceId, projectId, userId, { title: "High prio", priority: "high" });

		const { res, body } = await getPrioritized({ includeNotReady: "true" });
		expect(res.status).toBe(200);
		// Seeded low-first so a route that returned insertion order rather than the
		// service's ranking would fail here instead of passing by coincidence.
		expect(body.issues.map((i) => i.title)).toEqual(["High prio", "Low prio"]);
	});

	// Proves query-string coercion actually happens — a route that passed the raw
	// string "3" through unparsed would fail `typeof input.limit === "number"` and
	// silently fall back to the default of 10, returning all 5 seeded issues.
	it("limit is honoured", async () => {
		for (let i = 0; i < 5; i++) {
			await seedIssue(workspaceId, projectId, userId, { title: `Issue ${i}` });
		}

		const { res, body } = await getPrioritized({ limit: "3", includeNotReady: "true" });
		expect(res.status).toBe(200);
		expect(body.issues).toHaveLength(3);
	});

	it("projectId scopes results to that project", async () => {
		const otherProject = await seedProject(workspaceId, "OTHER");
		await seedIssue(workspaceId, projectId, userId, { title: "In target project" });
		await seedIssue(workspaceId, otherProject.id, userId, { title: "In other project" });

		const { res, body } = await getPrioritized({ projectId, includeNotReady: "true" });
		expect(res.status).toBe(200);
		const titles = body.issues.map((i) => i.title);
		expect(titles).toContain("In target project");
		expect(titles).not.toContain("In other project");
	});
});

describe("PROJ-712 — unrecognized MCP params are rejected, not silently dropped", () => {
	let token: string, slug: string, workspaceId: string, projectId: string, userId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture({
			role: "owner",
		}));
	});

	async function mcpCall(params: unknown) {
		return callMcpTool(workspaceId, token, slug, params);
	}

	it("list_issues rejects an unknown param instead of ignoring it", async () => {
		await seedIssue(workspaceId, projectId, userId, { title: "Some issue" });
		const res = await mcpCall({ name: "list_issues", arguments: { projectKey: projectId } });
		expect(res.error).toBeUndefined();
		expect(toolError(res)?.code).toBe("validation");
	});

	it("get_issue rejects an unknown param instead of ignoring it", async () => {
		const createResp = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "For get_issue" },
		});
		const { id } = JSON.parse(createResp.result!.content[0].text) as { id: string };

		const res = await mcpCall({ name: "get_issue", arguments: { id, bogus: "x" } });
		expect(res.error).toBeUndefined();
		expect(toolError(res)?.code).toBe("validation");
	});

	it("create_issue_link rejects an unknown param instead of ignoring it", async () => {
		const a = await mcpCall({ name: "create_issue", arguments: { projectId, title: "A" } });
		const b = await mcpCall({ name: "create_issue", arguments: { projectId, title: "B" } });
		const { id: aId } = JSON.parse(a.result!.content[0].text) as { id: string };
		const { id: bId } = JSON.parse(b.result!.content[0].text) as { id: string };

		const res = await mcpCall({
			name: "create_issue_link",
			arguments: { sourceIssueId: aId, targetIssueId: bId, type: "blocks", extra: "x" },
		});
		expect(res.error).toBeUndefined();
		expect(toolError(res)?.code).toBe("validation");
	});
});

describe("PROJ-713 — write tools resolve refs/keys server-side", () => {
	let token: string,
		slug: string,
		workspaceId: string,
		projectId: string,
		userId: string,
		projectKey: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture({
			role: "owner",
		}));
		const row = await env.DB.prepare("SELECT key FROM projects WHERE id = ?")
			.bind(projectId)
			.first<{ key: string }>();
		projectKey = row!.key;
	});

	async function mcpCall(params: unknown) {
		return callMcpTool(workspaceId, token, slug, params);
	}

	it("update_issue accepts a ref in place of id", async () => {
		const { number } = await seedIssue(workspaceId, projectId, userId, { title: "Ref update" });
		const ref = `${projectKey}-${number}`;

		const res = await mcpCall({
			name: "update_issue",
			arguments: { id: ref, title: "Renamed via ref" },
		});
		expect(res.error).toBeUndefined();

		const getRes = await mcpCall({ name: "get_issue", arguments: { ref } });
		const issue = JSON.parse(getRes.result!.content[0].text) as { title: string };
		expect(issue.title).toBe("Renamed via ref");
	});

	it("delete_issue accepts a ref in place of id", async () => {
		const { number } = await seedIssue(workspaceId, projectId, userId, { title: "Ref delete" });
		const ref = `${projectKey}-${number}`;

		const res = await mcpCall({ name: "delete_issue", arguments: { id: ref } });
		expect(res.error).toBeUndefined();

		const getRes = await mcpCall({ name: "get_issue", arguments: { ref } });
		expect(getRes.error).toBeUndefined();
		expect(toolError(getRes)?.code).toBe("not_found");
	});

	it("create_issue_link accepts refs for sourceIssueId/targetIssueId", async () => {
		const a = await seedIssue(workspaceId, projectId, userId, { title: "A" });
		const b = await seedIssue(workspaceId, projectId, userId, { title: "B" });

		const res = await mcpCall({
			name: "create_issue_link",
			arguments: {
				sourceIssueId: `${projectKey}-${a.number}`,
				targetIssueId: `${projectKey}-${b.number}`,
				type: "blocks",
			},
		});
		expect(res.error).toBeUndefined();

		const linksRes = await mcpCall({ name: "list_issue_links", arguments: { issueId: a.id } });
		const links = JSON.parse(linksRes.result!.content[0].text) as Array<{ linkedIssueId: string }>;
		expect(links.map((l) => l.linkedIssueId)).toEqual([b.id]);
	});

	it("create_issue accepts a project key in place of projectId", async () => {
		const res = await mcpCall({
			name: "create_issue",
			arguments: { projectId: projectKey, title: "Via project key" },
		});
		expect(res.error).toBeUndefined();
		const { id } = JSON.parse(res.result!.content[0].text) as { id: string };

		const getRes = await mcpCall({ name: "get_issue", arguments: { id, verbose: true } });
		const issue = JSON.parse(getRes.result!.content[0].text) as { project_id: string };
		expect(issue.project_id).toBe(projectId);
	});

	it("list_issues accepts a project key in place of projectId", async () => {
		await seedIssue(workspaceId, projectId, userId, { title: "In project" });

		const res = await mcpCall({ name: "list_issues", arguments: { projectId: projectKey } });
		expect(res.error).toBeUndefined();
		const page = JSON.parse(res.result!.content[0].text) as { items: Array<{ title: string }> };
		expect(page.items.map((i) => i.title)).toContain("In project");
	});

	it("an unresolvable ref returns NotFoundError, not a silent empty result", async () => {
		const res = await mcpCall({ name: "update_issue", arguments: { id: "NOPE-1", title: "x" } });
		expect(res.error).toBeUndefined();
		expect(toolError(res)?.code).toBe("not_found");
	});

	it("an unresolvable project key returns NotFoundError, not a silent empty result", async () => {
		const res = await mcpCall({
			name: "create_issue",
			arguments: { projectId: "NOPE", title: "x" },
		});
		expect(res.error).toBeUndefined();
		expect(toolError(res)?.code).toBe("not_found");
	});

	it("update_issue with a parentId ref to an invisible project fails the same as an unresolvable ref", async () => {
		const roles = await seedWorkspaceRoles();
		const writableProject = await seedProject(roles.workspace.id, "WRIT");
		await seedGroupGrant(roles.workspace.id, roles.member.user.id, writableProject.id, "member");
		const hiddenProject = await seedProject(roles.workspace.id, "HIDE");

		const mine = await seedIssue(roles.workspace.id, writableProject.id, roles.owner.user.id, {
			title: "Mine",
		});
		const hidden = await seedIssue(roles.workspace.id, hiddenProject.id, roles.owner.user.id, {
			title: "Hidden",
		});

		const missingRes = await callMcpTool(
			roles.workspace.id,
			roles.member.token,
			roles.workspace.slug,
			{
				name: "update_issue",
				arguments: { id: mine.id, parentId: crypto.randomUUID() },
			}
		);
		const invisibleRes = await callMcpTool(
			roles.workspace.id,
			roles.member.token,
			roles.workspace.slug,
			{ name: "update_issue", arguments: { id: mine.id, parentId: hidden.id } }
		);

		expect(missingRes.error).toBeUndefined();
		expect(invisibleRes.error).toBeUndefined();
		const missingErr = toolError(missingRes);
		const invisibleErr = toolError(invisibleRes);
		expect(missingErr).toBeDefined();
		expect(invisibleErr?.code).toBe(missingErr?.code);
		expect(invisibleErr?.message).toBe(missingErr?.message);
		expect(invisibleErr?.hint).toBe(missingErr?.hint);
	});

	it("list_issues with a project key the caller can't see returns an empty page, not a 404, same as a nonexistent key", async () => {
		const roles = await seedWorkspaceRoles();
		const hiddenProject = await seedProject(roles.workspace.id, "HIDE");
		await seedIssue(roles.workspace.id, hiddenProject.id, roles.owner.user.id, {
			title: "Hidden",
		});

		const nonexistentRes = await callMcpTool(
			roles.workspace.id,
			roles.member.token,
			roles.workspace.slug,
			{ name: "list_issues", arguments: { projectId: "NOPE" } }
		);
		const invisibleRes = await callMcpTool(
			roles.workspace.id,
			roles.member.token,
			roles.workspace.slug,
			{ name: "list_issues", arguments: { projectId: "HIDE" } }
		);

		expect(nonexistentRes.error).toBeUndefined();
		expect(invisibleRes.error).toBeUndefined();
		const nonexistentPage = JSON.parse(nonexistentRes.result!.content[0].text) as {
			items: unknown[];
		};
		const invisiblePage = JSON.parse(invisibleRes.result!.content[0].text) as { items: unknown[] };
		expect(nonexistentPage.items).toEqual([]);
		expect(invisiblePage.items).toEqual([]);
	});

	it("search_issues with a visible project key returns matching results", async () => {
		const createRes = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Findable via key search" },
		});
		expect(createRes.error).toBeUndefined();

		const res = await mcpCall({
			name: "search_issues",
			arguments: { query: "Findable", projectId: projectKey },
		});
		expect(res.error).toBeUndefined();
		const results = (JSON.parse(res.result!.content[0].text) as { items: Array<{ title: string }> })
			.items;
		expect(results.map((r) => r.title)).toContain("Findable via key search");
	});

	it("get_prioritized_issues with a visible project key returns results", async () => {
		await seedIssue(workspaceId, projectId, userId, {
			title: "Prioritizable",
			priority: "urgent",
		});

		const res = await mcpCall({
			name: "get_prioritized_issues",
			arguments: { projectId: projectKey, includeNotReady: true },
		});
		expect(res.error).toBeUndefined();
		const { issues } = JSON.parse(res.result!.content[0].text) as {
			issues: Array<{ title: string }>;
		};
		expect(issues.map((i) => i.title)).toContain("Prioritizable");
	});

	it("list_issues rejects an unrecognized param with the field name in the error", async () => {
		const res = await mcpCall({
			name: "list_issues",
			arguments: { parentRef: "PROJ-1" },
		});
		expect(res.error).toBeUndefined();
		expect(toolError(res)?.code).toBe("validation");
		const err = toolError(res);
		expect(`${err?.message} ${JSON.stringify(err?.fields)} ${err?.hint}`).toContain("parentRef");
	});
});

// PROJ-785: assigneeId must reference a member of the issue's workspace.
describe("Issues — assignee workspace membership (PROJ-785)", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, projectId } = await seedOwnerProjectFixture());
	});

	async function mcpCall(params: unknown) {
		return callMcpTool(workspaceId, token, slug, params);
	}

	it("REST POST rejects an assigneeId from another workspace with 400", async () => {
		const otherFixture = await seedFixture();
		const res = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Bad assignee", assigneeId: otherFixture.user.id }),
		});
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: { fieldErrors: Record<string, string[]> } };
		expect(body.error.fieldErrors.assigneeId).toBeDefined();
	});

	it("REST POST accepts an assigneeId that is a real workspace member", async () => {
		const assignee = await seedUser("proj785-member@example.com");
		await seedMember(workspaceId, assignee.id);
		const res = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Good assignee", assigneeId: assignee.id }),
		});
		expect(res.status).toBe(201);
	});

	it("REST PATCH rejects reassigning to a user from another workspace with 400", async () => {
		const otherFixture = await seedFixture();
		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "To reassign" }),
		});
		const { id } = (await createRes.json()) as { id: string };

		const patchRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ assigneeId: otherFixture.user.id }),
		});
		expect(patchRes.status).toBe(400);
	});

	it("REST PATCH null clears the assignee without a membership check", async () => {
		const assignee = await seedUser("proj785-clear@example.com");
		await seedMember(workspaceId, assignee.id);
		const createRes = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "Will be cleared", assigneeId: assignee.id }),
		});
		const { id } = (await createRes.json()) as { id: string };

		const patchRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ assigneeId: null }),
		});
		expect(patchRes.status).toBe(200);

		const getRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as { assignee_id: string | null };
		expect(issue.assignee_id).toBeNull();
	});

	it("MCP create_issue rejects an assigneeId from another workspace", async () => {
		const otherFixture = await seedFixture();
		const res = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Bad assignee via MCP", assigneeId: otherFixture.user.id },
		});
		expect(res.error).toBeUndefined();
		expect(toolError(res)?.code).toBe("validation");
		expect(toolError(res)?.fields?.assigneeId).toBeDefined();
	});

	it("MCP create_issue accepts a real workspace member as assignee", async () => {
		const assignee = await seedUser("proj785-mcp-member@example.com");
		await seedMember(workspaceId, assignee.id);
		const res = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Good assignee via MCP", assigneeId: assignee.id },
		});
		expect(res.error).toBeUndefined();
	});

	it("MCP update_issue rejects reassigning to a user from another workspace", async () => {
		const otherFixture = await seedFixture();
		const createResp = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "To reassign via MCP" },
		});
		const { id } = JSON.parse(createResp.result!.content[0].text) as { id: string };

		const res = await mcpCall({
			name: "update_issue",
			arguments: { id, assigneeId: otherFixture.user.id },
		});
		expect(res.error).toBeUndefined();
		expect(toolError(res)?.code).toBe("validation");
		expect(toolError(res)?.fields?.assigneeId).toBeDefined();
	});

	it("MCP update_issue null clears the assignee without a membership check", async () => {
		const assignee = await seedUser("proj785-mcp-clear@example.com");
		await seedMember(workspaceId, assignee.id);
		const createResp = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Will be cleared via MCP", assigneeId: assignee.id },
		});
		const { id } = JSON.parse(createResp.result!.content[0].text) as { id: string };

		const res = await mcpCall({
			name: "update_issue",
			arguments: { id, assigneeId: null },
		});
		expect(res.error).toBeUndefined();

		const getRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await getRes.json()) as { assignee_id: string | null };
		expect(issue.assignee_id).toBeNull();
	});
});

// Multiple assignees (Dec 2026): assigneeIds on create/update, assignee=me
// matching any assignee, the assignees array on reads, join rows cleaned on
// delete. issues.assignee_id stays the first assignee throughout.
describe("Issues — multiple assignees", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	let userId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture({
			role: "owner",
		}));
	});

	async function mcpCall(params: unknown) {
		return callMcpTool(workspaceId, token, slug, params);
	}

	async function member(email: string) {
		const user = await seedUser(email);
		await seedMember(workspaceId, user.id);
		return user;
	}

	async function createIssue(body: Record<string, unknown>) {
		const res = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, ...body }),
		});
		return { status: res.status, json: (await res.json()) as Record<string, unknown> };
	}

	async function getIssue(id: string) {
		const res = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		return (await res.json()) as {
			assignee_id: string | null;
			assignee_name: string | null;
			assignees: Array<{ id: string; name: string | null }>;
		};
	}

	it("REST POST with assigneeIds stores the set in order and mirrors the first as assignee_id", async () => {
		const a = await member("multi-a@example.com");
		const b = await member("multi-b@example.com");
		const { status, json } = await createIssue({
			title: "Two assignees",
			assigneeIds: [a.id, b.id],
		});
		expect(status).toBe(201);
		const issue = await getIssue(json.id as string);
		expect(issue.assignees).toEqual([
			{ id: a.id, name: "Test User" },
			{ id: b.id, name: "Test User" },
		]);
		expect(issue.assignee_id).toBe(a.id);
		// assignee_name is a list-shape field; on a single get the names live in
		// the assignees array above.
	});

	it("REST POST rejects an assigneeIds entry from another workspace with 400", async () => {
		const a = await member("multi-ok@example.com");
		const otherFixture = await seedFixture();
		const { status, json } = await createIssue({
			title: "Bad assigneeIds",
			assigneeIds: [a.id, otherFixture.user.id],
		});
		expect(status).toBe(400);
		const body = json as { error: { fieldErrors: Record<string, string[]> } };
		expect(body.error.fieldErrors.assigneeIds).toBeDefined();
	});

	it("REST POST with both assigneeIds and assigneeId lets assigneeIds govern", async () => {
		const a = await member("multi-gov-a@example.com");
		const b = await member("multi-gov-b@example.com");
		const { json } = await createIssue({
			title: "assigneeIds governs",
			assigneeId: a.id,
			assigneeIds: [b.id],
		});
		const issue = await getIssue(json.id as string);
		expect(issue.assignees).toEqual([{ id: b.id, name: "Test User" }]);
		expect(issue.assignee_id).toBe(b.id);
	});

	it("REST POST with a lone assigneeId still populates the assignees array", async () => {
		const a = await member("multi-legacy@example.com");
		const { json } = await createIssue({ title: "Legacy single", assigneeId: a.id });
		const issue = await getIssue(json.id as string);
		expect(issue.assignees).toEqual([{ id: a.id, name: "Test User" }]);
		expect(issue.assignee_id).toBe(a.id);
	});

	it("REST PATCH assigneeIds replaces the set, in the given order", async () => {
		const a = await member("multi-replace-a@example.com");
		const b = await member("multi-replace-b@example.com");
		const { json } = await createIssue({ title: "To replace", assigneeIds: [a.id] });
		const id = json.id as string;
		const patchRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ assigneeIds: [b.id, a.id] }),
		});
		expect(patchRes.status).toBe(200);
		const issue = await getIssue(id);
		expect(issue.assignees.map((r) => r.id)).toEqual([b.id, a.id]);
		expect(issue.assignee_id).toBe(b.id);
	});

	it("REST PATCH assigneeIds [] clears all assignees", async () => {
		const a = await member("multi-clear-a@example.com");
		const b = await member("multi-clear-b@example.com");
		const { json } = await createIssue({ title: "To clear", assigneeIds: [a.id, b.id] });
		const id = json.id as string;
		const patchRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ assigneeIds: [] }),
		});
		expect(patchRes.status).toBe(200);
		const issue = await getIssue(id);
		expect(issue.assignees).toEqual([]);
		expect(issue.assignee_id).toBeNull();
	});

	it("REST PATCH removing one assignee keeps the other", async () => {
		const a = await member("multi-keep-a@example.com");
		const b = await member("multi-keep-b@example.com");
		const { json } = await createIssue({ title: "Drop one", assigneeIds: [a.id, b.id] });
		const id = json.id as string;
		const patchRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ assigneeIds: [a.id] }),
		});
		expect(patchRes.status).toBe(200);
		const issue = await getIssue(id);
		expect(issue.assignees.map((r) => r.id)).toEqual([a.id]);
		expect(issue.assignee_id).toBe(a.id);
	});

	it("REST PATCH keeps an assignee who has left the workspace and still adds a new one", async () => {
		const gone = await member("multi-gone@example.com");
		const fresh = await member("multi-fresh@example.com");
		const { json } = await createIssue({ title: "Left the team", assigneeIds: [gone.id] });
		const id = json.id as string;
		await env.DB.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
			.bind(workspaceId, gone.id)
			.run();

		const patchRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ assigneeIds: [gone.id, fresh.id] }),
		});
		expect(patchRes.status).toBe(200);
		expect((await getIssue(id)).assignees.map((r) => r.id)).toEqual([gone.id, fresh.id]);
	});

	it("REST PATCH still rejects adding a non-member who was not already assigned", async () => {
		const otherFixture = await seedFixture();
		const { json } = await createIssue({ title: "No outsiders", assigneeIds: [userId] });
		const patchRes = await SELF.fetch(`http://localhost/api/issues/${json.id as string}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ assigneeIds: [userId, otherFixture.user.id] }),
		});
		expect(patchRes.status).toBe(400);
	});

	it("REST PATCH assigneeId null clears the whole set", async () => {
		const a = await member("multi-null-a@example.com");
		const b = await member("multi-null-b@example.com");
		const { json } = await createIssue({ title: "Null clears", assigneeIds: [a.id, b.id] });
		const id = json.id as string;
		const patchRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ assigneeId: null }),
		});
		expect(patchRes.status).toBe(200);
		const issue = await getIssue(id);
		expect(issue.assignees).toEqual([]);
		expect(issue.assignee_id).toBeNull();
	});

	it("assignee=me matches when the caller is the second assignee", async () => {
		const other = await member("multi-me-other@example.com");
		const { json: mine } = await createIssue({
			title: "Mine as second",
			assigneeIds: [other.id, userId],
		});
		const { json: theirs } = await createIssue({
			title: "Not mine",
			assigneeIds: [other.id],
		});
		const res = await SELF.fetch("http://localhost/api/issues?assignee=me", {
			headers: authHeaders(token, slug),
		});
		const page = (await res.json()) as { items: Array<{ id: string }> };
		const ids = page.items.map((i) => i.id);
		expect(ids).toContain(mine.id as string);
		expect(ids).not.toContain(theirs.id as string);
	});

	it("list items carry the assignees array", async () => {
		const a = await member("multi-list-a@example.com");
		const b = await member("multi-list-b@example.com");
		const { json } = await createIssue({ title: "Listed", assigneeIds: [a.id, b.id] });
		const res = await SELF.fetch("http://localhost/api/issues", {
			headers: authHeaders(token, slug),
		});
		const page = (await res.json()) as {
			items: Array<{ id: string; assignees: Array<{ id: string }> }>;
		};
		const item = page.items.find((i) => i.id === (json.id as string));
		expect(item?.assignees.map((r) => r.id)).toEqual([a.id, b.id]);
	});

	it("DELETE removes the issue's join rows", async () => {
		const a = await member("multi-del-a@example.com");
		const b = await member("multi-del-b@example.com");
		const { json } = await createIssue({ title: "To delete", assigneeIds: [a.id, b.id] });
		const id = json.id as string;
		const delRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "DELETE",
			headers: authHeaders(token, slug),
		});
		expect(delRes.status).toBe(200);
		const rows = await env.DB.prepare("SELECT user_id FROM issue_assignees WHERE issue_id = ?")
			.bind(id)
			.all<{ user_id: string }>();
		expect(rows.results).toHaveLength(0);
	});

	it("MCP create_issue with assigneeIds returns both assignees on get_issue", async () => {
		const a = await member("multi-mcp-a@example.com");
		const b = await member("multi-mcp-b@example.com");
		const createResp = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "MCP multi", assigneeIds: [a.id, b.id] },
		});
		expect(createResp.error).toBeUndefined();
		const created = JSON.parse(createResp.result!.content[0].text) as { id: string };
		const getResp = await mcpCall({ name: "get_issue", arguments: { id: created.id } });
		expect(getResp.error).toBeUndefined();
		const issue = JSON.parse(getResp.result!.content[0].text) as {
			assignees: Array<{ id: string }>;
		};
		expect(issue.assignees.map((r) => r.id)).toEqual([a.id, b.id]);
	});

	it("MCP update_issue with assigneeIds replaces the set", async () => {
		const a = await member("multi-mcp-up-a@example.com");
		const b = await member("multi-mcp-up-b@example.com");
		const createResp = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "MCP replace", assigneeIds: [a.id] },
		});
		const created = JSON.parse(createResp.result!.content[0].text) as { id: string };
		const updateResp = await mcpCall({
			name: "update_issue",
			arguments: { id: created.id, assigneeIds: [b.id, a.id] },
		});
		expect(updateResp.error).toBeUndefined();
		const getResp = await mcpCall({ name: "get_issue", arguments: { id: created.id } });
		const issue = JSON.parse(getResp.result!.content[0].text) as {
			assignees: Array<{ id: string }>;
		};
		expect(issue.assignees.map((r) => r.id)).toEqual([b.id, a.id]);
	});

	async function updateActivityDiff(id: string) {
		const row = await env.DB.prepare(
			"SELECT diff FROM activity WHERE entity_id = ? AND entity_type = 'issue' AND action = 'updated' ORDER BY created_at DESC, rowid DESC LIMIT 1"
		)
			.bind(id)
			.first<{ diff: string | null }>();
		return JSON.parse(row?.diff ?? "{}") as Record<string, unknown>;
	}

	async function patchIssue(id: string, body: Record<string, unknown>) {
		const res = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify(body),
		});
		expect(res.status).toBe(200);
	}

	it("a lone assigneeId replaces the set and the activity records who was removed (PROJ-1124)", async () => {
		const a = await member("lone-a@example.com");
		const b = await member("lone-b@example.com");
		const c = await member("lone-c@example.com");
		const { json } = await createIssue({ title: "Lone replace", assigneeIds: [a.id, b.id] });
		const id = json.id as string;
		await patchIssue(id, { assigneeId: c.id });
		const issue = await getIssue(id);
		expect(issue.assignees.map((r) => r.id)).toEqual([c.id]);
		const diff = await updateActivityDiff(id);
		expect(diff.addedAssigneeIds).toEqual([c.id]);
		expect([...(diff.removedAssigneeIds as string[])].sort()).toEqual([a.id, b.id].sort());
	});

	it("a lone assigneeId matching one current assignee records only the other as removed (PROJ-1124)", async () => {
		const a = await member("lone-keep-a@example.com");
		const b = await member("lone-keep-b@example.com");
		const { json } = await createIssue({ title: "Lone keep", assigneeIds: [a.id, b.id] });
		const id = json.id as string;
		await patchIssue(id, { assigneeId: a.id });
		const diff = await updateActivityDiff(id);
		expect(diff.removedAssigneeIds).toEqual([b.id]);
		expect(diff.addedAssigneeIds).toBeUndefined();
	});

	it("an update that leaves the assignee set alone records no assignee set keys (PROJ-1124)", async () => {
		const a = await member("lone-none-a@example.com");
		const { json } = await createIssue({ title: "Untouched", assigneeIds: [a.id] });
		const id = json.id as string;
		await patchIssue(id, { title: "Renamed" });
		let diff = await updateActivityDiff(id);
		expect(diff.addedAssigneeIds).toBeUndefined();
		expect(diff.removedAssigneeIds).toBeUndefined();
		await patchIssue(id, { assigneeIds: [a.id] });
		diff = await updateActivityDiff(id);
		expect(diff.addedAssigneeIds).toBeUndefined();
		expect(diff.removedAssigneeIds).toBeUndefined();
	});
});

describe("PROJ-931 — compact MCP responses", () => {
	let token: string, slug: string, workspaceId: string, projectId: string, userId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture({
			role: "owner",
		}));
	});

	async function mcpCall(params: unknown) {
		return callMcpTool(workspaceId, token, slug, params);
	}

	it("MCP tool result text is minified (no pretty-printing whitespace)", async () => {
		await seedIssue(workspaceId, projectId, userId, { title: "Minified check" });
		const res = await mcpCall({ name: "list_issues", arguments: {} });
		expect(res.error).toBeUndefined();
		const text = res.result!.content[0].text;
		expect(text).not.toContain("\n");
		expect(text).not.toContain("  ");
		expect(JSON.parse(text)).toBeTruthy();
	});

	it("REST get_issue is still pretty-shaped (unaffected) and keeps null/empty fields", async () => {
		const { id } = await seedIssue(workspaceId, projectId, userId, { title: "REST unaffected" });
		const res = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		const issue = (await res.json()) as Record<string, unknown>;
		// REST keeps the full shape: empty/null fields are still present.
		expect(issue.links).toEqual([]);
		expect(issue.customFields).toEqual([]);
		expect(issue).toHaveProperty("sprint_id", null);
		expect(issue).toHaveProperty("assignee_id", null);
		expect(issue).toHaveProperty("parent_id", null);
	});

	it("get_issue omits empty links/rollup/customFields and null sprint/assignee/parent/labels by default", async () => {
		const { id } = await seedIssue(workspaceId, projectId, userId, { title: "Compact me" });
		const res = await mcpCall({ name: "get_issue", arguments: { id } });
		expect(res.error).toBeUndefined();
		const issue = JSON.parse(res.result!.content[0].text) as Record<string, unknown>;
		expect(issue).not.toHaveProperty("links");
		expect(issue).not.toHaveProperty("rollup");
		expect(issue).not.toHaveProperty("customFields");
		expect(issue).not.toHaveProperty("sprint_id");
		expect(issue).not.toHaveProperty("assignee_id");
		expect(issue).not.toHaveProperty("parent_id");
		expect(issue).not.toHaveProperty("labels");
		// Non-empty/non-default fields survive untouched.
		expect(issue.title).toBe("Compact me");
	});

	it("get_issue with verbose:true restores the full shape", async () => {
		const { id } = await seedIssue(workspaceId, projectId, userId, { title: "Verbose me" });
		const res = await mcpCall({ name: "get_issue", arguments: { id, verbose: true } });
		expect(res.error).toBeUndefined();
		const issue = JSON.parse(res.result!.content[0].text) as Record<string, unknown>;
		expect(issue).toHaveProperty("links", []);
		expect(issue).toHaveProperty("rollup");
		expect(issue).toHaveProperty("customFields", []);
		expect(issue).toHaveProperty("sprint_id", null);
		expect(issue).toHaveProperty("assignee_id", null);
		expect(issue).toHaveProperty("parent_id", null);
	});

	it("get_issue keeps non-empty links/customFields/rollup/assignee/parent/labels", async () => {
		const assignee = await seedUser("proj931-assignee@example.com");
		await seedMember(workspaceId, assignee.id);
		const parent = await seedIssue(workspaceId, projectId, userId, { title: "Parent" });
		const field = await seedCustomFieldDef(workspaceId, { key: "proj931_cf", type: "text" });
		const { id: childId } = await seedIssue(workspaceId, projectId, userId, {
			title: "Child with everything",
			assigneeId: assignee.id,
			parentId: parent.id,
		});
		await seedCustomFieldValue(childId, field.id, "hello");
		await mcpCall({
			name: "update_issue",
			arguments: { id: childId, labels: ["bug"] },
		});
		await seedIssue(workspaceId, projectId, userId, { title: "Grandchild", parentId: parent.id });

		const parentRes = await mcpCall({ name: "get_issue", arguments: { id: parent.id } });
		const parentIssue = JSON.parse(parentRes.result!.content[0].text) as Record<string, unknown>;
		expect(parentIssue.rollup).toEqual({
			total: 2,
			byStatus: { backlog: 2 },
			done: 0,
			remaining: 2,
		});

		const childRes = await mcpCall({ name: "get_issue", arguments: { id: childId } });
		const child = JSON.parse(childRes.result!.content[0].text) as Record<string, unknown>;
		expect(child.assignee_id).toBe(assignee.id);
		expect(child.parent_id).toBe(parent.id);
		expect(child.customFields).toEqual([
			expect.objectContaining({ key: "proj931_cf", value: "hello" }),
		]);
		expect(child.labels).toEqual(["bug"]);
	});

	it("list_issues items are compacted the same way as get_issue", async () => {
		await seedIssue(workspaceId, projectId, userId, { title: "Compact list item" });
		const res = await mcpCall({ name: "list_issues", arguments: { includeRollups: true } });
		expect(res.error).toBeUndefined();
		const page = JSON.parse(res.result!.content[0].text) as { items: Record<string, unknown>[] };
		expect(page.items[0]).not.toHaveProperty("rollup");
		expect(page.items[0]).not.toHaveProperty("customFields");
		expect(page.items[0]).not.toHaveProperty("assignee_id");
	});

	it("fields:[...] returns only the named fields", async () => {
		const { id } = await seedIssue(workspaceId, projectId, userId, {
			title: "Fields test",
			priority: "high",
		});
		const res = await mcpCall({
			name: "get_issue",
			arguments: { id, fields: ["id", "title", "priority"] },
		});
		expect(res.error).toBeUndefined();
		const issue = JSON.parse(res.result!.content[0].text) as Record<string, unknown>;
		expect(Object.keys(issue).sort()).toEqual(["id", "priority", "title", "version"]);
		expect(issue.title).toBe("Fields test");
	});

	it("get_issues fetches up to 50 issues in one call by ref and id", async () => {
		const a = await seedIssue(workspaceId, projectId, userId, { title: "Batch A" });
		const b = await seedIssue(workspaceId, projectId, userId, { title: "Batch B" });
		const row = await env.DB.prepare("SELECT key FROM projects WHERE id = ?")
			.bind(projectId)
			.first<{ key: string }>();
		const ref = `${row!.key}-${a.number}`;

		const res = await mcpCall({ name: "get_issues", arguments: { refs: [ref], ids: [b.id] } });
		expect(res.error).toBeUndefined();
		const data = JSON.parse(res.result!.content[0].text) as { items: Array<{ title: string }> };
		const titles = data.items.map((i) => i.title).sort();
		expect(titles).toEqual(["Batch A", "Batch B"]);
	});

	it("fields:[...] always returns every named key: real value, or null when unset", async () => {
		const { id } = await seedIssue(workspaceId, projectId, userId, { title: "Null fields test" });
		const res = await mcpCall({
			name: "get_issue",
			arguments: { id, fields: ["id", "assignee_id", "sprint_id", "links", "rollup"] },
		});
		expect(res.error).toBeUndefined();
		const issue = JSON.parse(res.result!.content[0].text) as Record<string, unknown>;
		expect(Object.keys(issue).sort()).toEqual([
			"assignee_id",
			"id",
			"links",
			"rollup",
			"sprint_id",
			"version",
		]);
		expect(issue.assignee_id).toBeNull();
		expect(issue.sprint_id).toBeNull();
		// Requested fields keep their real value — empty/zero is not the same as absent.
		expect(issue.links).toEqual([]);
		expect(issue.rollup).toMatchObject({ total: 0 });
		expect(issue.id).toBe(id);
	});

	it("get_issues rejects more than 50 combined ids", async () => {
		const ids = Array.from({ length: 51 }, () => crypto.randomUUID());
		const res = await mcpCall({ name: "get_issues", arguments: { ids } });
		expect(res.error).toBeUndefined();
		expect(toolError(res)?.code).toBe("validation");
	});

	it("get_issues preserves request order and reports unresolved/invisible refs+ids as missing", async () => {
		const a = await seedIssue(workspaceId, projectId, userId, { title: "Order A" });
		const b = await seedIssue(workspaceId, projectId, userId, { title: "Order B" });
		const row = await env.DB.prepare("SELECT key FROM projects WHERE id = ?")
			.bind(projectId)
			.first<{ key: string }>();
		const refA = `${row!.key}-${a.number}`;
		const missingRef = `${row!.key}-999999`;
		const missingId = crypto.randomUUID();

		const res = await mcpCall({
			name: "get_issues",
			arguments: { refs: [missingRef, refA], ids: [missingId, b.id] },
		});
		expect(res.error).toBeUndefined();
		const data = JSON.parse(res.result!.content[0].text) as {
			items: Array<{ id: string }>;
			missing: string[];
		};
		expect(data.items.map((i) => i.id)).toEqual([a.id, b.id]);
		expect(data.missing).toEqual([missingRef, missingId]);
	});

	it("every compacting tool's description states the omission contract", () => {
		for (const name of ["get_issue", "list_issues", "get_issues"]) {
			const tool = issuesTools.find((t) => t.name === name);
			expect(tool?.description).toContain(
				"Omitted keys are null/empty/false; pass verbose:true for the raw shape."
			);
		}
	});

	it("verbose/fields wrong types are rejected with a validation tool error before reaching the service", async () => {
		const { id } = await seedIssue(workspaceId, projectId, userId, { title: "Bad opts" });
		const errorCode = (res: unknown) => toolError(res)?.code;

		const badVerbose = await mcpCall({ name: "get_issue", arguments: { id, verbose: "yes" } });
		expect(errorCode(badVerbose)).toBe("validation");

		const badFields = await mcpCall({ name: "get_issue", arguments: { id, fields: "nope" } });
		expect(errorCode(badFields)).toBe("validation");

		const badFieldsList = await mcpCall({
			name: "list_issues",
			arguments: { fields: [1, 2] },
		});
		expect(errorCode(badFieldsList)).toBe("validation");
	});

	it("REST GET /api/issues/batch has parity with the MCP get_issues tool", async () => {
		const a = await seedIssue(workspaceId, projectId, userId, { title: "REST Batch A" });
		const b = await seedIssue(workspaceId, projectId, userId, { title: "REST Batch B" });
		const res = await SELF.fetch(`http://localhost/api/issues/batch?ids=${a.id},${b.id}`, {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(200);
		const data = (await res.json()) as { items: Array<{ title: string }> };
		expect(data.items.map((i) => i.title).sort()).toEqual(["REST Batch A", "REST Batch B"]);
	});

	it("PROJ-931: get_issue MCP bytes drop by at least 40% vs the full pretty shape", async () => {
		// A "typical" seeded issue per the ticket: no assignee, no custom fields, no
		// children/parent, no links — exactly the empty/default fields PROJ-931 targets.
		const { id } = await seedIssue(workspaceId, projectId, userId, {
			title: "A typical seeded issue for byte measurement",
			priority: "high",
		});

		// "Before": the full shape, pretty-printed — what every MCP tool result looked like
		// pre-PROJ-931 (REST returns exactly this shape and formatting is reproduced here).
		const restRes = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		const fullIssue = await restRes.json();
		const beforeBytes = JSON.stringify(fullIssue, null, 2).length;

		// "After": the actual MCP get_issue tool result (minified + compacted).
		const mcpRes = await mcpCall({ name: "get_issue", arguments: { id } });
		const afterBytes = mcpRes.result!.content[0].text.length;

		const reduction = (beforeBytes - afterBytes) / beforeBytes;
		console.log(`PROJ-931 get_issue bytes: before=${beforeBytes} after=${afterBytes}`);
		expect(reduction).toBeGreaterThanOrEqual(0.4);
		// Omission must pull its own weight, not hide behind minification alone.
		expect(afterBytes).toBeLessThan(JSON.stringify(fullIssue).length * 0.8);
	});

	async function projectKey() {
		const row = await env.DB.prepare("SELECT key FROM projects WHERE id = ?")
			.bind(projectId)
			.first<{ key: string }>();
		return row!.key;
	}

	it("get_issues resolves zero-padded refs like get_issue does", async () => {
		const a = await seedIssue(workspaceId, projectId, userId, { title: "Padded" });
		const padded = `${await projectKey()}-00${a.number}`;
		const res = await mcpCall({ name: "get_issues", arguments: { refs: [padded] } });
		const data = JSON.parse(res.result!.content[0].text) as {
			items: Array<{ id: string }>;
			missing: string[];
		};
		expect(data.items.map((i) => i.id)).toEqual([a.id]);
		expect(data.missing).toEqual([]);
	});

	it("PROJ-1000: list_issues open:true drops done/cancelled, and children carry parent_ref", async () => {
		const key = await projectKey();
		const parent = await seedIssue(workspaceId, projectId, userId, { title: "Open parent" });
		await seedIssue(workspaceId, projectId, userId, {
			title: "Open child",
			status: "todo",
			parentId: parent.id,
		});
		await seedIssue(workspaceId, projectId, userId, { title: "Finished", status: "done" });
		await seedIssue(workspaceId, projectId, userId, { title: "Dropped", status: "cancelled" });

		const res = await mcpCall({ name: "list_issues", arguments: { open: true } });
		const data = JSON.parse(res.result!.content[0].text) as {
			items: Array<{ title: string; parent?: string; status: string }>;
			total: number;
		};
		const titles = data.items.map((i) => i.title);
		expect(titles).toContain("Open child");
		expect(titles).not.toContain("Finished");
		expect(titles).not.toContain("Dropped");
		expect(data.total).toBe(data.items.length);
		expect(data.items.find((i) => i.title === "Open child")?.parent).toBe(
			`${key}-${parent.number}`
		);
		expect(data.items.find((i) => i.title === "Open parent")).not.toHaveProperty("parent");

		const conflict = await mcpCall({
			name: "list_issues",
			arguments: { open: true, category: "done" },
		});
		expect(JSON.stringify(conflict)).toContain("open cannot be combined with category");
	});

	it("PROJ-999: create_issue takes a type by key/name; unknown or conflicting types are errors", async () => {
		const bug = await seedTaskType(workspaceId, { key: "bug", name: "Bug" });
		const epic = await seedTaskType(workspaceId, { key: "epic", name: "Epic" });

		const created = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Typed", type: "BUG" },
		});
		expect(created.error).toBeUndefined();
		const issue = JSON.parse(created.result!.content[0].text) as { id: string };
		const row = await env.DB.prepare("SELECT type_id FROM issues WHERE id = ?")
			.bind(issue.id)
			.first<{ type_id: string }>();
		expect(row?.type_id).toBe(bug.id);

		await seedTaskType(workspaceId, { key: "story", name: "bug" });
		const keyWins = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Key wins", type: "bug" },
		});
		const keyWinsIssue = JSON.parse(keyWins.result!.content[0].text) as { id: string };
		const keyWinsRow = await env.DB.prepare("SELECT type_id FROM issues WHERE id = ?")
			.bind(keyWinsIssue.id)
			.first<{ type_id: string }>();
		expect(keyWinsRow?.type_id).toBe(bug.id);

		const unknown = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Typo", type: "bgu" },
		});
		expect(unknown.result!.content[0].text).toContain("Valid: bug, epic, story");

		const conflict = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Clash", type: "bug", typeId: epic.id },
		});
		expect(JSON.stringify(conflict)).toContain("conflicts with typeId");
	});

	it("PROJ-994: get_issues accepts refs in ids, in order, and reports misses as given", async () => {
		const key = await projectKey();
		const a = await seedIssue(workspaceId, projectId, userId, { title: "In ids A" });
		const b = await seedIssue(workspaceId, projectId, userId, { title: "In ids B" });
		const gone = crypto.randomUUID();
		const goneRef = `${key}-999999`;
		const res = await mcpCall({
			name: "get_issues",
			arguments: { ids: [b.id, `${key}-00${a.number}`, goneRef, gone] },
		});
		const data = JSON.parse(res.result!.content[0].text) as {
			items: Array<{ id: string }>;
			missing: string[];
		};
		expect(data.items.map((i) => i.id)).toEqual([b.id, a.id]);
		expect(data.missing.sort()).toEqual([gone, goneRef].sort());
	});

	it("get_issues lists a repeated missing ref once", async () => {
		const ref = `${await projectKey()}-999999`;
		const res = await mcpCall({ name: "get_issues", arguments: { refs: [ref, ref] } });
		const data = JSON.parse(res.result!.content[0].text) as { missing: string[] };
		expect(data.missing).toEqual([ref]);
	});

	it("get_issues omits body unless includeBody:true", async () => {
		const a = await seedIssue(workspaceId, projectId, userId, { title: "Bodied" });
		await env.DB.prepare("UPDATE issues SET body = ? WHERE id = ?").bind("hello", a.id).run();
		const without = await mcpCall({ name: "get_issues", arguments: { ids: [a.id] } });
		const w = JSON.parse(without.result!.content[0].text) as { items: Record<string, unknown>[] };
		expect(w.items[0]).not.toHaveProperty("body");
		const withBody = await mcpCall({
			name: "get_issues",
			arguments: { ids: [a.id], includeBody: true },
		});
		const b = JSON.parse(withBody.result!.content[0].text) as { items: Record<string, unknown>[] };
		expect(b.items[0].body).toBe("hello");
	});

	it("PROJ-1108: get_issues fields:[body] returns the same body as get_issue", async () => {
		const a = await seedIssue(workspaceId, projectId, userId, { title: "Body parity" });
		await env.DB.prepare("UPDATE issues SET body = ? WHERE id = ?").bind("real body", a.id).run();
		const batch = await mcpCall({
			name: "get_issues",
			arguments: { ids: [a.id], fields: ["ref", "title", "body", "status"] },
		});
		const items = (
			JSON.parse(batch.result!.content[0].text) as { items: Record<string, unknown>[] }
		).items;
		const single = await mcpCall({ name: "get_issue", arguments: { id: a.id } });
		const one = JSON.parse(single.result!.content[0].text) as Record<string, unknown>;
		expect(items[0].body).toBe("real body");
		expect(items[0].body).toBe(one.body);
		expect(items[0]).not.toHaveProperty("bodyTruncated");
	});

	it("PROJ-1108: get_issues fields:[body] is null for an issue with no body", async () => {
		const a = await seedIssue(workspaceId, projectId, userId, { title: "No body" });
		const res = await mcpCall({
			name: "get_issues",
			arguments: { ids: [a.id], fields: ["body"] },
		});
		const items = (JSON.parse(res.result!.content[0].text) as { items: Record<string, unknown>[] })
			.items;
		expect(items[0].body ?? "").toBe("");
		expect(items[0]).not.toHaveProperty("bodyTruncated");
	});

	it("PROJ-1108: get_issues fields:[body] cuts a long body with bodyTruncated, never null", async () => {
		const a = await seedIssue(workspaceId, projectId, userId, { title: "Long body" });
		const long = "x".repeat(5000);
		await env.DB.prepare("UPDATE issues SET body = ? WHERE id = ?").bind(long, a.id).run();
		const res = await mcpCall({
			name: "get_issues",
			arguments: { ids: [a.id], fields: ["body", "bodyTruncated"] },
		});
		const items = (JSON.parse(res.result!.content[0].text) as { items: Record<string, unknown>[] })
			.items;
		expect(typeof items[0].body).toBe("string");
		expect((items[0].body as string).length).toBeGreaterThan(0);
		expect((items[0].body as string).length).toBeLessThan(long.length);
		expect(items[0].bodyTruncated).toBe(true);

		const whole = await mcpCall({
			name: "get_issues",
			arguments: { ids: [a.id], includeBody: true },
		});
		const w = (JSON.parse(whole.result!.content[0].text) as { items: Record<string, unknown>[] })
			.items;
		expect(w[0].body).toBe(long);
	});

	it("PROJ-1108: get_issues rejects fields it can never return", async () => {
		const a = await seedIssue(workspaceId, projectId, userId, { title: "Unreturnable" });
		for (const field of ["rollup", "links", "assignee_name", "feedback"]) {
			const res = await mcpCall({
				name: "get_issues",
				arguments: { ids: [a.id], fields: ["title", field] },
			});
			const err = toolError(res);
			expect(err?.code).toBe("validation");
			expect(JSON.stringify(err)).toContain(field);
		}
	});

	it("PROJ-1108: list_issues and search_issues fields:[body] return the body", async () => {
		const created = await mcpCall({
			name: "create_issue",
			arguments: { projectId, title: "Finch note", body: "zebrafinch real body" },
		});
		const a = JSON.parse(created.result!.content[0].text) as { id: string };
		const list = await mcpCall({
			name: "list_issues",
			arguments: { projectId, fields: ["id", "body"] },
		});
		const listed = (
			JSON.parse(list.result!.content[0].text) as { items: Record<string, unknown>[] }
		).items.find((i) => i.id === a.id);
		expect(listed?.body).toBe("zebrafinch real body");

		const search = await mcpCall({
			name: "search_issues",
			arguments: { query: "zebrafinch", fields: ["id", "body"] },
		});
		const found = (
			JSON.parse(search.result!.content[0].text) as { items: Record<string, unknown>[] }
		).items.find((i) => i.id === a.id);
		expect(found?.body).toBe("zebrafinch real body");
	});

	it("fields keeps false as false and rejects unknown field names", async () => {
		const { id } = await seedIssue(workspaceId, projectId, userId, { title: "Audit flag" });
		const ok = await mcpCall({ name: "get_issue", arguments: { id, fields: ["needs_audit"] } });
		const issue = JSON.parse(ok.result!.content[0].text) as Record<string, unknown>;
		expect(issue.needs_audit).toBe(false);

		const typo = await mcpCall({ name: "get_issue", arguments: { id, fields: ["titel"] } });
		expect(toolError(typo)?.code).toBe("validation");
		const proto = await mcpCall({ name: "get_issue", arguments: { id, fields: ["constructor"] } });
		expect(toolError(proto)?.code).toBe("validation");
	});

	it("REST /api/issues/batch: refs with spaces, missing in request order, 400 over 50", async () => {
		const a = await seedIssue(workspaceId, projectId, userId, { title: "REST ref A" });
		const key = await projectKey();
		const gone = `${key}-999999`;
		const res = await SELF.fetch(
			`http://localhost/api/issues/batch?refs=${encodeURIComponent(`${gone}, ${key}-${a.number}`)}`,
			{ headers: authHeaders(token, slug) }
		);
		expect(res.status).toBe(200);
		const data = (await res.json()) as { items: Array<{ id: string }>; missing: string[] };
		expect(data.items.map((i) => i.id)).toEqual([a.id]);
		expect(data.missing).toEqual([gone]);

		const ids = Array.from({ length: 51 }, () => crypto.randomUUID()).join(",");
		const tooMany = await SELF.fetch(`http://localhost/api/issues/batch?ids=${ids}`, {
			headers: authHeaders(token, slug),
		});
		expect(tooMany.status).toBe(400);
	});
});

describe("PROJ-931 — get_issues project visibility", () => {
	it("a member without a grant gets refs and ids from a hidden project as missing (MCP + REST)", async () => {
		const roles = await seedWorkspaceRoles();
		const granted = await seedProject(roles.workspace.id, "SEEN");
		await seedGroupGrant(roles.workspace.id, roles.member.user.id, granted.id, "member");
		const hiddenProject = await seedProject(roles.workspace.id, "HIDN");
		const visible = await seedIssue(roles.workspace.id, granted.id, roles.owner.user.id, {
			title: "Visible",
		});
		const hidden = await seedIssue(roles.workspace.id, hiddenProject.id, roles.owner.user.id, {
			title: "Hidden",
		});
		const hiddenRef = `HIDN-${hidden.number}`;
		const visibleRef = `SEEN-${visible.number}`;

		const res = await callMcpTool(roles.workspace.id, roles.member.token, roles.workspace.slug, {
			name: "get_issues",
			arguments: { refs: [hiddenRef, visibleRef], ids: [hidden.id] },
		});
		expect(res.error).toBeUndefined();
		const data = JSON.parse(res.result!.content[0].text) as {
			items: Array<{ id: string }>;
			missing: string[];
		};
		expect(data.items.map((i) => i.id)).toEqual([visible.id]);
		expect(data.missing).toEqual([hiddenRef, hidden.id]);

		const rest = await SELF.fetch(
			`http://localhost/api/issues/batch?refs=${hiddenRef},${visibleRef}&ids=${hidden.id}`,
			{ headers: authHeaders(roles.member.token, roles.workspace.slug) }
		);
		const restData = (await rest.json()) as { items: Array<{ id: string }>; missing: string[] };
		expect(restData.items.map((i) => i.id)).toEqual([visible.id]);
		expect(restData.missing).toEqual([hiddenRef, hidden.id]);
	});

	it("a ref whose key also exists in another workspace never resolves across workspaces", async () => {
		const mine = await seedWorkspaceRoles();
		const theirs = await seedWorkspaceRoles();
		await seedProject(mine.workspace.id, "DUPE");
		const theirProject = await seedProject(theirs.workspace.id, "DUPE");
		const theirIssue = await seedIssue(theirs.workspace.id, theirProject.id, theirs.owner.user.id, {
			title: "Other tenant",
		});
		const ref = `DUPE-${theirIssue.number}`;
		const res = await callMcpTool(mine.workspace.id, mine.owner.token, mine.workspace.slug, {
			name: "get_issues",
			arguments: { refs: [ref], ids: [theirIssue.id] },
		});
		const data = JSON.parse(res.result!.content[0].text) as {
			items: unknown[];
			missing: string[];
		};
		expect(data.items).toEqual([]);
		expect(data.missing).toEqual([ref, theirIssue.id]);
	});
});

describe("get_issue: a ref in `id` resolves like `ref` (PROJ-977)", () => {
	let token: string, slug: string, workspaceId: string, projectId: string, userId: string;
	let otherProjectId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture({
			role: "owner",
		}));
		otherProjectId = (await seedProject(workspaceId, "ROVI")).id;
	});

	async function getTitleOrCode(args: Record<string, unknown>) {
		const res = await callMcpTool(workspaceId, token, slug, { name: "get_issue", arguments: args });
		expect(res.error).toBeUndefined();
		const err = toolError(res);
		if (err) return err.code;
		return (JSON.parse(res.result!.content[0].text) as { title: string }).title;
	}

	it("resolves refs passed as id across two projects, a UUID, and the ref param", async () => {
		const a = await seedIssue(workspaceId, projectId, userId, { title: "In PROJ" });
		const b = await seedIssue(workspaceId, otherProjectId, userId, { title: "In ROVI" });

		expect(await getTitleOrCode({ id: `PROJ-${a.number}` })).toBe("In PROJ");
		expect(await getTitleOrCode({ id: `ROVI-${b.number}` })).toBe("In ROVI");
		expect(await getTitleOrCode({ id: b.id })).toBe("In ROVI");
		expect(await getTitleOrCode({ ref: `ROVI-${b.number}` })).toBe("In ROVI");
	});

	it("answers not_found for a ref in id that does not exist", async () => {
		expect(await getTitleOrCode({ id: "PROJ-99999" })).toBe("not_found");
		expect(await getTitleOrCode({ id: "NOPE-1" })).toBe("not_found");
	});
});

describe("Issues — sprint assignment", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	let otherProjectId: string;
	let sprintId: string;
	let otherSprintId: string;

	async function createSprint(project: string, name: string) {
		const res = await SELF.fetch("http://localhost/api/sprints", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId: project, name }),
		});
		expect(res.status).toBe(201);
		return (await res.json()) as { id: string };
	}

	async function createIssue(body: Record<string, unknown>) {
		return SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify(body),
		});
	}

	async function getIssue(id: string) {
		const res = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(200);
		return (await res.json()) as Record<string, unknown>;
	}

	beforeEach(async () => {
		({ token, slug, workspaceId, projectId } = await seedProjectFixture({ role: "owner" }));
		otherProjectId = (await seedProject(workspaceId, "ROVI")).id;
		sprintId = (await createSprint(projectId, "Sprint 1")).id;
		otherSprintId = (await createSprint(otherProjectId, "Other sprint")).id;
	});

	it("POST with sprintId creates the issue in that sprint", async () => {
		const res = await createIssue({ projectId, title: "Sprint work", sprintId });
		expect(res.status).toBe(201);
		const { id } = (await res.json()) as { id: string };
		expect((await getIssue(id)).sprint_id).toBe(sprintId);
	});

	it("POST with a sprint from another project is rejected", async () => {
		const res = await createIssue({ projectId, title: "Wrong sprint", sprintId: otherSprintId });
		expect(res.status).toBe(400);
	});

	it("POST with a nonexistent sprint is rejected", async () => {
		const res = await createIssue({
			projectId,
			title: "Ghost sprint",
			sprintId: crypto.randomUUID(),
		});
		expect(res.status).toBe(400);
	});

	it("PATCH sprintId moves the issue, PATCH sprintId null clears it", async () => {
		const created = await createIssue({ projectId, title: "Movable" });
		const { id } = (await created.json()) as { id: string };

		const moved = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ sprintId }),
		});
		expect(moved.status).toBe(200);
		expect((await getIssue(id)).sprint_id).toBe(sprintId);

		// The move + read above already spent this test's rate-limit budget.
		await resetRateLimits();
		const cleared = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ sprintId: null }),
		});
		expect(cleared.status).toBe(200);
		expect((await getIssue(id)).sprint_id).toBeNull();
	});

	it("PATCH with a sprint from another project is rejected", async () => {
		const created = await createIssue({ projectId, title: "Movable 2" });
		const { id } = (await created.json()) as { id: string };
		const res = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ sprintId: otherSprintId }),
		});
		expect(res.status).toBe(400);
	});

	it("GET /api/issues?sprintId= lists only that sprint's issues", async () => {
		await createIssue({ projectId, title: "In sprint", sprintId });
		await createIssue({ projectId, title: "Not in sprint" });

		const res = await SELF.fetch(`http://localhost/api/issues?sprintId=${sprintId}`, {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(200);
		const page = (await res.json()) as { items: Array<Record<string, unknown>> };
		expect(page.items).toHaveLength(1);
		expect(page.items[0].title).toBe("In sprint");
	});
});

describe("GET /api/issues/search titlePrefix (PROJ-1286)", () => {
	async function fixture() {
		const f = await seedFixture({ role: "member" });
		const open = await seedProject(f.workspace.id, "OPEN");
		const hidden = await seedProject(f.workspace.id, "HID");
		await seedGroupGrant(f.workspace.id, f.user.id, open.id);
		await seedGroupGrant(f.workspace.id, f.user.id, hidden.id);
		const headers = authHeaders(f.token, f.workspace.slug);
		const add = async (title: string, body = "", projectId = open.id) => {
			await resetRateLimits();
			const res = await SELF.fetch("http://localhost/api/issues", {
				method: "POST",
				headers,
				body: JSON.stringify({ projectId, title, body }),
			});
			expect(res.status).toBe(201);
		};
		await add("Rotate deployment secrets");
		await add("Unrelated", "deployment notes");
		await add("Deployment freeze", "", hidden.id);
		await env.DB.prepare("DELETE FROM group_project_grants WHERE project_id = ?")
			.bind(hidden.id)
			.run();
		const search = async (q: string, extra = "&titlePrefix=true") => {
			await resetRateLimits();
			const res = await SELF.fetch(
				`http://localhost/api/issues/search?q=${encodeURIComponent(q)}${extra}`,
				{ headers }
			);
			expect(res.status).toBe(200);
			return ((await res.json()) as Array<{ title: string }>).map((i) => i.title).sort();
		};
		return { search, add };
	}

	it("matches the last word as a prefix, in visible titles only", async () => {
		const { search } = await fixture();
		expect(await search("deplo")).toEqual(["Rotate deployment secrets"]);
		expect(await search("rotate deplo")).toEqual(["Rotate deployment secrets"]);
		expect(await search("rot deployment")).toEqual([]);
	});

	it("keeps whole words, title and body without it", async () => {
		const { search } = await fixture();
		expect(await search("deplo", "")).toEqual([]);
		expect(await search("deployment", "&titlePrefix=false")).toEqual([
			"Rotate deployment secrets",
			"Unrelated",
		]);
	});

	it("takes query syntax as literal text", async () => {
		const { search, add } = await fixture();
		await add("AND OR NOT cheatsheet");
		expect(await search('deplo"')).toEqual(["Rotate deployment secrets"]);
		expect(await search("and or no")).toEqual(["AND OR NOT cheatsheet"]);
		expect(await search("deplo OR unrel")).toEqual([]);
		expect(await search("title:rotate")).toEqual([]);
		expect(await search("body : (deployment)")).toEqual([]);
		expect(await search("* ( )")).toEqual([]);
	});
});
