// PROJ-1177: linked feedback follows the issue's done/cancelled/open state.

import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
	authHeaders,
	seedIssue,
	seedProjectFixture,
	seedTaskStatus,
	seedTaskType,
} from "./helpers";
import { resetRateLimits } from "./rate-limit-reset";

type Fx = Awaited<ReturnType<typeof seedProjectFixture>>;

const REPORT = {
	summary: "done",
	verification: "https://github.com/acme/repo/commit/abcdef1234567",
};

let f: Fx;
let sourceId: string;

async function feedbackFor(issueId: string, status = "actioned"): Promise<string> {
	const id = crypto.randomUUID();
	await env.DB.prepare(
		`INSERT INTO feedback (id, source_id, workspace_id, project_id, rating, rating_scale, body,
		   status, linked_issue_id, created_at)
		 VALUES (?, ?, ?, ?, 5, 'five_star', 'x', ?, ?, 1)`
	)
		.bind(id, sourceId, f.workspaceId, f.projectId, status, issueId)
		.run();
	return id;
}

async function statusOf(feedbackId: string): Promise<string> {
	const row = await env.DB.prepare("SELECT status FROM feedback WHERE id = ?")
		.bind(feedbackId)
		.first<{ status: string }>();
	return row!.status;
}

async function patch(issueId: string, body: Record<string, unknown>): Promise<Response> {
	await resetRateLimits();
	return SELF.fetch(`http://localhost/api/issues/${issueId}`, {
		method: "PATCH",
		headers: authHeaders(f.token, f.slug),
		body: JSON.stringify(body),
	});
}

async function move(issueId: string, status: string): Promise<void> {
	const res = await patch(issueId, { status });
	expect(res.status, await res.clone().text()).toBe(200);
}

async function mcp(name: string, args: Record<string, unknown>) {
	await resetRateLimits();
	const res = await SELF.fetch(`http://localhost/mcp/${f.workspaceId}`, {
		method: "POST",
		headers: authHeaders(f.token, f.slug),
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name, arguments: args },
		}),
	});
	const body = (await res.json()) as {
		result?: { isError?: boolean; content?: Array<{ text: string }> };
	};
	expect(body.result?.isError, JSON.stringify(body)).toBeFalsy();
	return JSON.parse(body.result?.content?.[0].text ?? "null");
}

async function newIssue(status = "backlog") {
	return seedIssue(f.workspaceId, f.projectId, f.userId, { status });
}

beforeEach(async () => {
	f = await seedProjectFixture({ role: "owner" });
	sourceId = crypto.randomUUID();
	await env.DB.prepare(
		`INSERT INTO feedback_sources (id, token_hash, workspace_id, project_id, name, created_by, created_at)
		 VALUES (?, ?, ?, ?, 'Widget', ?, 1)`
	)
		.bind(sourceId, crypto.randomUUID(), f.workspaceId, f.projectId, f.userId)
		.run();
});

