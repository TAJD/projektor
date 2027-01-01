import { env, SELF } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	purgeAllWorkspacesExpiredWikiPages,
	purgeExpiredOAuthData,
	purgeExpiredRetentionData,
	runFtsDedupeOnce,
	runIssueFtsAdoptOnce,
} from "../index";
import {
	authHeaders,
	seedAgentLease,
	seedFixture,
	seedIssue,
	seedIssueFixture,
	seedProject,
	seedProjectFixture,
	seedUser,
	seedWorkspace,
} from "./helpers";
import { resetRateLimits } from "./rate-limit-reset";

// PROJ-865: counts every real D1 statement execution (.all/.first/.raw/.run, .batch as
// one) and every R2/KV call made through a wrapped `env`, so a test can assert on the
// actual number of subrequests a call made — independent of (and a check on) the
// production code's own internal budget accounting in index.ts.
function countSubrequests(realEnv: typeof env): { env: Env; count: () => number } {
	let used = 0;
	const bump = () => {
		used++;
	};
	const wrapD1 = (db: D1Database): D1Database =>
		new Proxy(db, {
			get(dbTarget, dbProp, dbReceiver) {
				if (dbProp === "prepare") {
					return (sql: string) => {
						const stmt = Reflect.get(dbTarget, "prepare", dbReceiver).call(dbTarget, sql);
						return new Proxy(stmt, {
							get(stmtTarget, stmtProp, stmtReceiver) {
								if (stmtProp === "bind") {
									return (...args: unknown[]) => {
										const bound = Reflect.get(stmtTarget, "bind", stmtReceiver).call(
											stmtTarget,
											...args
										);
										return new Proxy(bound, {
											get(boundTarget, boundProp, boundReceiver) {
												const orig = Reflect.get(boundTarget, boundProp, boundReceiver);
												if (
													typeof boundProp === "string" &&
													["all", "first", "raw", "run"].includes(boundProp)
												) {
													return async (...a: unknown[]) => {
														bump();
														return await orig.apply(boundTarget, a);
													};
												}
												return typeof orig === "function" ? orig.bind(boundTarget) : orig;
											},
										});
									};
								}
								const orig = Reflect.get(stmtTarget, stmtProp, stmtReceiver);
								return typeof orig === "function" ? orig.bind(stmtTarget) : orig;
							},
						});
					};
				}
				if (dbProp === "batch") {
					return async (statements: D1PreparedStatement[]) => {
						bump();
						return await Reflect.get(dbTarget, "batch", dbReceiver).call(dbTarget, statements);
					};
				}
				const orig = Reflect.get(dbTarget, dbProp, dbReceiver);
				return typeof orig === "function" ? orig.bind(dbTarget) : orig;
			},
		});
	const wrapCalls = <T extends object>(target: T): T =>
		new Proxy(target, {
			get(t, prop, receiver) {
				const orig = Reflect.get(t, prop, receiver);
				if (typeof orig !== "function") return orig;
				return (...args: unknown[]) => {
					bump();
					return orig.apply(t, args);
				};
			},
		});

	const wrappedEnv = {
		...realEnv,
		DB: wrapD1(realEnv.DB),
		R2: wrapCalls(realEnv.R2),
		KV: wrapCalls(realEnv.KV),
	} as unknown as Env;
	return { env: wrappedEnv, count: () => used };
}

