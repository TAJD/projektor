import { env, SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import m0090 from "../../../../packages/db/migrations/0090_drop_issue_labels.sql?raw";
import {
	authHeaders,
	restorePre0090LabelSchema,
	seedIssue,
	seedIssueTags,
	seedProjectFixture,
} from "./helpers";

function statements(sql: string): string[] {
	return sql
		.split(";")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
}

async function runMigration() {
	for (const stmt of statements(m0090)) {
		await env.DB.prepare(stmt).run();
	}
}

async function schemaObjects(): Promise<string[]> {
	const { results } = await env.DB.prepare(
		"SELECT name FROM sqlite_master WHERE name LIKE '%issue_labels%' ORDER BY name"
	).all<{ name: string }>();
	return results.map((r) => r.name);
}

async function hasLabelsColumn(): Promise<boolean> {
	const row = await env.DB.prepare(
		"SELECT 1 AS present FROM pragma_table_info('issues') WHERE name = 'labels'"
	).first<{ present: number }>();
	return row !== null;
}

describe("0090 drops issues.labels and issue_labels", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let userId: string;
	let projectId: string;

	const prevApiMax = env.RATE_LIMIT_API_MAX;
	beforeAll(() => {
		env.RATE_LIMIT_API_MAX = "10000";
	});
	afterAll(() => {
		env.RATE_LIMIT_API_MAX = prevApiMax;
	});

	beforeEach(async () => {
		await restorePre0090LabelSchema();
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture());
	});

	async function legacyIssue(title: string, labels: string[]) {
		const issue = await seedIssue(workspaceId, projectId, userId, { title });
		await env.DB.prepare("UPDATE issues SET labels = ? WHERE id = ?")
			.bind(JSON.stringify(labels), issue.id)
			.run();
		for (const label of labels) {
			await env.DB.prepare(
				"INSERT INTO issue_labels (issue_id, workspace_id, label) VALUES (?, ?, ?)"
			)
				.bind(issue.id, workspaceId, label)
				.run();
		}
		await seedIssueTags(workspaceId, projectId, issue.id, labels);
		return issue.id;
	}

	async function api<T>(path: string): Promise<T> {
		const res = await SELF.fetch(`http://localhost/api${path}`, {
			headers: authHeaders(token, slug),
		});
		expect(res.status).toBe(200);
		return (await res.json()) as T;
	}

	it("removes the column, the table and its indexes, and keeps every issue's tags", async () => {
		const bug = await legacyIssue("legacy bug", ["bug", "ui"]);
		const plain = await legacyIssue("legacy plain", []);
		const linksBefore = await env.DB.prepare(
			"SELECT issue_id, tag_id FROM issue_tags WHERE workspace_id = ? ORDER BY issue_id, tag_id"
		)
			.bind(workspaceId)
			.all();
		expect(await hasLabelsColumn()).toBe(true);
		expect(await schemaObjects()).toEqual([
			"idx_issue_labels_ws_label",
			"idx_issue_labels_ws_label_lower",
			"issue_labels",
		]);

		await runMigration();

		expect(await hasLabelsColumn()).toBe(false);
		expect(await schemaObjects()).toEqual([]);
		const linksAfter = await env.DB.prepare(
			"SELECT issue_id, tag_id FROM issue_tags WHERE workspace_id = ? ORDER BY issue_id, tag_id"
		)
			.bind(workspaceId)
			.all();
		expect(linksAfter.results).toEqual(linksBefore.results);
		expect(linksAfter.results).toHaveLength(2);

		const got = await api<{ labels: string[] }>(`/issues/${bug}`);
		expect(got.labels).toEqual(["bug", "ui"]);
		const none = await api<{ labels: string[] }>(`/issues/${plain}`);
		expect(none.labels).toEqual([]);

		const listed = await api<{ items: Array<{ id: string }> }>("/issues?labels=ui");
		expect(listed.items.map((i) => i.id)).toEqual([bug]);
		const hits = await api<Array<{ id: string }>>("/issues/search?q=ui");
		expect(hits.map((h) => h.id)).toEqual([bug]);
	});

	it("can be re-run up to the column drop, which SQLite can't guard", async () => {
		await runMigration();
		const [dropColumn, ...guarded] = statements(m0090).reverse();
		for (const stmt of guarded) {
			await env.DB.prepare(stmt).run();
		}
		await expect(env.DB.prepare(dropColumn).run()).rejects.toThrow(/labels/);
	});

	it("creating and labelling an issue works without the column", async () => {
		await runMigration();
		const res = await SELF.fetch("http://localhost/api/issues", {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ projectId, title: "after 0090", labels: ["fresh"] }),
		});
		expect(res.status).toBe(201);
		const { id } = (await res.json()) as { id: string };
		const patched = await SELF.fetch(`http://localhost/api/issues/${id}`, {
			method: "PATCH",
			headers: authHeaders(token, slug),
			body: JSON.stringify({ labels: ["fresh", "second"] }),
		});
		expect(patched.status).toBe(200);
		expect((await api<{ labels: string[] }>(`/issues/${id}`)).labels).toEqual(["fresh", "second"]);
	});
});
