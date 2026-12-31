import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import m0091 from "../../../../packages/db/migrations/0091_sprint_number.sql?raw";
import { seedProject, seedWorkspace } from "./helpers";

function splitStatements(sql: string): string[] {
	return sql
		.replace(/--[^\n]*/g, "")
		.split(";")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
}

// The test DB already has the columns (migrations.ts applies 0091), so replay everything
// after the ALTERs: a pre-migration database has every number and counter at the default, 0.
async function runBackfill() {
	for (const stmt of splitStatements(m0091)) {
		if (/^ALTER TABLE/i.test(stmt)) continue;
		await env.DB.prepare(stmt).run();
	}
}

async function insertUnnumbered(workspaceId: string, projectId: string, createdAt: number) {
	const id = crypto.randomUUID();
	await env.DB.prepare(
		`INSERT INTO sprints (id, workspace_id, project_id, number, name, status, created_at, updated_at)
		 VALUES (?, ?, ?, 0, ?, 'planned', ?, ?)`
	)
		.bind(id, workspaceId, projectId, `S@${createdAt}`, createdAt, createdAt)
		.run();
	return id;
}

async function numberOf(id: string): Promise<number> {
	const row = await env.DB.prepare("SELECT number FROM sprints WHERE id = ?")
		.bind(id)
		.first<{ number: number }>();
	return row?.number ?? -1;
}

describe("0091 sprint number backfill (PROJ-1187)", () => {
	beforeEach(async () => {
		await env.DB.prepare("DROP INDEX IF EXISTS sprints_ws_project_number_uq").run();
		await env.DB.prepare("DELETE FROM sprints").run();
		await env.DB.prepare("UPDATE projects SET sprint_seq = 0").run();
	});

	async function seqOf(projectId: string): Promise<number> {
		const row = await env.DB.prepare("SELECT sprint_seq FROM projects WHERE id = ?")
			.bind(projectId)
			.first<{ sprint_seq: number }>();
		return row?.sprint_seq ?? -1;
	}

	it("numbers each project's sprints from 1 in created_at order, per workspace", async () => {
		const ws = (await seedWorkspace()).id;
		const otherWs = (await seedWorkspace()).id;
		const p1 = (await seedProject(ws, "ONE")).id;
		const p2 = (await seedProject(ws, "TWO")).id;
		const p3 = (await seedProject(otherWs, "ONE")).id;

		// Inserted out of order: numbering follows created_at, not insertion.
		const late = await insertUnnumbered(ws, p1, 300);
		const early = await insertUnnumbered(ws, p1, 100);
		const middle = await insertUnnumbered(ws, p1, 200);
		const solo = await insertUnnumbered(ws, p2, 500);
		const otherA = await insertUnnumbered(otherWs, p3, 50);
		const otherB = await insertUnnumbered(otherWs, p3, 60);

		await runBackfill();

		expect([await numberOf(early), await numberOf(middle), await numberOf(late)]).toEqual([
			1, 2, 3,
		]);
		expect(await numberOf(solo)).toBe(1);
		expect([await numberOf(otherA), await numberOf(otherB)]).toEqual([1, 2]);
	});

	it("starts each project's counter at its highest backfilled number, 0 with no sprints", async () => {
		const ws = (await seedWorkspace()).id;
		const three = (await seedProject(ws, "THR")).id;
		const one = (await seedProject(ws, "ONE")).id;
		const none = (await seedProject(ws, "NON")).id;
		for (const t of [10, 20, 30]) await insertUnnumbered(ws, three, t);
		await insertUnnumbered(ws, one, 5);

		await runBackfill();

		expect([await seqOf(three), await seqOf(one), await seqOf(none)]).toEqual([3, 1, 0]);
	});

	it("breaks a created_at tie deterministically and leaves the unique index in place", async () => {
		const ws = (await seedWorkspace()).id;
		const p = (await seedProject(ws, "TIE")).id;
		const ids = [
			await insertUnnumbered(ws, p, 100),
			await insertUnnumbered(ws, p, 100),
			await insertUnnumbered(ws, p, 100),
		];

		await runBackfill();

		const numbers = await Promise.all(ids.map(numberOf));
		expect([...numbers].sort()).toEqual([1, 2, 3]);
		const byId = [...ids].sort();
		expect(await Promise.all(byId.map(numberOf))).toEqual([1, 2, 3]);

		const index = await env.DB.prepare(
			"SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'sprints_ws_project_number_uq'"
		).first<{ sql: string }>();
		expect(index?.sql).toMatch(/UNIQUE/i);
	});
});
