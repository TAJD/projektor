import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { seedSchoolDefaults } from "./seed";

async function newWorkspace(): Promise<string> {
	const id = crypto.randomUUID();
	await env.DB.prepare("INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)")
		.bind(id, "School WS", `school-${id.slice(0, 8)}`, Math.floor(Date.now() / 1000))
		.run();
	return id;
}

async function schoolRows(workspaceId: string) {
	const status = await env.DB.prepare(
		"SELECT name, category FROM task_statuses WHERE workspace_id = ? AND key = 'dropped'"
	)
		.bind(workspaceId)
		.all<{ name: string; category: string }>();
	const fields = await env.DB.prepare(
		"SELECT key, type, options FROM custom_field_definitions WHERE workspace_id = ? AND key IN ('estimate_hours', 'size') AND project_id IS NULL ORDER BY key"
	)
		.bind(workspaceId)
		.all<{ key: string; type: string; options: string | null }>();
	return { status: status.results, fields: fields.results };
}

describe("school defaults", () => {
	it("adds the dropped status (cancelled) and the estimate/size fields, once", async () => {
		const ws = await newWorkspace();
		await seedSchoolDefaults(env.DB, ws);
		await seedSchoolDefaults(env.DB, ws);

		const { status, fields } = await schoolRows(ws);
		expect(status).toEqual([{ name: "見送り", category: "cancelled" }]);
		expect(fields).toEqual([
			{ key: "estimate_hours", type: "number", options: null },
			{ key: "size", type: "select", options: JSON.stringify(["S", "M", "L", "XL"]) },
		]);
	});

	it("is applied by /bootstrap", async () => {
		const res = await SELF.fetch("http://localhost/bootstrap", {
			headers: { "X-Bootstrap-Secret": "test-bootstrap-secret-do-not-use-in-production" },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { workspace: { id: string } };
		const { status, fields } = await schoolRows(body.workspace.id);
		expect(status).toHaveLength(1);
		expect(fields.map((f) => f.key)).toEqual(["estimate_hours", "size"]);
	});
});
