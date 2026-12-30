import { env } from "cloudflare:workers";
import { vi } from "vitest";

/**
 * Runs `action` once, just before the next rank_issue write executes: after the move read
 * its neighbours and picked a key, before its compare-and-set UPDATE. `writes()` counts the
 * move writes attempted (a lost race is retried, so it reads 2). Restore with
 * vi.restoreAllMocks().
 */
export function beforeNextRankWrite(action: () => Promise<unknown>): { writes: () => number } {
	let writes = 0;
	let fired = false;
	const origPrepare = env.DB.prepare.bind(env.DB);
	vi.spyOn(env.DB, "prepare").mockImplementation((q: string) => {
		const stmt = origPrepare(q);
		if (!q.startsWith("UPDATE issues SET rank = ? WHERE id = ? AND workspace_id = ?")) return stmt;
		const origBind = stmt.bind.bind(stmt);
		stmt.bind = (...args: unknown[]) => {
			const bound = origBind(...args);
			const origRun = bound.run.bind(bound);
			bound.run = (async () => {
				writes++;
				if (!fired) {
					fired = true;
					await action();
				}
				return origRun();
			}) as typeof bound.run;
			return bound;
		};
		return stmt;
	});
	return { writes: () => writes };
}

/**
 * Inserts an issue the way a Worker that predates the rank column does (one still serving
 * between migration 0090 and the deploy, or after a rollback): no rank, so it gets the
 * column DEFAULT ''.
 */
export async function insertWithoutRank(
	workspaceId: string,
	projectId: string,
	createdById: string,
	createdAt: number
): Promise<string> {
	const id = crypto.randomUUID();
	await env.DB.prepare(
		`INSERT INTO issues (id, workspace_id, project_id, number, title, body, status, priority,
		   created_by_id, created_at, updated_at)
		 SELECT ?, ?, ?, COALESCE(MAX(number), 0) + 1, 'old worker', '', 'backlog', 'none', ?, ?, ?
		 FROM issues WHERE project_id = ?`
	)
		.bind(id, workspaceId, projectId, createdById, createdAt, createdAt, projectId)
		.run();
	return id;
}
