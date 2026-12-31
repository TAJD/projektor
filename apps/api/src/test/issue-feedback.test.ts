// PROJ-1176: getIssue returns the feedback that became the issue.

import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getIssue } from "../services/issues";
import type { ServiceCtx } from "../services/types";
import {
	authHeaders,
	seedGroupGrant,
	seedIssue,
	seedMember,
	seedProject,
	seedProjectFixture,
	seedToken,
	seedUser,
} from "./helpers";
import { resetRateLimits } from "./rate-limit-reset";

type Fixture = Awaited<ReturnType<typeof seedProjectFixture>>;
type FeedbackBlock = {
	total: number;
	items: Array<Record<string, unknown> & { id: string; body: string | null }>;
};

async function seedSource(workspaceId: string, projectId: string, userId: string): Promise<string> {
	const id = crypto.randomUUID();
	await env.DB.prepare(
		`INSERT INTO feedback_sources (id, token_hash, workspace_id, project_id, name, created_by, created_at)
		 VALUES (?, ?, ?, ?, 'Widget', ?, 1)`
	)
		.bind(id, crypto.randomUUID(), workspaceId, projectId, userId)
		.run();
	return id;
}

async function seedFeedback(
	f: Readonly<{ workspaceId: string; projectId: string; sourceId: string }>,
	opts: Readonly<{
		body?: string | null;
		createdAt?: number;
		linkedIssueId?: string | null;
		label?: string;
	}> = {}
): Promise<string> {
	const id = crypto.randomUUID();
	await env.DB.prepare(
		`INSERT INTO feedback (id, source_id, workspace_id, project_id, rating, rating_scale, body,
		   submitter_label, app_version, status, linked_issue_id, created_at)
		 VALUES (?, ?, ?, ?, 4, 'five_star', ?, ?, '1.2.0', 'actioned', ?, ?)`
	)
		.bind(
			id,
			f.sourceId,
			f.workspaceId,
			f.projectId,
			opts.body === undefined ? "Great" : opts.body,
			opts.label ?? "alice@example.com",
			opts.linkedIssueId ?? null,
			opts.createdAt ?? 100
		)
		.run();
	return id;
}

async function setup() {
	const f = await seedProjectFixture({ role: "owner" });
	const sourceId = await seedSource(f.workspaceId, f.projectId, f.userId);
	const issue = await seedIssue(f.workspaceId, f.projectId, f.userId, { title: "From feedback" });
	return { f, sourceId, issueId: issue.id, base: { ...f, sourceId } };
}

function ctxFor(f: Fixture, role = "owner"): ServiceCtx {
	return {
		db: env.DB,
		kv: env.KV,
		r2: env.R2,
		workspaceId: f.workspaceId,
		userId: f.userId,
		role,
	} as ServiceCtx;
}

async function restIssue(f: Fixture, issueId: string): Promise<Record<string, unknown>> {
	const res = await SELF.fetch(`http://localhost/api/issues/${issueId}`, {
		headers: authHeaders(f.token, f.slug),
	});
	expect(res.status).toBe(200);
	return (await res.json()) as Record<string, unknown>;
}

const mcpIssue = (f: Fixture, args: Record<string, unknown>) => mcpCall(f, "get_issue", args);

async function mcpCall(
	f: Fixture,
	name: string,
	args: Record<string, unknown>
): Promise<Record<string, unknown>> {
	await resetRateLimits();
	const res = await SELF.fetch(`http://localhost/mcp/${f.workspaceId}`, {
		method: "POST",
		headers: { Authorization: `Bearer ${f.token}`, "Content-Type": "application/json" },
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name, arguments: args },
		}),
	});
	const body = (await res.json()) as { result?: { content?: Array<{ text: string }> } };
	return JSON.parse(body.result?.content?.[0].text ?? JSON.stringify(body));
}

afterEach(() => vi.restoreAllMocks());