describe("PROJ-1177: feedback follows the issue", () => {
	const cases: Array<[string, string, string, string]> = [
		["backlog", "done", "actioned", "resolved"],
		["backlog", "cancelled", "actioned", "declined"],
		["done", "cancelled", "resolved", "declined"],
		["cancelled", "done", "declined", "resolved"],
		["done", "todo", "resolved", "actioned"],
		["cancelled", "todo", "declined", "actioned"],
	];
	for (const [from, to, before, after] of cases) {
		it(`${from} -> ${to}: ${before} -> ${after}`, async () => {
			const issue = await newIssue();
			if (from !== "backlog") await move(issue.id, from);
			const fb = await feedbackFor(issue.id, before);
			await move(issue.id, to);
			expect(await statusOf(fb)).toBe(after);
		});
	}

	it("closes over MCP as well as REST", async () => {
		const a = await newIssue();
		const b = await newIssue();
		const fa = await feedbackFor(a.id);
		const fb = await feedbackFor(b.id);
		await patch(a.id, { status: "done" });
		await mcp("update_issue", { id: `PROJ-${b.number}`, status: "done", completionReport: REPORT });
		expect(await statusOf(fa)).toBe("resolved");
		expect(await statusOf(fb)).toBe("resolved");
	});

	it("a custom status in the done category resolves the feedback", async () => {
		const custom = await seedTaskStatus(f.workspaceId, { key: "shipped", category: "done" });
		const issue = await newIssue();
		const fb = await feedbackFor(issue.id);
		const res = await patch(issue.id, { statusId: custom.id });
		expect(res.status).toBe(200);
		expect(await statusOf(fb)).toBe("resolved");
	});

	it("an epic closed by its last child resolves feedback linked to the epic", async () => {
		const epicType = await seedTaskType(f.workspaceId, { key: "epic" });
		const epic = await newIssue();
		await env.DB.prepare("UPDATE issues SET type_id = ? WHERE id = ?")
			.bind(epicType.id, epic.id)
			.run();
		const kid = await seedIssue(f.workspaceId, f.projectId, f.userId, { parentId: epic.id });
		await mcp("update_project", { id: f.projectId, epicAutoClose: true });
		const fb = await feedbackFor(epic.id);
		await mcp("update_issue", {
			id: `PROJ-${kid.number}`,
			status: "done",
			completionReport: REPORT,
		});
		const row = await env.DB.prepare("SELECT status FROM issues WHERE id = ?")
			.bind(epic.id)
			.first<{ status: string }>();
		expect(row?.status).toBe("done");
		expect(await statusOf(fb)).toBe("resolved");
	});

	it("changes every merged item of a bulk conversion and nothing linked elsewhere", async () => {
		const unlinked = [crypto.randomUUID(), crypto.randomUUID()];
		for (const id of unlinked) {
			await env.DB.prepare(
				`INSERT INTO feedback (id, source_id, workspace_id, project_id, status, created_at)
				 VALUES (?, ?, ?, ?, 'new', 1)`
			)
				.bind(id, sourceId, f.workspaceId, f.projectId)
				.run();
		}
		await resetRateLimits();
		const conv = await SELF.fetch(
			`http://localhost/api/projects/${f.projectId}/feedback/bulk-convert-to-issue`,
			{
				method: "POST",
				headers: authHeaders(f.token, f.slug),
				body: JSON.stringify({ feedbackIds: unlinked }),
			}
		);
		const { id: issueId } = (await conv.json()) as { id: string };
		const other = await newIssue();
		const elsewhere = await feedbackFor(other.id);
		await move(issueId, "done");
		for (const id of unlinked) expect(await statusOf(id)).toBe("resolved");
		expect(await statusOf(elsewhere)).toBe("actioned");
	});

	it("leaves a hand-set status alone unless the state changes", async () => {
		const issue = await newIssue();
		await move(issue.id, "done");
		const fb = await feedbackFor(issue.id, "reviewed");
		await move(issue.id, "done");
		expect(await statusOf(fb)).toBe("reviewed");
		expect((await patch(issue.id, { title: "renamed" })).status).toBe(200);
		expect(await statusOf(fb)).toBe("reviewed");

		const open = await newIssue("todo");
		const fo = await feedbackFor(open.id, "reviewed");
		await move(open.id, "in_progress");
		expect(await statusOf(fo)).toBe("reviewed");
	});

	it("overwrites a hand-set status when the state does change", async () => {
		const issue = await newIssue();
		const fb = await feedbackFor(issue.id, "reviewed");
		await move(issue.id, "done");
		expect(await statusOf(fb)).toBe("resolved");
	});

	it("list_feedback filters by the new statuses and update_feedback_status accepts them", async () => {
		const issue = await newIssue();
		const fb = await feedbackFor(issue.id);
		await mcp("update_feedback_status", { feedbackId: fb, status: "declined" });
		const declined = await mcp("list_feedback", { projectId: f.projectId, status: "declined" });
		expect((declined as Array<{ id: string }>).map((x) => x.id)).toEqual([fb]);
		await mcp("update_feedback_status", { feedbackId: fb, status: "resolved" });
		const resolved = await mcp("list_feedback", { projectId: f.projectId, status: "resolved" });
		expect((resolved as Array<{ id: string }>).map((x) => x.id)).toEqual([fb]);
	});
});