// PROJ-496: the Workers Cron Trigger itself can't be exercised locally (no local cron
// firing in dev/test), so this calls the exported `purgeAllWorkspacesExpiredWikiPages`
// helper directly — the same function the `scheduled` handler in index.ts invokes on
// its daily fire — with the real test env, mirroring how the REST/MCP purge tests seed
// and backdate trash.
describe("scheduled wiki trash purge (PROJ-496)", () => {
	let token: string;
	let slug: string;
	let projectId: string;

	beforeEach(async () => {
		const fixture = await seedFixture({ role: "admin" });
		token = fixture.token;
		slug = fixture.workspace.slug;
		projectId = (await seedProject(fixture.workspace.id)).id;
	});

	async function req(url: string, opts?: RequestInit) {
		await resetRateLimits();
		return SELF.fetch(url, opts);
	}

	it("purges expired trash across every workspace, leaving unexpired trash untouched", async () => {
		const other = await seedFixture({ role: "admin" });
		const otherProject = await seedProject(other.workspace.id);

		const pageRes = await req("http://localhost/api/wiki", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ title: "Scheduled Purge Page", content: "content", projectId }),
		});
		const page = (await pageRes.json()) as { id: string; slug: string };
		await req(`http://localhost/api/wiki/${page.slug}`, {
			method: "DELETE",
			headers: authHeaders(token, slug),
		});
		await env.DB.prepare("UPDATE wiki_pages SET deleted_at = ? WHERE id = ?")
			.bind(Math.floor(Date.now() / 1000) - 31 * 24 * 60 * 60, page.id)
			.run();

		const otherPageRes = await req("http://localhost/api/wiki", {
			method: "POST",
			headers: authHeaders(other.token, other.workspace.slug),
			body: JSON.stringify({
				title: "Scheduled Purge Other Page",
				content: "content",
				projectId: otherProject.id,
			}),
		});
		const otherPage = (await otherPageRes.json()) as { id: string; slug: string };
		await req(`http://localhost/api/wiki/${otherPage.slug}`, {
			method: "DELETE",
			headers: authHeaders(other.token, other.workspace.slug),
		});
		// Not backdated — still inside the retention window.

		await purgeAllWorkspacesExpiredWikiPages(env);

		expect(
			await env.DB.prepare("SELECT id FROM wiki_pages WHERE id = ?").bind(page.id).first()
		).toBeNull();
		expect(
			await env.DB.prepare("SELECT id FROM wiki_pages WHERE id = ?").bind(otherPage.id).first()
		).not.toBeNull();
	});

	it("does not throw when a workspace has no expired trash", async () => {
		await expect(purgeAllWorkspacesExpiredWikiPages(env)).resolves.toBeUndefined();
	});
});

