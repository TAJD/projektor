// PROJ-1187: per-project sprint numbers and the "KEY/sprint/N" ref get_sprint accepts.

import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createSprint as createSprintService } from "../services/sprints";
import type { ServiceCtx } from "../services/types";
import { authHeaders, seedFixture, seedProject, seedProjectFixture, toolError } from "./helpers";

type Fixture = Awaited<ReturnType<typeof seedProjectFixture>>;

async function createSprint(f: Fixture, body: Record<string, unknown>) {
	const res = await SELF.fetch("http://localhost/api/sprints", {
		method: "POST",
		headers: authHeaders(f.token, f.slug),
		body: JSON.stringify(body),
	});
	expect(res.status).toBe(201);
	return (await res.json()) as { id: string; number: number };
}

function getSprintRest(f: { token: string; slug: string }, idOrRef: string) {
	return SELF.fetch(`http://localhost/api/sprints/${encodeURIComponent(idOrRef)}`, {
		headers: authHeaders(f.token, f.slug),
	});
}

async function callTool(f: Fixture, name: string, args: Record<string, unknown>) {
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
	const json = (await res.json()) as { result?: { content?: Array<{ text: string }> } };
	const err = toolError(json);
	const text = json.result?.content?.[0]?.text;
	return { err, data: text && !err ? JSON.parse(text) : undefined };
}

describe("sprint numbers (PROJ-1187)", () => {
	it("numbers sprints 1, 2, 3 per project, independently in each project", async () => {
		const f = await seedProjectFixture({ role: "owner" });
		const other = await seedProject(f.workspaceId, "OTH");

		const a = await createSprint(f, { projectId: f.projectId, name: "A" });
		const b = await createSprint(f, { projectId: f.projectId, name: "B" });
		const x = await createSprint(f, { projectId: other.id, name: "X" });
		const c = await createSprint(f, { projectId: f.projectId, name: "C" });

		expect([a.number, b.number, c.number]).toEqual([1, 2, 3]);
		expect(x.number).toBe(1);
	});

	it("never reuses a number, even after the newest sprint is deleted", async () => {
		const f = await seedProjectFixture();
		const created = [];
		for (const name of ["One", "Two", "Three"]) {
			created.push(await createSprint(f, { projectId: f.projectId, name }));
		}
		expect(created.map((s) => s.number)).toEqual([1, 2, 3]);
		const del = await SELF.fetch(`http://localhost/api/sprints/${created[2].id}`, {
			method: "DELETE",
			headers: authHeaders(f.token, f.slug),
		});
		expect(del.status).toBe(200);

		const next = await createSprint(f, { projectId: f.projectId, name: "Four" });
		expect(next.number).toBe(4);
		// The deleted sprint's link stays dead instead of opening the new sprint. (Checked in
		// the DB: one more request here would trip the /api write-burst rate limiter.)
		const holders = await env.DB.prepare(
			"SELECT name FROM sprints WHERE project_id = ? AND number = 3"
		)
			.bind(f.projectId)
			.all();
		expect(holders.results).toEqual([]);
	});

	it("gives concurrent creates in the same project distinct numbers", async () => {
		const f = await seedProjectFixture();
		// Through the service, not HTTP: a burst of six POSTs trips the /api rate limiter.
		const ctx = {
			db: env.DB,
			kv: env.KV,
			r2: env.R2,
			workspaceId: f.workspaceId,
			userId: f.userId,
			role: "member",
		} as ServiceCtx;
		const created = await Promise.all(
			Array.from({ length: 6 }, (_, i) =>
				createSprintService(ctx, { projectId: f.projectId, name: `S${i}` })
			)
		);
		const numbers = created.map((s) => s.number).sort((p, q) => p - q);
		expect(numbers).toEqual([1, 2, 3, 4, 5, 6]);
	});

	it("rejects a duplicate number in the same project at the database", async () => {
		const f = await seedProjectFixture();
		await createSprint(f, { projectId: f.projectId, name: "One" });
		await expect(
			env.DB.prepare(
				`INSERT INTO sprints (id, workspace_id, project_id, number, name, status, created_at, updated_at)
				 VALUES (?, ?, ?, 1, 'Dup', 'planned', 0, 0)`
			)
				.bind(crypto.randomUUID(), f.workspaceId, f.projectId)
				.run()
		).rejects.toThrow(/UNIQUE/);
	});

	it("returns the number from get and list", async () => {
		const f = await seedProjectFixture();
		const s = await createSprint(f, { projectId: f.projectId, name: "Listed" });

		const got = (await (await getSprintRest(f, s.id)).json()) as { number: number };
		expect(got.number).toBe(1);

		const list = await SELF.fetch(`http://localhost/api/sprints?projectId=${f.projectId}`, {
			headers: authHeaders(f.token, f.slug),
		});
		const { items } = (await list.json()) as { items: Array<{ number: number }> };
		expect(items.map((i) => i.number)).toEqual([1]);
	});
});

