import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
	commentsResourceUri,
	issueResourceUri,
	MAX_COMMENTS_IN_RESOURCE,
	parseResourceUri,
	readResource,
	visibleResource,
	visibleResources,
} from "../mcp/resources";
import type { ServiceCtx } from "../services/types";
import {
	seedGroupGrant,
	seedIssue,
	seedIssues,
	seedMember,
	seedProject,
	seedProjectFixture,
	seedUser,
} from "./helpers";

// Resource reads are on the subscription re-read path, so their D1 cost is part of the
// feature's cost. These tests count what reaches D1, not just the payload:
// - opening a listen validates each distinct issue once in a batch (not two get_issue
//   reads per URI),
// - the comments resource fetches at most MAX_COMMENTS_IN_RESOURCE + 1 rows from SQL and
//   still returns the newest 100 oldest-first with `truncated: true`,
// - the issue resource payload keeps its assignee shape without reading the full get_issue
//   enrichment.

interface SqlTrace {
	method: string;
	sql: string;
	rows: number;
}

interface D1Measurement<T> {
	result: T;
	statements: number;
	roundTrips: number;
	traces: SqlTrace[];
}

async function measureD1<T>(fn: () => Promise<T>): Promise<D1Measurement<T>> {
	const traces: SqlTrace[] = [];
	let statements = 0;
	let roundTrips = 0;
	const origPrepare = env.DB.prepare.bind(env.DB);
	const origBatch = env.DB.batch.bind(env.DB);
	const meta = new WeakMap<object, string>();

	const record = (method: string, sql: string, rows: number) => {
		traces.push({ method, sql, rows });
	};

	const wrap = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement => {
		meta.set(stmt, sql);
		return new Proxy(stmt, {
			get(target, prop) {
				if (prop === "__inner") return target;
				const value = Reflect.get(target, prop);
				if (typeof value !== "function") return value;
				if (prop === "bind") {
					return (...args: unknown[]) =>
						wrap((value as (...a: unknown[]) => D1PreparedStatement).apply(target, args), sql);
				}
				if (prop === "all" || prop === "run") {
					return async (...args: unknown[]) => {
						roundTrips++;
						const res = await value.apply(target, args);
						record(String(prop), sql, res?.results?.length ?? 0);
						return res;
					};
				}
				if (prop === "get" || prop === "first") {
					return async (...args: unknown[]) => {
						roundTrips++;
						const res = await value.apply(target, args);
						record(String(prop), sql, res === null || res === undefined ? 0 : 1);
						return res;
					};
				}
				if (prop === "raw") {
					return async (...args: unknown[]) => {
						roundTrips++;
						// Call raw() itself: it preserves duplicate column names (users.id and
						// issue_comments.id), unlike converting through all()'s object rows.
						const res = await value.apply(target, args);
						const opts = args[0] as { columnNames?: boolean } | undefined;
						const rows = Array.isArray(res)
							? opts?.columnNames
								? Math.max(0, res.length - 1)
								: res.length
							: 0;
						record("raw", sql, rows);
						return res;
					};
				}
				return value.bind(target);
			},
		});
	};

	vi.spyOn(env.DB, "prepare").mockImplementation((q: string) => {
		statements++;
		return wrap(origPrepare(q), q);
	});
	vi.spyOn(env.DB, "batch").mockImplementation(async (stmts: D1PreparedStatement[]) => {
		roundTrips++;
		const sqls = stmts.map((stmt) => {
			const inner = (stmt as unknown as { __inner?: object }).__inner ?? stmt;
			return meta.get(inner) ?? "";
		});
		const inners = stmts.map(
			(stmt) => (stmt as unknown as { __inner?: D1PreparedStatement }).__inner ?? stmt
		);
		const results = await origBatch(inners);
		for (let i = 0; i < results.length; i++) {
			record("batch", sqls[i], results[i].results?.length ?? 0);
		}
		return results;
	});

	try {
		const result = await fn();
		return { result, statements, roundTrips, traces };
	} finally {
		vi.restoreAllMocks();
	}
}

function commentRows(m: D1Measurement<unknown>): number {
	return m.traces
		.filter((trace) => /from\s+"?issue_comments"?/i.test(trace.sql))
		.reduce((total, trace) => total + trace.rows, 0);
}