// PROJ-869: retention for wiki_notifications, ended agent_sessions (only ones no
// issue_leases row references), and the activity log — each pruned only once past its own
// window, and left alone otherwise. issue_leases is never pruned by age (post-review
// correction): flow metrics read old leases for lease-held time and lease expiries.
describe("scheduled retention purge (PROJ-869)", () => {
	const now = () => Math.floor(Date.now() / 1000);
	const DAY = 24 * 60 * 60;

	it("deletes only rows older than each category's retention window", async () => {
		const fixture = await seedIssueFixture({ role: "admin" });
		const { workspaceId, userId, issueId } = fixture;

		// wiki_notifications: one older than 90 days, one recent.
		const expiredNotificationId = crypto.randomUUID();
		const freshNotificationId = crypto.randomUUID();
		await env.DB.prepare(
			`INSERT INTO wiki_notifications
			   (id, workspace_id, user_id, page_id, page_slug, page_title, action, actor_id, summary, created_at)
			 VALUES (?, ?, ?, 'p1', 'p1', 'P1', 'updated', NULL, 'x', ?)`
		)
			.bind(expiredNotificationId, workspaceId, userId, now() - 91 * DAY)
			.run();
		await env.DB.prepare(
			`INSERT INTO wiki_notifications
			   (id, workspace_id, user_id, page_id, page_slug, page_title, action, actor_id, summary, created_at)
			 VALUES (?, ?, ?, 'p2', 'p2', 'P2', 'updated', NULL, 'x', ?)`
		)
			.bind(freshNotificationId, workspaceId, userId, now() - 1 * DAY)
			.run();

		// agent_sessions: one ended 91 days ago with NO lease (should be purged), one ended
		// 91 days ago that STILL has a lease (must survive — flow metrics need it), one live.
		const expiredNoLeaseId = crypto.randomUUID();
		await env.DB.prepare(
			`INSERT INTO agent_sessions
			   (id, workspace_id, issue_id, token_id, name, kind, status, started_at, last_heartbeat_at, ended_at)
			 VALUES (?, ?, NULL, NULL, 'no-lease-session', 'agent', 'ended', ?, ?, ?)`
		)
			.bind(expiredNoLeaseId, workspaceId, now() - 100 * DAY, now() - 100 * DAY, now() - 91 * DAY)
			.run();

		const expiredWithLease = await seedAgentLease(workspaceId, issueId, { live: false });
		await env.DB.prepare("UPDATE agent_sessions SET ended_at = ? WHERE id = ?")
			.bind(now() - 91 * DAY, expiredWithLease.agentSessionId)
			.run();
		await env.DB.prepare("UPDATE issue_leases SET released_at = ? WHERE id = ?")
			.bind(now() - 91 * DAY, expiredWithLease.leaseId)
			.run();
		const live = await seedAgentLease(workspaceId, issueId, { live: true });

		// activity: one older than 1 year, one recent.
		const expiredActivityId = crypto.randomUUID();
		const freshActivityId = crypto.randomUUID();
		await env.DB.prepare(
			`INSERT INTO activity (id, workspace_id, entity_type, entity_id, actor_id, action, diff, created_at)
			 VALUES (?, ?, 'issue', ?, ?, 'updated', NULL, ?)`
		)
			.bind(expiredActivityId, workspaceId, issueId, userId, now() - 366 * DAY)
			.run();
		await env.DB.prepare(
			`INSERT INTO activity (id, workspace_id, entity_type, entity_id, actor_id, action, diff, created_at)
			 VALUES (?, ?, 'issue', ?, ?, 'updated', NULL, ?)`
		)
			.bind(freshActivityId, workspaceId, issueId, userId, now() - 1 * DAY)
			.run();

		await purgeExpiredRetentionData(env);

		expect(
			await env.DB.prepare("SELECT id FROM wiki_notifications WHERE id = ?")
				.bind(expiredNotificationId)
				.first()
		).toBeNull();
		expect(
			await env.DB.prepare("SELECT id FROM wiki_notifications WHERE id = ?")
				.bind(freshNotificationId)
				.first()
		).not.toBeNull();

		// The lease-less expired session is purged.
		expect(
			await env.DB.prepare("SELECT id FROM agent_sessions WHERE id = ?")
				.bind(expiredNoLeaseId)
				.first()
		).toBeNull();

		// PROJ-869 (must-fix): an old ended session that STILL has a lease survives, and so
		// does its lease — issue_leases is never pruned by age, and the NOT EXISTS clause on
		// agent_sessions keeps any session a lease still references.
		expect(
			await env.DB.prepare("SELECT id FROM issue_leases WHERE id = ?")
				.bind(expiredWithLease.leaseId)
				.first()
		).not.toBeNull();
		expect(
			await env.DB.prepare("SELECT id FROM agent_sessions WHERE id = ?")
				.bind(expiredWithLease.agentSessionId)
				.first()
		).not.toBeNull();

		expect(
			await env.DB.prepare("SELECT id FROM issue_leases WHERE id = ?").bind(live.leaseId).first()
		).not.toBeNull();
		expect(
			await env.DB.prepare("SELECT id FROM agent_sessions WHERE id = ?")
				.bind(live.agentSessionId)
				.first()
		).not.toBeNull();

		expect(
			await env.DB.prepare("SELECT id FROM activity WHERE id = ?").bind(expiredActivityId).first()
		).toBeNull();
		expect(
			await env.DB.prepare("SELECT id FROM activity WHERE id = ?").bind(freshActivityId).first()
		).not.toBeNull();
	});

	it("does not throw when there is nothing expired", async () => {
		await expect(purgeExpiredRetentionData(env)).resolves.toBeUndefined();
	});
});