describe("get_sprint by ref (PROJ-1187)", () => {
	it("resolves PROJ/sprint/N over REST (slashes percent-encoded) and MCP, identically", async () => {
		const f = await seedProjectFixture();
		await createSprint(f, { projectId: f.projectId, name: "First" });
		const second = await createSprint(f, { projectId: f.projectId, name: "Second" });

		const rest = await getSprintRest(f, "PROJ/sprint/2");
		expect(rest.status).toBe(200);
		const restBody = (await rest.json()) as { id: string; name: string; number: number };
		expect(restBody).toMatchObject({ id: second.id, name: "Second", number: 2 });

		const mcp = await callTool(f, "get_sprint", { id: "PROJ/sprint/2" });
		expect(mcp.err).toBeUndefined();
		expect(mcp.data).toEqual(restBody);

		const create = await callTool(f, "create_sprint", { projectId: f.projectId, name: "Third" });
		expect(create.data).toMatchObject({ number: 3 });
	});

	it("answers not found for an unknown number, a hidden project and another workspace", async () => {
		const mine = await seedProjectFixture();
		await createSprint(mine, { projectId: mine.projectId, name: "Mine" });
		expect((await getSprintRest(mine, "PROJ/sprint/9")).status).toBe(404);

		// A project the member has no grant on.
		const hidden = await seedProject(mine.workspaceId, "HID");
		await env.DB.prepare(
			`INSERT INTO sprints (id, workspace_id, project_id, number, name, status, created_at, updated_at)
			 VALUES (?, ?, ?, 1, 'Hidden', 'planned', 0, 0)`
		)
			.bind(crypto.randomUUID(), mine.workspaceId, hidden.id)
			.run();
		expect((await getSprintRest(mine, "HID/sprint/1")).status).toBe(404);
		const mcp = await callTool(mine, "get_sprint", { id: "HID/sprint/1" });
		expect(mcp.err?.code).toBe("not_found");

		// Same key and number in another workspace resolves only there.
		const { workspace, token } = await seedFixture({ role: "owner" });
		const theirProject = await seedProject(workspace.id, "PROJ");
		await env.DB.prepare(
			`INSERT INTO sprints (id, workspace_id, project_id, number, name, status, created_at, updated_at)
			 VALUES (?, ?, ?, 2, 'Theirs', 'planned', 0, 0)`
		)
			.bind(crypto.randomUUID(), workspace.id, theirProject.id)
			.run();
		expect((await getSprintRest(mine, "PROJ/sprint/2")).status).toBe(404);
		const theirs = await getSprintRest({ token, slug: workspace.slug }, "PROJ/sprint/2");
		expect(((await theirs.json()) as { name: string }).name).toBe("Theirs");
	});

	it("rejects a malformed id as a validation error", async () => {
		const f = await seedProjectFixture();
		expect((await getSprintRest(f, "PROJ/sprints/1")).status).toBe(400);
		const mcp = await callTool(f, "get_sprint", { id: "proj/sprint/1" });
		expect(mcp.err?.code).toBe("validation");
	});
});