function payloadOf(result: Awaited<ReturnType<typeof readResource>>): Record<string, unknown> {
	return JSON.parse(result.contents[0].text) as Record<string, unknown>;
}

describe("MCP resource read cost", () => {
	let workspaceId: string;
	let userId: string;
	let projectId: string;
	let ownerCtx: ServiceCtx;
	let issueIds: string[];
	let uris: string[];
	let detailedIssueId: string;
	let fullPageIssueId: string;
	let commentIds: string[];
	let pageCommentIds: string[];
	let hiddenProjectId: string;
	let hiddenIssueId: string;

	beforeAll(async () => {
		const f = await seedProjectFixture({ role: "owner" });
		workspaceId = f.workspaceId;
		userId = f.userId;
		projectId = f.projectId;
		ownerCtx = {
			db: env.DB,
			kv: env.KV,
			r2: env.R2,
			workspaceId,
			userId,
			role: "owner",
		} as ServiceCtx;

		const createdAt = Math.floor(Date.now() / 1000) - 5000;
		issueIds = await seedIssues(
			workspaceId,
			projectId,
			userId,
			Array.from({ length: 25 }, (_, i) => ({ title: `issue ${i}`, createdAt }))
		);
		uris = issueIds.flatMap((id) => [
			issueResourceUri(projectId, id),
			commentsResourceUri(projectId, id),
		]);

		const detailed = await seedIssue(workspaceId, projectId, userId, {
			title: "Detailed issue",
			assigneeId: userId,
		});
		detailedIssueId = detailed.id;
		const page = await seedIssue(workspaceId, projectId, userId, { title: "Full page" });
		fullPageIssueId = page.id;

		const base = Math.floor(Date.now() / 1000) - 1000;
		commentIds = Array.from({ length: 250 }, () => crypto.randomUUID());
		pageCommentIds = Array.from({ length: MAX_COMMENTS_IN_RESOURCE }, () => crypto.randomUUID());
		await env.DB.batch([
			...commentIds.map((id, i) =>
				env.DB.prepare(
					"INSERT INTO issue_comments (id, issue_id, author_id, body, created_at, updated_at, author_kind) VALUES (?, ?, ?, ?, ?, ?, ?)"
				).bind(id, detailedIssueId, userId, `comment ${i}`, base + i, base + i, "agent")
			),
			...pageCommentIds.map((id, i) =>
				env.DB.prepare(
					"INSERT INTO issue_comments (id, issue_id, author_id, body, created_at, updated_at, author_kind) VALUES (?, ?, ?, ?, ?, ?, ?)"
				).bind(id, fullPageIssueId, userId, `page ${i}`, base + i, base + i, "agent")
			),
		]);

		const hiddenProject = await seedProject(workspaceId, "HIDDEN");
		hiddenProjectId = hiddenProject.id;
		const hiddenIssue = await seedIssue(workspaceId, hiddenProject.id, userId, {
			title: "Hidden issue",
		});
		hiddenIssueId = hiddenIssue.id;
	});
	afterEach(() => vi.restoreAllMocks());

	it("validates each distinct issue once for 1, 25 and 50 URIs", async () => {
		for (const n of [1, 25, 50]) {
			const subset = uris.slice(0, n);
			const distinctIssues = new Set(subset.map((uri) => parseResourceUri(uri)?.issueId)).size;
			const m = await measureD1(() => visibleResources(ownerCtx, subset));
			const refs = m.result;

			expect(refs.map((ref) => ref.uri)).toEqual(subset);
			// One statement for the whole batch, including the 50-URI (25-issue) case.
			expect(m.roundTrips).toBeLessThanOrEqual(1);
			expect(m.statements).toBeLessThanOrEqual(1);
			// Each distinct issue is returned by SQL once, not once per URI.
			expect(m.traces.reduce((total, trace) => total + trace.rows, 0)).toBe(distinctIssues);
		}
	});

	it("drops hidden, wrong-project, malformed and duplicate URIs while preserving order", async () => {
		const member = await seedUser(`member-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, member.id, "member");
		await seedGroupGrant(workspaceId, member.id, projectId, "member");
		const memberCtx = {
			db: env.DB,
			kv: env.KV,
			r2: env.R2,
			workspaceId,
			userId: member.id,
			role: "member",
		} as ServiceCtx;

		const visibleIssue = issueResourceUri(projectId, issueIds[0]);
		const visibleComments = commentsResourceUri(projectId, issueIds[0]);
		const otherProject = await seedProject(workspaceId, "OTHER");
		const wrongProject = issueResourceUri(otherProject.id, issueIds[0]);
		const hiddenIssue = issueResourceUri(hiddenProjectId, hiddenIssueId);
		const malformed = "projektor://projects/not-a-uuid/issues/nope";

		const refs = await visibleResources(memberCtx, [
			visibleIssue,
			visibleIssue,
			wrongProject,
			hiddenIssue,
			malformed,
			visibleComments,
		]);
		expect(refs.map((ref) => ref.uri)).toEqual([visibleIssue, visibleComments]);
		expect(await visibleResource(memberCtx, visibleIssue)).toMatchObject({ uri: visibleIssue });
		expect(await visibleResource(memberCtx, hiddenIssue)).toBeNull();
		expect(await visibleResource(memberCtx, malformed)).toBeNull();

		// The URI's project must match the issue's actual project even for an owner who can
		// see every project.
		expect(await visibleResources(ownerCtx, [wrongProject])).toEqual([]);
	});

	it("comments resource fetches at most 101 rows and returns the newest 100 oldest-first", async () => {
		const uri = commentsResourceUri(projectId, detailedIssueId);
		const m = await measureD1(() => readResource(ownerCtx, uri));
		const payload = payloadOf(m.result);

		const rows = commentRows(m);
		expect(rows).toBe(MAX_COMMENTS_IN_RESOURCE + 1);
		expect(m.roundTrips).toBeLessThanOrEqual(3);
		expect(m.statements).toBeLessThanOrEqual(3);

		const comments = payload.comments as Array<{ body: string }>;
		expect(comments).toHaveLength(MAX_COMMENTS_IN_RESOURCE);
		expect(comments.map((comment) => comment.body)).toEqual(
			Array.from(
				{ length: MAX_COMMENTS_IN_RESOURCE },
				(_, i) => `comment ${250 - MAX_COMMENTS_IN_RESOURCE + i}`
			)
		);
		expect(payload.truncated).toBe(true);
		expect(payload.cursor).toBe(commentIds[commentIds.length - 1]);
		expect(payload.viewer).toBe(userId);
		expect(payload.issue).toMatchObject({ id: detailedIssueId, projectId });
	});

	it("the comments tail query uses the (issue_id, created_at) index without a sort", async () => {
		const { results } = await env.DB.prepare(
			"EXPLAIN QUERY PLAN " +
				"SELECT c.id FROM issue_comments c JOIN users u ON c.author_id = u.id " +
				"WHERE c.issue_id = ? ORDER BY c.created_at DESC, c.rowid DESC LIMIT 101"
		)
			.bind(detailedIssueId)
			.all<{ detail: string }>();
		const plan = results.map((row) => row.detail).join("\n");
		expect(plan).toContain("issue_comments_issue_created_idx");
		expect(plan).not.toContain("TEMP B-TREE");
	});

	it("comments resource returns an exactly-100 thread without truncation", async () => {
		const uri = commentsResourceUri(projectId, fullPageIssueId);
		const m = await measureD1(() => readResource(ownerCtx, uri));
		const payload = payloadOf(m.result);

		const rows = commentRows(m);
		expect(rows).toBe(MAX_COMMENTS_IN_RESOURCE);
		const comments = payload.comments as Array<{ body: string }>;
		expect(comments.map((comment) => comment.body)).toEqual(
			Array.from({ length: MAX_COMMENTS_IN_RESOURCE }, (_, i) => `page ${i}`)
		);
		expect("truncated" in payload).toBe(false);
		expect(payload.cursor).toBe(pageCommentIds[pageCommentIds.length - 1]);
	});

	it("issue resource keeps the assignee payload without the full get_issue enrichment", async () => {
		const uri = issueResourceUri(projectId, detailedIssueId);
		const m = await measureD1(() => readResource(ownerCtx, uri));
		const payload = payloadOf(m.result);

		expect(m.roundTrips).toBeLessThanOrEqual(2);
		expect(m.statements).toBeLessThanOrEqual(2);
		expect(payload.issue).toMatchObject({
			id: detailedIssueId,
			projectId,
			assigneeId: userId,
			assignees: [expect.objectContaining({ id: userId })],
		});
	});
});