// PROJ-865: the daily cron's wiki-trash purge must scale with the number of workspaces
// that actually have expired trash, not the number of workspaces in the instance, and
// must never risk the Workers per-invocation subrequest ceiling regardless of backlog
// size — bounding the work per invocation via a budget + KV cursor instead.
describe("scheduled wiki trash purge scaling (PROJ-865)", () => {
	const EXPIRED_AT = Math.floor(Date.now() / 1000) - 40 * 24 * 60 * 60; // well past the 30-day retention

	it("6 workspaces / 36 expired pages / 12 files: each invocation stays within 100 subrequests, and repeated invocations purge everything", async () => {
		const creator = await seedUser(`cron-purge-${crypto.randomUUID().slice(0, 8)}@example.com`);
		const workspaceIds = Array.from({ length: 6 }, () => crypto.randomUUID());
		await env.DB.batch(
			workspaceIds.map((id, i) =>
				env.DB.prepare(
					"INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, 'Test Workspace', ?, ?)"
				).bind(id, `cron-purge-ws-${i}-${id.slice(0, 6)}`, EXPIRED_AT)
			)
		);

		const pageIds = Array.from({ length: 36 }, () => crypto.randomUUID());
		const workspaceOf = (i: number) => workspaceIds[i % workspaceIds.length];
		await env.DB.batch(
			pageIds.map((id, i) =>
				env.DB.prepare(
					`INSERT INTO wiki_pages
					   (id, workspace_id, project_id, slug, title, content, parent_id,
					    created_by_id, updated_by_id, created_at, updated_at, version,
					    tags, owners, is_template, deleted_at, trash_batch_id)
					 VALUES (?, ?, NULL, ?, ?, '', NULL, ?, ?, ?, ?, 0, '[]', '[]', 0, ?, ?)`
				).bind(
					id,
					workspaceOf(i),
					`expired-page-${i}`,
					`Expired Page ${i}`,
					creator.id,
					creator.id,
					EXPIRED_AT,
					EXPIRED_AT,
					EXPIRED_AT,
					crypto.randomUUID()
				)
			)
		);

		await env.DB.batch(
			Array.from({ length: 12 }, (_, i) =>
				env.DB.prepare(
					`INSERT INTO attachments
					   (id, workspace_id, kind, r2_key, filename, content_type, size, url,
					    linked_wiki_page_id, entity_type, entity_id, created_by_id, created_at)
					 VALUES (?, ?, 'file', ?, ?, 'text/plain', 3, NULL, NULL, 'wiki_page', ?, ?, ?)`
				).bind(
					crypto.randomUUID(),
					workspaceOf(i),
					`cron-purge-file-${i}`,
					`file-${i}.txt`,
					pageIds[i],
					creator.id,
					EXPIRED_AT
				)
			)
		);

		// Run the real cron function repeatedly (as separate scheduled fires would),
		// checking every single invocation's subrequest count, until nothing is left.
		let iterations = 0;
		let remainingPages = 36;
		while (remainingPages > 0 && iterations < 20) {
			const { env: countedEnv, count } = countSubrequests(env);
			await purgeAllWorkspacesExpiredWikiPages(countedEnv);
			expect(count()).toBeLessThanOrEqual(100);
			iterations++;

			const row = await env.DB.prepare(
				"SELECT COUNT(*) AS n FROM wiki_pages WHERE deleted_at IS NOT NULL AND deleted_at < ?"
			)
				.bind(Math.floor(Date.now() / 1000) - 30 * 24 * 60 * 60)
				.first<{ n: number }>();
			remainingPages = row?.n ?? 0;
		}

		expect(remainingPages).toBe(0);
		// One run has budget to start on only a few workspaces, so a later one had to carry on.
		expect(iterations).toBeGreaterThan(1);
		const leftoverPages = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM wiki_pages WHERE id IN (SELECT value FROM json_each(?))"
		)
			.bind(JSON.stringify(pageIds))
			.first<{ n: number }>();
		expect(leftoverPages?.n ?? 0).toBe(0);
		const leftoverAttachments = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM attachments WHERE entity_type = 'wiki_page' AND entity_id IN (SELECT value FROM json_each(?))"
		)
			.bind(JSON.stringify(pageIds))
			.first<{ n: number }>();
		expect(leftoverAttachments?.n ?? 0).toBe(0);
	});

	// PROJ-865 (must-fix): purgeExpiredWikiPages itself must bound its own per-call work —
	// previously it selected every expired page in a workspace with no LIMIT, so a single
	// workspace with a large backlog could blow the subrequest budget in ONE workspace's
	// worth of work before the outer loop's per-workspace budget check ever got a chance to
	// stop it. A single workspace with 500 expired pages must therefore stay within budget
	// on every call, and the KV cursor must keep re-visiting that SAME workspace (instead of
	// moving on) until it's fully drained, since findWorkspacesWithExpiredTrash won't be
	// re-run while the cursor still lists it.
	it("1 workspace / 500 expired pages: every run stays within budget, repeated runs purge them all", async () => {
		const creator = await seedUser(
			`cron-purge-one-ws-${crypto.randomUUID().slice(0, 8)}@example.com`
		);
		const ws = await seedWorkspace(`cron-purge-one-ws-${crypto.randomUUID().slice(0, 6)}`);

		const pageIds = Array.from({ length: 500 }, () => crypto.randomUUID());
		await env.DB.batch(
			pageIds.map((id, i) =>
				env.DB.prepare(
					`INSERT INTO wiki_pages
					   (id, workspace_id, project_id, slug, title, content, parent_id,
					    created_by_id, updated_by_id, created_at, updated_at, version,
					    tags, owners, is_template, deleted_at, trash_batch_id)
					 VALUES (?, ?, NULL, ?, ?, '', NULL, ?, ?, ?, ?, 0, '[]', '[]', 0, ?, ?)`
				).bind(
					id,
					ws.id,
					`one-ws-expired-page-${i}`,
					`One WS Expired Page ${i}`,
					creator.id,
					creator.id,
					EXPIRED_AT,
					EXPIRED_AT,
					EXPIRED_AT - i,
					crypto.randomUUID()
				)
			)
		);

		let iterations = 0;
		let remainingPages = 500;
		while (remainingPages > 0 && iterations < 20) {
			const { env: countedEnv, count } = countSubrequests(env);
			await purgeAllWorkspacesExpiredWikiPages(countedEnv);
			expect(count()).toBeLessThanOrEqual(100);
			iterations++;

			const row = await env.DB.prepare(
				"SELECT COUNT(*) AS n FROM wiki_pages WHERE workspace_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?"
			)
				.bind(ws.id, Math.floor(Date.now() / 1000) - 30 * 24 * 60 * 60)
				.first<{ n: number }>();
			remainingPages = row?.n ?? 0;
		}

		expect(remainingPages).toBe(0);
		expect(iterations).toBeGreaterThan(1); // 500 pages couldn't have drained in a single call
		const leftover = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM wiki_pages WHERE id IN (SELECT value FROM json_each(?))"
		)
			.bind(JSON.stringify(pageIds))
			.first<{ n: number }>();
		expect(leftover?.n ?? 0).toBe(0);
	});
});

