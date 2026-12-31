import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import m0106 from "../../../../packages/db/migrations/0106_feedback_follows_issue_status.sql?raw";
import { seedIssue, seedProjectFixture, seedTaskStatus } from "./helpers";

function splitStatements(sql: string): string[] {
	return sql
		.replace(/--[^\n]*/g, "")
		.split(";")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
}

async function run() {
	for (const stmt of splitStatements(m0106)) await env.DB.prepare(stmt).run();
}

describe("0106 settles feedback linked to already-closed issues", () => {
	it("resolves done, declines cancelled, keeps the rest, and is safe to run twice", async () => {
		const f = await seedProjectFixture({ role: "owner" });
		const sourceId = crypto.randomUUID();
		await env.DB.prepare(
			`INSERT INTO feedback_sources (id, token_hash, workspace_id, project_id, name, created_by, created_at)
			 VALUES (?, ?, ?, ?, 'W', ?, 1)`
		)
			.bind(sourceId, crypto.randomUUID(), f.workspaceId, f.projectId, f.userId)
			.run();
		const customDone = await seedTaskStatus(f.workspaceId, { key: "shipped", category: "done" });

		async function fb(issueId: string | null, status = "actioned") {
			const id = crypto.randomUUID();
			await env.DB.prepare(
				`INSERT INTO feedback (id, source_id, workspace_id, project_id, status, linked_issue_id, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, 1)`
			)
				.bind(id, sourceId, f.workspaceId, f.projectId, status, issueId)
				.run();
			return id;
		}
		const mk = (status: string, statusId?: string) =>
			seedIssue(f.workspaceId, f.projectId, f.userId, { status, statusId });

		const done = await fb((await mk("done")).id);
		const custom = await fb((await mk("shipped", customDone.id)).id);
		const cancelled = await fb((await mk("cancelled")).id);
		const open = await fb((await mk("in_progress")).id);
		const handSet = await fb((await mk("done")).id, "reviewed");
		const unlinked = await fb(null, "new");

		const read = async () =>
			Promise.all(
				[done, custom, cancelled, open, handSet, unlinked].map(async (id) => {
					const r = await env.DB.prepare("SELECT status FROM feedback WHERE id = ?")
						.bind(id)
						.first<{ status: string }>();
					return r!.status;
				})
			);
		const expected = ["resolved", "resolved", "declined", "actioned", "reviewed", "new"];
		await run();
		expect(await read()).toEqual(expected);
		await run();
		expect(await read()).toEqual(expected);
	});
});
