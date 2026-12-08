import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import m0084 from "../../../../packages/db/migrations/0084_issue_assignees.sql?raw";
import { seedIssue, seedMember, seedProject, seedUser, seedWorkspace } from "./helpers";

// Multiple assignees (Dec 2026): runs the actual 0084 migration SQL against rows
// seeded the pre-0084 way (assignee_id on the issue row, no join rows). The test
// DB already applied 0084 at setup, so the table is dropped first and the
// migration re-run — proving the backfill keeps every existing assignee, which is
// what the 7 live issues rely on at deploy time.

function splitStatements(sql: string): string[] {
	return sql
		.replace(/--[^\n]*/g, "")
		.split(";")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
}

async function runMigration0084() {
	await env.DB.prepare("DROP TABLE IF EXISTS issue_assignees").run();
	for (const stmt of splitStatements(m0084)) {
		await env.DB.prepare(stmt).run();
	}
}

describe("0084 issue assignees backfill", () => {
	let workspaceId: string;
	let projectId: string;
	let ownerId: string;

	beforeEach(async () => {
		const ws = await seedWorkspace();
		workspaceId = ws.id;
		const owner = await seedUser(`owner-${crypto.randomUUID().slice(0, 8)}@example.com`);
		ownerId = owner.id;
		await seedMember(workspaceId, ownerId);
		projectId = (await seedProject(workspaceId)).id;
	});

	it("backfills each existing assignee_id as position 0 and skips unassigned issues", async () => {
		const first = await seedUser(`first-${crypto.randomUUID().slice(0, 8)}@example.com`);
		const second = await seedUser(`second-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, first.id);
		await seedMember(workspaceId, second.id);
		const assigned = await seedIssue(workspaceId, projectId, ownerId, {
			title: "Assigned",
			assigneeId: first.id,
		});
		const alsoAssigned = await seedIssue(workspaceId, projectId, ownerId, {
			title: "Also assigned",
			assigneeId: second.id,
		});
		const unassigned = await seedIssue(workspaceId, projectId, ownerId, {
			title: "Unassigned",
		});

		await runMigration0084();

		const rows = await env.DB.prepare(
			"SELECT issue_id, user_id, workspace_id, position, created_at FROM issue_assignees ORDER BY issue_id"
		).all<{
			issue_id: string;
			user_id: string;
			workspace_id: string;
			position: number;
			created_at: number;
		}>();
		expect(rows.results).toHaveLength(2);
		const byIssue = new Map(rows.results.map((r) => [r.issue_id, r]));
		const firstRow = byIssue.get(assigned.id)!;
		expect(firstRow.user_id).toBe(first.id);
		expect(firstRow.workspace_id).toBe(workspaceId);
		expect(firstRow.position).toBe(0);
		expect(firstRow.created_at).toBe(assigned.createdAt);
		expect(byIssue.get(alsoAssigned.id)?.user_id).toBe(second.id);
		expect(byIssue.has(unassigned.id)).toBe(false);
	});

	it("leaves issues.assignee_id untouched, so the first assignee still reads the same", async () => {
		const member = await seedUser(`member-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, member.id);
		const issue = await seedIssue(workspaceId, projectId, ownerId, {
			title: "Keeps assignee_id",
			assigneeId: member.id,
		});

		await runMigration0084();

		const row = await env.DB.prepare("SELECT assignee_id FROM issues WHERE id = ?")
			.bind(issue.id)
			.first<{ assignee_id: string }>();
		expect(row?.assignee_id).toBe(member.id);
	});

	it("creates the lookup indexes and enforces one row per (issue, user)", async () => {
		const member = await seedUser(`member-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, member.id);
		const issue = await seedIssue(workspaceId, projectId, ownerId, {
			title: "Indexed",
			assigneeId: member.id,
		});

		await runMigration0084();

		const indexes = await env.DB.prepare(
			"SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'issue_assignees' AND name NOT LIKE 'sqlite_autoindex%'"
		).all<{ name: string }>();
		expect(indexes.results.map((r) => r.name).sort()).toEqual([
			"issue_assignees_issue_idx",
			"issue_assignees_user_idx",
		]);

		await expect(
			env.DB.prepare(
				"INSERT INTO issue_assignees (issue_id, user_id, workspace_id, position, created_at) VALUES (?, ?, ?, 0, ?)"
			)
				.bind(issue.id, member.id, workspaceId, issue.createdAt)
				.run()
		).rejects.toThrow();
	});
});