// PROJ-816 follow-up: a one-off wiki_fts dedupe, guarded by a KV flag so it runs exactly
// once ever, removes stray FTS rows that pre-0065 worker code inserted during the deploy
// window with an auto-assigned rowid instead of the page's search_rowid.
describe("scheduled one-off wiki_fts dedupe (PROJ-816)", () => {
	it("removes a stray FTS row and runs the DELETE only once across repeated cron fires", async () => {
		await env.KV.delete("maint:fts-dedupe-0065");

		// A stray row: inserted with an auto rowid that no wiki_pages.search_rowid points at.
		await env.DB.prepare(
			"INSERT INTO wiki_fts(rowid, title, content) VALUES (999999999, 'stray', 'x')"
		).run();

		let ran = 0;
		const originalPrepare = env.DB.prepare.bind(env.DB);
		const spyEnv = {
			...env,
			DB: new Proxy(env.DB, {
				get(target, prop, receiver) {
					if (prop === "prepare") {
						return (sql: string) => {
							if (sql.includes("DELETE FROM wiki_fts WHERE rowid NOT IN")) ran++;
							return originalPrepare(sql);
						};
					}
					return Reflect.get(target, prop, receiver);
				},
			}),
		} as unknown as Env;

		await runFtsDedupeOnce(spyEnv);
		await runFtsDedupeOnce(spyEnv); // second cron fire: must be a no-op, guarded by the KV flag

		expect(ran).toBe(1);
		expect(
			await env.DB.prepare("SELECT rowid FROM wiki_fts WHERE rowid = 999999999").first()
		).toBeNull();
		expect(await env.KV.get("maint:fts-dedupe-0065")).not.toBeNull();
	});
});