describe("PROJ-1176: feedback on getIssue", () => {
	it("REST and MCP return the linked items; the key is absent when there are none", async () => {
		const { f, base, issueId } = await setup();
		const bare = await seedIssue(f.workspaceId, f.projectId, f.userId, { title: "Bare" });
		expect(await restIssue(f, issueId)).not.toHaveProperty("feedback");
		expect(await mcpIssue(f, { id: issueId })).not.toHaveProperty("feedback");

		const fbId = await seedFeedback(base, { linkedIssueId: issueId });
		await seedFeedback(base);

		const expected = {
			total: 1,
			items: [
				{
					id: fbId,
					projectId: f.projectId,
					rating: 4,
					ratingScale: "five_star",
					body: "Great",
					submitterLabel: "alice@example.com",
					appVersion: "1.2.0",
					sourceName: "Widget",
					status: "actioned",
					createdAt: 100,
				},
			],
		};
		expect((await restIssue(f, issueId)).feedback).toEqual(expected);
		expect((await mcpIssue(f, { id: issueId })).feedback).toEqual(expected);
		expect((await mcpIssue(f, { id: issueId, verbose: true })).feedback).toEqual(expected);
		expect((await mcpIssue(f, { id: issueId, fields: ["feedback"] })).feedback).toEqual(expected);
		expect(await mcpIssue(f, { id: issueId, view: "summary" })).not.toHaveProperty("feedback");
		expect(await restIssue(f, bare.id)).not.toHaveProperty("feedback");
	});

	it("an issue made by bulk convert shows every merged item", async () => {
		const { f, base } = await setup();
		const ids = [
			await seedFeedback(base, { body: "one", createdAt: 1 }),
			await seedFeedback(base, { body: "two", createdAt: 2 }),
		];
		const res = await SELF.fetch(
			`http://localhost/api/projects/${f.projectId}/feedback/bulk-convert-to-issue`,
			{
				method: "POST",
				headers: authHeaders(f.token, f.slug),
				body: JSON.stringify({ feedbackIds: ids }),
			}
		);
		expect(res.status).toBeLessThan(300);
		const { id } = (await res.json()) as { id: string };
		const fb = (await restIssue(f, id)).feedback as FeedbackBlock;
		expect(fb.total).toBe(2);
		expect(fb.items.map((i) => i.body)).toEqual(["two", "one"]);
	});

	it.each(["single", "bulk"] as const)(
		"a shared issue made by %s conversion doesn't name the sender (PROJ-1180)",
		async (kind) => {
			const { f, base } = await setup();
			const fbId = await seedFeedback(base, { body: "Slow page", label: "bob@example.com" });
			const post = (path: string, body: unknown = {}) =>
				SELF.fetch(`http://localhost/api/${path}`, {
					method: "POST",
					headers: authHeaders(f.token, f.slug),
					body: JSON.stringify(body),
				});
			const converted = await (kind === "single"
				? post(`projects/${f.projectId}/feedback/${fbId}/convert-to-issue`)
				: post(`projects/${f.projectId}/feedback/bulk-convert-to-issue`, { feedbackIds: [fbId] }));
			const { id } = (await converted.json()) as { id: string };

			const { token } = (await (await post(`issues/${id}/share`)).json()) as { token: string };
			const shared = await (await SELF.fetch(`http://localhost/api/share/${token}`)).text();
			expect(shared).toContain("Slow page");
			expect(shared).not.toContain("bob@example.com");

			const issue = await restIssue(f, id);
			expect(`${issue.title} ${issue.body}`).not.toContain("bob@example.com");
			expect((issue.feedback as FeedbackBlock).items[0].submitterLabel).toBe("bob@example.com");
			const viaMcp = (await mcpIssue(f, { id })).feedback as FeedbackBlock;
			expect(viaMcp.items[0].submitterLabel).toBe("bob@example.com");
		}
	);

	it("returns the newest 20 of 21 with the full total", async () => {
		const { f, base, issueId } = await setup();
		for (let n = 1; n <= 21; n++) {
			await seedFeedback(base, { linkedIssueId: issueId, body: `c${n}`, createdAt: n });
		}
		const fb = (await restIssue(f, issueId)).feedback as FeedbackBlock;
		expect(fb.total).toBe(21);
		expect(fb.items).toHaveLength(20);
		expect(fb.items[0].body).toBe("c21");
		expect(fb.items[19].body).toBe("c2");
	});

	it("cuts a long comment to 1000 characters and flags it", async () => {
		const { f, base, issueId } = await setup();
		await seedFeedback(base, { linkedIssueId: issueId, body: "x".repeat(1001), createdAt: 2 });
		await seedFeedback(base, { linkedIssueId: issueId, body: "y".repeat(1000), createdAt: 1 });
		const fb = (await restIssue(f, issueId)).feedback as FeedbackBlock;
		expect(fb.items[0].body).toBe("x".repeat(1000));
		expect(fb.items[0].bodyTruncated).toBe(true);
		expect(fb.items[1].body).toBe("y".repeat(1000));
		expect(fb.items[1]).not.toHaveProperty("bodyTruncated");
	});

	it("hides feedback from a project the caller cannot read, and from other workspaces", async () => {
		const { f, issueId } = await setup();
		const member = await seedUser(`m-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(f.workspaceId, member.id, "member");
		await seedGroupGrant(f.workspaceId, member.id, f.projectId, "member");
		const token = await seedToken(f.workspaceId, member.id);
		const memberFixture = { ...f, userId: member.id, token } as Fixture;

		const hidden = await seedProject(f.workspaceId, "HID");
		const hiddenSource = await seedSource(f.workspaceId, hidden.id, f.userId);
		await seedFeedback(
			{ workspaceId: f.workspaceId, projectId: hidden.id, sourceId: hiddenSource },
			{ linkedIssueId: issueId }
		);

		const other = await seedProjectFixture({ role: "owner" });
		const otherSource = await seedSource(other.workspaceId, other.projectId, other.userId);
		await seedFeedback({ ...other, sourceId: otherSource }, { linkedIssueId: issueId });

		expect(await restIssue(memberFixture, issueId)).not.toHaveProperty("feedback");
		const asOwner = (await restIssue(f, issueId)).feedback as FeedbackBlock;
		expect(asOwner.total).toBe(1);
	});

	it("hides the submitter from the anonymous public viewer only", async () => {
		const { f, base, issueId } = await setup();
		await seedFeedback(base, { linkedIssueId: issueId, label: "bob-secret@example.com" });
		const viewer = await seedUser(`p-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(f.workspaceId, viewer.id, "viewer");
		await seedGroupGrant(f.workspaceId, viewer.id, f.projectId, "viewer");
		const read = async (method: "public" | "access") => {
			const ctx = {
				...ctxFor(f, "viewer"),
				userId: viewer.id,
				auth: { kind: "human", method },
			} as ServiceCtx;
			return (await getIssue(ctx, { id: issueId })).feedback as FeedbackBlock;
		};

		const anonymous = await read("public");
		expect(anonymous.items[0].body).toBe("Great");
		expect(anonymous.items[0]).not.toHaveProperty("submitterLabel");
		expect((await read("access")).items[0].submitterLabel).toBe("bob-secret@example.com");
	});

	it("start_work leaves the feedback to get_issue, over REST and MCP", async () => {
		const { f, base, issueId } = await setup();
		await seedFeedback(base, { linkedIssueId: issueId });
		const second = await seedIssue(f.workspaceId, f.projectId, f.userId, { title: "Second" });
		await seedFeedback(base, { linkedIssueId: second.id });

		const viaMcp = await mcpCall(f, "start_work", { issue: issueId, name: "w1" });
		expect(viaMcp.issue).toMatchObject({ title: "From feedback" });
		expect(viaMcp.issue).not.toHaveProperty("feedback");

		const res = await SELF.fetch("http://localhost/api/agents/start-work", {
			method: "POST",
			headers: authHeaders(f.token, f.slug),
			body: JSON.stringify({ issue: second.id, name: "w2" }),
		});
		expect(res.status).toBe(201);
		const viaRest = (await res.json()) as { issue: Record<string, unknown> };
		expect(viaRest.issue).toMatchObject({ title: "Second" });
		expect(viaRest.issue).not.toHaveProperty("feedback");
	});

	it("the shared issue carries no feedback or submitter", async () => {
		const { f, base, issueId } = await setup();
		await seedFeedback(base, { linkedIssueId: issueId, label: "bob-secret@example.com" });
		const share = await SELF.fetch(`http://localhost/api/issues/${issueId}/share`, {
			method: "POST",
			headers: authHeaders(f.token, f.slug),
		});
		const { token } = (await share.json()) as { token: string };
		const res = await SELF.fetch(`http://localhost/api/share/${token}`);
		expect(res.status).toBe(200);
		const text = await res.text();
		expect(JSON.parse(text)).not.toHaveProperty("feedback");
		expect(text).not.toContain("bob-secret");
	});

	it("reads the feedback through the linked_issue index", async () => {
		const { f, base, issueId } = await setup();
		// Stats gathered while no feedback is linked are what make the planner drop the index.
		await env.DB.prepare("UPDATE feedback SET linked_issue_id = NULL").run();
		await env.DB.prepare(
			`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500)
			 INSERT INTO feedback (id, source_id, workspace_id, project_id, body, status, created_at)
			 SELECT 'unlinked-' || i, ?, ?, ?, 'x', 'new', i FROM n`
		)
			.bind(base.sourceId, f.workspaceId, f.projectId)
			.run();
		await env.DB.prepare("ANALYZE").run();
		await seedFeedback(base, { linkedIssueId: issueId });
		let captured: { sql: string; args: unknown[] } | null = null;
		const origPrepare = env.DB.prepare.bind(env.DB);
		vi.spyOn(env.DB, "prepare").mockImplementation((q: string) => {
			const stmt = origPrepare(q);
			if (!q.includes("FROM feedback f")) return stmt;
			const origBind = stmt.bind.bind(stmt);
			stmt.bind = (...args: unknown[]) => {
				captured = { sql: q, args };
				return origBind(...args);
			};
			return stmt;
		});
		await getIssue(ctxFor(f), { id: issueId });
		vi.restoreAllMocks();
		expect(captured).not.toBeNull();
		const { sql, args } = captured as unknown as { sql: string; args: unknown[] };
		const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
			.bind(...args)
			.all<{ detail: string }>();
		expect(results.map((r) => r.detail).join("\n")).toContain("idx_feedback_linked_issue");
	});
});