describe("scheduled one-off issues_fts adopt (PROJ-1069)", () => {
	it("makes issues indexed by pre-0077 code searchable again, drops strays, and runs once", async () => {
		await env.KV.delete("maint:issues-fts-adopt-0077");
		const f = await seedProjectFixture();
		const created = await seedIssue(f.workspaceId, f.projectId, f.userId, { title: "Quokka new" });
		const updated = await seedIssue(f.workspaceId, f.projectId, f.userId, {
			title: "Quokka edited",
		});
		const oldStyleInsert = (id: string, title: string) =>
			env.DB.prepare(
				"INSERT INTO issues_fts (issue_id, workspace_id, title, body) VALUES (?, ?, ?, '')"
			)
				.bind(id, f.workspaceId, title)
				.run();
		await oldStyleInsert(created.id, "Quokka new");
		await env.DB.prepare("UPDATE issues SET search_rowid = 424242 WHERE id = ?")
			.bind(updated.id)
			.run();
		await oldStyleInsert(updated.id, "Quokka stale");
		await oldStyleInsert(updated.id, "Quokka edited");

		const search = async () => {
			const res = await SELF.fetch(
				`http://localhost/api/issues/search?q=Quokka&projectId=${f.projectId}`,
				{ headers: authHeaders(f.token, f.slug) }
			);
			return ((await res.json()) as Array<{ id: string }>).map((h) => h.id).sort();
		};
		expect(await search()).toEqual([]);

		let sweeps = 0;
		const originalPrepare = env.DB.prepare.bind(env.DB);
		const spyEnv = {
			...env,
			DB: new Proxy(env.DB, {
				get(target, prop, receiver) {
					if (prop === "prepare") {
						return (sql: string) => {
							if (sql.includes("DELETE FROM issues_fts WHERE rowid NOT IN")) sweeps++;
							return originalPrepare(sql);
						};
					}
					return Reflect.get(target, prop, receiver);
				},
			}),
		} as unknown as Env;
		await runIssueFtsAdoptOnce(spyEnv);
		await runIssueFtsAdoptOnce(spyEnv);

		expect(sweeps).toBe(1);
		expect(await search()).toEqual([created.id, updated.id].sort());
		const rows = await env.DB.prepare(
			"SELECT title FROM issues_fts WHERE issue_id = ? ORDER BY rowid"
		)
			.bind(updated.id)
			.all<{ title: string }>();
		expect(rows.results).toEqual([{ title: "Quokka edited" }]);
	});
});

describe("scheduled OAuth purge resumability (PROJ-926)", () => {
	const farFuture = () => Math.floor(Date.now() / 1000) + 86400;
	const stamp = crypto.randomUUID().slice(0, 8);

	async function clearOAuthKv() {
		for (const prefix of ["grant:", "token:", "client:"]) {
			const page = await env.OAUTH_KV.list({ prefix });
			await Promise.all(page.keys.map((k) => env.OAUTH_KV.delete(k.name)));
		}
		await env.KV.delete("cron:oauth-purge:cursor");
	}

	// The purge reads a hundred keys one by one. The next test runs it against real KV.
	function memoryKv() {
		const entries = new Map<string, string>();
		return {
			put: async (name: string, value: string) => void entries.set(name, value),
			delete: async (name: string) => void entries.delete(name),
			get: async (name: string, opts?: { type?: string }) => {
				const value = entries.get(name) ?? null;
				return value && opts?.type === "json" ? JSON.parse(value) : value;
			},
			list: async ({ prefix, limit = 1000, cursor }: KVNamespaceListOptions) => {
				const names = [...entries.keys()].filter((n) => n.startsWith(prefix ?? "")).sort();
				const rest = cursor ? names.filter((n) => n > cursor) : names;
				const keys = rest.slice(0, limit).map((name) => ({ name }));
				if (rest.length <= limit) return { keys, list_complete: true };
				return { keys, list_complete: false, cursor: keys.at(-1)?.name };
			},
		};
	}

	it("reaches the token phase and purges expired grants and orphaned tokens past 100 live grants, across runs", async () => {
		await env.KV.delete("cron:oauth-purge:cursor");
		const kv = memoryKv();
		const testEnv = { ...env, OAUTH_KV: kv } as unknown as Env;
		const clientId = `client-${stamp}`;
		await kv.put(`client:${clientId}`, JSON.stringify({ clientId }));
		for (let i = 0; i < 101; i++) {
			const id = `g${String(i).padStart(3, "0")}`;
			await kv.put(
				`grant:u1:${id}`,
				JSON.stringify({ id, userId: "u1", clientId, expiresAt: farFuture() })
			);
		}
		await kv.put(
			"grant:u2:expired",
			JSON.stringify({ id: "expired", userId: "u2", clientId, expiresAt: 1 })
		);
		await kv.put("token:u2:expired:t1", JSON.stringify({ userId: "u2", grantId: "expired" }));
		await kv.put("token:u1:gone:t2", JSON.stringify({ userId: "u1", grantId: "gone" }));
		await kv.put("token:u1:g000:t3", JSON.stringify({ userId: "u1", grantId: "g000" }));
		await kv.put("token:u1:g000:t4", JSON.stringify({ userId: "u1", grantId: "g000" }));

		await purgeExpiredOAuthData(testEnv);
		expect(await kv.get("grant:u2:expired")).not.toBeNull();
		expect(JSON.parse((await env.KV.get("cron:oauth-purge:cursor")) as string).phase).toBe("grant");

		await purgeExpiredOAuthData(testEnv);
		expect(await env.KV.get("cron:oauth-purge:cursor")).toBeNull();

		expect(await kv.get("grant:u2:expired")).toBeNull();
		expect(await kv.get("token:u2:expired:t1")).toBeNull();
		expect(await kv.get("token:u1:gone:t2")).toBeNull();
		expect(await kv.get("token:u1:g000:t3")).not.toBeNull();
		expect(await kv.get("token:u1:g000:t4")).not.toBeNull();
		expect(await kv.get("grant:u1:g000")).not.toBeNull();
		expect((await kv.list({ prefix: "grant:u1:" })).keys).toHaveLength(101);
	});

	it("purges a grant whose client no longer exists", async () => {
		await clearOAuthKv();
		await env.OAUTH_KV.put(
			"grant:u1:orphan",
			JSON.stringify({
				id: "orphan",
				userId: "u1",
				clientId: `missing-${stamp}`,
				expiresAt: farFuture(),
			})
		);
		await env.OAUTH_KV.put(
			"grant:u1:cimd",
			JSON.stringify({
				id: "cimd",
				userId: "u1",
				clientId: "https://cimd.example/",
				expiresAt: farFuture(),
			})
		);
		await purgeExpiredOAuthData(env);
		expect(await env.OAUTH_KV.get("grant:u1:orphan")).toBeNull();
		expect(await env.OAUTH_KV.get("grant:u1:cimd")).not.toBeNull();
		expect(await env.KV.get("cron:oauth-purge:cursor")).toBeNull();
		await clearOAuthKv();
	});
});

describe("scheduled wiki trash failure backoff (PROJ-926)", () => {
	it("skips a workspace after 3 consecutive failures until the cool-down passes", async () => {
		const fixture = await seedFixture({ role: "admin" });
		const project = await seedProject(fixture.workspace.id);
		const res = await SELF.fetch("http://localhost/api/wiki", {
			method: "POST",
			headers: authHeaders(fixture.token, fixture.workspace.slug),
			body: JSON.stringify({ title: "Backoff Page", content: "content", projectId: project.id }),
		});
		const page = (await res.json()) as { id: string; slug: string };
		await SELF.fetch(`http://localhost/api/wiki/${page.slug}`, {
			method: "DELETE",
			headers: authHeaders(fixture.token, fixture.workspace.slug),
		});
		await env.DB.prepare("UPDATE wiki_pages SET deleted_at = ? WHERE id = ?")
			.bind(Math.floor(Date.now() / 1000) - 31 * 86400, page.id)
			.run();

		const failingEnv = {
			...env,
			DB: new Proxy(env.DB, {
				get(t, p, r) {
					if (p === "prepare") {
						return (sql: string) => {
							if (!sql.includes("DISTINCT workspace_id")) throw new Error("boom");
							return t.prepare(sql);
						};
					}
					if (p === "batch") return () => Promise.reject(new Error("boom"));
					const v = Reflect.get(t, p, r);
					return typeof v === "function" ? v.bind(t) : v;
				},
			}),
		} as unknown as Env;

		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		for (let i = 0; i < 3; i++) await purgeAllWorkspacesExpiredWikiPages(failingEnv);
		const failureLogs = errors.mock.calls.filter((c) =>
			String(c[0]).includes("failed for one workspace")
		);
		expect(failureLogs).toHaveLength(3);
		expect(errors.mock.calls.some((c) => String(c[0]).includes("skipping workspace"))).toBe(true);

		await purgeAllWorkspacesExpiredWikiPages(failingEnv);
		expect(
			errors.mock.calls.filter((c) => String(c[0]).includes("failed for one workspace"))
		).toHaveLength(3);

		await purgeAllWorkspacesExpiredWikiPages(env);
		expect(
			await env.DB.prepare("SELECT id FROM wiki_pages WHERE id = ?").bind(page.id).first()
		).not.toBeNull();

		const cursor = JSON.parse((await env.KV.get("cron:wiki-trash-purge:cursor")) as string);
		cursor.failures[fixture.workspace.id].skipUntil = 1;
		await env.KV.put("cron:wiki-trash-purge:cursor", JSON.stringify(cursor));
		await purgeAllWorkspacesExpiredWikiPages(env);
		expect(
			await env.DB.prepare("SELECT id FROM wiki_pages WHERE id = ?").bind(page.id).first()
		).toBeNull();
		errors.mockRestore();
	});

	it("drops a lapsed cool-down entry once its workspace has nothing left to purge", async () => {
		const ghost = crypto.randomUUID();
		await env.KV.put(
			"cron:wiki-trash-purge:cursor",
			JSON.stringify({ workspaceIds: [], failures: { [ghost]: { count: 3, skipUntil: 1 } } })
		);
		await purgeAllWorkspacesExpiredWikiPages(env);
		const raw = await env.KV.get("cron:wiki-trash-purge:cursor");
		const failures = raw ? (JSON.parse(raw).failures as Record<string, unknown>) : {};
		expect(failures[ghost]).toBeUndefined();
	});
});

describe("retention scan indexes (PROJ-926)", () => {
	it.each([
		["activity", "idx_activity_created_at"],
		["wiki_notifications", "idx_wiki_notifications_created_at"],
	])("%s retention scan is served by %s", async (table, index) => {
		const { results } = await env.DB.prepare(
			`EXPLAIN QUERY PLAN SELECT rowid FROM ${table} WHERE created_at < ? LIMIT 500`
		)
			.bind(1)
			.all<{ detail: string }>();
		expect(results.map((r) => r.detail).join(" ")).toContain(index);
	});
});
