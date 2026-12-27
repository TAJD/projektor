import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import {
	authHeaders,
	seedCustomFieldDef,
	seedCustomFieldValue,
	seedGroupGrant,
	seedIssue,
	seedMember,
	seedProject,
	seedProjectFixture,
	seedToken,
	seedUser,
	seedWorkspace,
	toolError,
} from "./helpers";

type Field = { key: string; label: string; type: string; value: string };
type Sprint = { id: string; name: string; customFields: Field[] };
type Def = { id: string; key: string; options: string[] | null; sprintCount?: number };

let token: string;
let slug: string;
let workspaceId: string;
let projectId: string;
let userId: string;

beforeEach(async () => {
	// These tests make more calls per token than the low test limit allows.
	const apiMax = env.RATE_LIMIT_API_MAX;
	env.RATE_LIMIT_API_MAX = "1000";
	onTestFinished(() => {
		env.RATE_LIMIT_API_MAX = apiMax;
	});
	({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture({ role: "owner" }));
});

async function rest(method: string, path: string, body?: unknown, as = token) {
	const res = await SELF.fetch(`http://localhost${path}`, {
		method,
		headers: authHeaders(as, slug),
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	// biome-ignore lint/suspicious/noExplicitAny: assertions check the shape
	return { status: res.status, body: (await res.json()) as any };
}

async function mcp(name: string, args: Record<string, unknown>, as = token) {
	const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers: authHeaders(as, slug),
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name, arguments: args },
		}),
	});
	const json = (await res.json()) as { result: { content: Array<{ text: string }> } };
	const error = toolError(json);
	// biome-ignore lint/suspicious/noExplicitAny: assertions check the shape
	return { error, data: (error ? undefined : JSON.parse(json.result.content[0].text)) as any };
}

type FieldOpts = {
	type?: string;
	options?: string[];
	projectId?: string | null;
	appliesTo?: "issue" | "sprint";
};

async function defineField(key: string, opts: FieldOpts = {}): Promise<string> {
	const { status, body } = await rest("POST", "/api/custom-fields", {
		key,
		label: key,
		type: "text",
		appliesTo: "sprint",
		...opts,
	});
	expect(status, JSON.stringify(body)).toBe(201);
	return body.id;
}

async function createSprint(customFields?: Record<string, unknown>, pid = projectId) {
	const { status, body } = await rest("POST", "/api/sprints", {
		projectId: pid,
		name: "Sprint",
		customFields,
	});
	expect(status, JSON.stringify(body)).toBe(201);
	return body.id as string;
}

async function getSprint(id: string): Promise<Sprint> {
	return (await rest("GET", `/api/sprints/${id}`)).body;
}

async function values(id: string): Promise<Record<string, string>> {
	return Object.fromEntries((await getSprint(id)).customFields.map((f) => [f.key, f.value]));
}

async function listIds(filter: Record<string, unknown>, pid?: string): Promise<string[]> {
	const query = new URLSearchParams({ customFields: JSON.stringify(filter) });
	if (pid) query.set("projectId", pid);
	const { status, body } = await rest("GET", `/api/sprints?${query}`);
	expect(status, JSON.stringify(body)).toBe(200);
	const ids = (body.items as Sprint[]).map((s) => s.id).sort();

	const viaMcp = await mcp("list_sprints", { customFields: filter, projectId: pid });
	expect((viaMcp.data.items as Sprint[]).map((s) => s.id).sort()).toEqual(ids);
	return ids;
}

async function count(sql: string, ...params: unknown[]): Promise<number> {
	const row = await env.DB.prepare(sql)
		.bind(...params)
		.first<{ n: number }>();
	return row?.n ?? 0;
}

const storedValues = (sprintId: string) =>
	count("SELECT COUNT(*) AS n FROM sprint_field_values WHERE sprint_id = ?", sprintId);

async function memberToken(role: "member" | "viewer" | "admin", grant?: string) {
	const user = await seedUser(`${role}-${crypto.randomUUID().slice(0, 8)}@example.com`);
	await seedMember(workspaceId, user.id, role);
	if (grant) await seedGroupGrant(workspaceId, user.id, grant, role);
	return seedToken(workspaceId, user.id);
}

describe("sprint field values", () => {
	const cases = [
		{ type: "text", good: "hello", bad: null },
		{ type: "number", good: "12.5", bad: "abc" },
		{ type: "date", good: "2026-12-01", bad: "not-a-date" },
		{ type: "select", good: "EU", bad: "Mars", options: ["EU", "US"] },
		{ type: "user", good: "some-user-id", bad: null },
	];

	for (const { type, good, bad, options } of cases) {
		it(`${type}: REST and MCP set, return and clear it`, async () => {
			await defineField("f", { type, options });

			const id = await createSprint({ f: good });
			expect((await getSprint(id)).customFields).toEqual([
				{ key: "f", label: "f", type, value: good },
			]);
			const listed = await rest("GET", `/api/sprints?projectId=${projectId}`);
			expect(listed.body.items[0].customFields).toHaveLength(1);

			const made = await mcp("create_sprint", { projectId, name: "M", customFields: { f: good } });
			const got = await mcp("get_sprint", { id: made.data.id });
			expect(got.data.customFields[0].value).toBe(good);
			await mcp("update_sprint", { id: made.data.id, customFields: { f: null } });
			expect(await values(made.data.id)).toEqual({});

			expect(
				(await rest("PATCH", `/api/sprints/${id}`, { customFields: { f: null } })).status
			).toBe(200);
			expect(await values(id)).toEqual({});
		});

		if (bad === null) continue;
		it(`${type}: a bad value writes nothing`, async () => {
			await defineField("f", { type, options });
			await defineField("other");

			const created = await rest("POST", "/api/sprints", {
				projectId,
				name: "Never",
				customFields: { other: "x", f: bad },
			});
			expect(created.status).toBe(400);
			const viaMcp = await mcp("create_sprint", {
				projectId,
				name: "Never",
				customFields: { other: "x", f: bad },
			});
			expect(viaMcp.error?.code).toBe("validation");
			expect(await count("SELECT COUNT(*) AS n FROM sprints WHERE project_id = ?", projectId)).toBe(
				0
			);
			// A refused create does not burn a sprint number.
			expect(await count("SELECT sprint_seq AS n FROM projects WHERE id = ?", projectId)).toBe(0);

			const id = await createSprint({ other: "kept" });
			const patch = { name: "Renamed", customFields: { other: "changed", f: bad } };
			expect((await rest("PATCH", `/api/sprints/${id}`, patch)).status).toBe(400);
			expect((await mcp("update_sprint", { id, ...patch })).error?.code).toBe("validation");
			expect((await getSprint(id)).name).toBe("Sprint");
			expect(await values(id)).toEqual({ other: "kept" });
		});
	}

	it("an unknown key, and an issue field's key, are refused", async () => {
		await defineField("points", { appliesTo: "issue" });
		for (const key of ["points", "nope"]) {
			const res = await rest("POST", "/api/sprints", {
				projectId,
				name: "S",
				customFields: { [key]: "1" },
			});
			expect(res.status).toBe(400);
		}
	});

	it("lists more sprints than one D1 query can bind, each with its values", async () => {
		const fieldId = await defineField("team");
		const ids = Array.from({ length: 150 }, () => crypto.randomUUID());
		await env.DB.batch(
			ids.flatMap((id, i) => [
				env.DB.prepare(
					`INSERT INTO sprints (id, workspace_id, project_id, number, name, status, created_at, updated_at)
					 VALUES (?, ?, ?, ?, 'S', 'planned', ?, ?)`
				).bind(id, workspaceId, projectId, i + 1, i, i),
				env.DB.prepare(
					"INSERT INTO sprint_field_values (sprint_id, field_id, value) VALUES (?, ?, ?)"
				).bind(id, fieldId, `v${i}`),
			])
		);

		const { body } = await rest("GET", `/api/sprints?projectId=${projectId}`);
		expect((body.items as Sprint[]).map((s) => s.customFields[0]?.value)).toEqual(
			ids.map((_, i) => `v${i}`)
		);
		expect(await listIds({ team: "v149" })).toEqual([ids[149]]);
	});
});

describe("keys and scope", () => {
	it("the same key works for issues and sprints", async () => {
		await defineField("team", { appliesTo: "issue" });
		await defineField("team", { appliesTo: "sprint" });

		const sprint = await createSprint({ team: "for sprint" });
		const issue = await rest("POST", "/api/issues", {
			projectId,
			title: "I",
			customFields: { team: "for issue" },
		});
		expect(issue.status).toBe(201);

		expect(await values(sprint)).toEqual({ team: "for sprint" });
		const got = await rest("GET", `/api/issues/${issue.body.id}`);
		expect(got.body.customFields.map((f: Field) => f.value)).toEqual(["for issue"]);
		const filtered = await rest("GET", "/api/issues?cfKey=team&cfValue=for%20issue");
		expect(filtered.body.items).toHaveLength(1);

		const dup = await rest("POST", "/api/custom-fields", {
			key: "team",
			label: "T",
			type: "text",
			appliesTo: "sprint",
		});
		expect(dup.status).toBe(409);
	});

	it("the same key in two projects filters each and both", async () => {
		const other = await seedProject(workspaceId, "TWO");
		await defineField("team", { projectId });
		await defineField("team", { projectId: other.id });
		const a = await createSprint({ team: "web" });
		const b = await createSprint({ team: "web" }, other.id);
		await createSprint({ team: "ops" }, other.id);

		expect(await listIds({ team: "web" }, projectId)).toEqual([a]);
		expect(await listIds({ team: "web" }, other.id)).toEqual([b]);
		expect(await listIds({ team: "web" })).toEqual([a, b].sort());
	});

	it("a project's field wins over the workspace's", async () => {
		const other = await seedProject(workspaceId, "TWO");
		await defineField("team", { type: "select", options: ["shared"] });
		const before = await createSprint({ team: "shared" });
		await defineField("team", { type: "select", options: ["own"], projectId });

		// The workspace value set before the project defined the key is hidden, not matched.
		expect(await values(before)).toEqual({});
		expect(await listIds({ team: "shared" }, projectId)).toEqual([]);

		const own = await createSprint({ team: "own" });
		const elsewhere = await createSprint({ team: "shared" }, other.id);
		expect(await values(own)).toEqual({ team: "own" });
		expect(await listIds({ team: "own" }, projectId)).toEqual([own]);
		expect(await listIds({ team: "shared" })).toEqual([elsewhere]);

		const refused = await rest("PATCH", `/api/sprints/${own}`, {
			customFields: { team: "shared" },
		});
		expect(refused.status).toBe(400);
	});

	it("filters by two fields at once", async () => {
		await defineField("team");
		await defineField("size", { type: "number" });
		const both = await createSprint({ team: "web", size: 3 });
		await createSprint({ team: "web", size: 4 });
		await createSprint({ size: 3 });

		expect(await listIds({ team: "web", size: 3 })).toEqual([both]);
		expect((await listIds({ team: "web" })).length).toBe(2);
	});

	it("an unknown filter key is a validation error", async () => {
		const other = await seedProject(workspaceId, "TWO");
		await defineField("theirs", { projectId: other.id });
		await defineField("issue_only", { appliesTo: "issue" });
		for (const key of ["nope", "theirs", "issue_only"]) {
			const query = new URLSearchParams({
				projectId,
				customFields: JSON.stringify({ [key]: "x" }),
			});
			expect((await rest("GET", `/api/sprints?${query}`)).status).toBe(400);
			const res = await mcp("list_sprints", { projectId, customFields: { [key]: "x" } });
			expect(res.error?.code).toBe("validation");
		}
		expect((await rest("GET", "/api/sprints?customFields=nonsense")).status).toBe(400);
	});

	it("another project's field and another workspace's field are unknown keys", async () => {
		const other = await seedProject(workspaceId, "TWO");
		await defineField("theirs", { projectId: other.id });
		const foreign = await seedWorkspace();
		await env.DB.prepare(
			`INSERT INTO custom_field_definitions (id, workspace_id, key, label, type, created_at, applies_to)
			 VALUES (?, ?, 'foreign', 'F', 'text', 0, 'sprint')`
		)
			.bind(crypto.randomUUID(), foreign.id)
			.run();

		const id = await createSprint();
		for (const key of ["theirs", "foreign"]) {
			const res = await rest("PATCH", `/api/sprints/${id}`, { customFields: { [key]: "x" } });
			expect(res.status).toBe(400);
			const viaMcp = await mcp("update_sprint", { id, customFields: { [key]: "x" } });
			expect(viaMcp.error?.code).toBe("validation");
		}
		expect(await storedValues(id)).toBe(0);
	});

	it("another workspace's sprint is not found", async () => {
		const id = await createSprint();
		const stranger = await seedProjectFixture({ role: "owner" });
		slug = stranger.slug;
		workspaceId = stranger.workspaceId;

		expect((await rest("GET", `/api/sprints/${id}`, undefined, stranger.token)).status).toBe(404);
		const patch = await rest("PATCH", `/api/sprints/${id}`, { name: "x" }, stranger.token);
		expect(patch.status).toBe(404);
		expect((await mcp("get_sprint", { id }, stranger.token)).error?.code).toBe("not_found");
	});
});

describe("permissions", () => {
	it("only an admin or owner defines a sprint field", async () => {
		const member = await memberToken("member", projectId);
		const input = { key: "team", label: "T", type: "text", appliesTo: "sprint" };
		expect((await rest("POST", "/api/custom-fields", input, member)).status).toBe(403);
		expect((await mcp("create_custom_field_def", input, member)).error?.code).toBe("forbidden");
		const admin = await memberToken("admin");
		expect((await rest("POST", "/api/custom-fields", input, admin)).status).toBe(201);
	});

	it("setting a value needs project write access", async () => {
		await defineField("team");
		const id = await createSprint();
		const patch = { customFields: { team: "x" } };

		const viewer = await memberToken("viewer", projectId);
		expect((await rest("PATCH", `/api/sprints/${id}`, patch, viewer)).status).toBe(403);
		expect((await mcp("update_sprint", { id, ...patch }, viewer)).error?.code).toBe("forbidden");
		const create = { projectId, name: "S", ...patch };
		expect((await rest("POST", "/api/sprints", create, viewer)).status).toBe(403);

		const outsider = await memberToken("member");
		expect((await rest("PATCH", `/api/sprints/${id}`, patch, outsider)).status).toBe(404);
		expect(await storedValues(id)).toBe(0);

		const member = await memberToken("member", projectId);
		expect((await rest("PATCH", `/api/sprints/${id}`, patch, member)).status).toBe(200);
	});
});

describe("definitions", () => {
	const list = async (appliesTo?: string): Promise<Def[]> =>
		(await rest("GET", `/api/custom-fields${appliesTo ? `?appliesTo=${appliesTo}` : ""}`)).body;

	it("lists issue fields by default and sprint fields with their sprint count", async () => {
		await seedCustomFieldDef(workspaceId, { key: "existing" });
		await defineField("team");
		await defineField("unused");
		await createSprint({ team: "a" });
		await createSprint({ team: "b" });

		const issueDefs = await list();
		expect(issueDefs.map((d) => d.key)).toEqual(["existing"]);
		expect(issueDefs[0]).not.toHaveProperty("sprintCount");
		const sprintDefs = await list("sprint");
		expect(Object.fromEntries(sprintDefs.map((d) => [d.key, d.sprintCount]))).toEqual({
			team: 2,
			unused: 0,
		});
		const viaMcp = await mcp("list_custom_field_defs", { appliesTo: "sprint" });
		expect(viaMcp.data).toHaveLength(2);
		expect((await mcp("list_custom_field_defs", {})).data).toHaveLength(1);
	});

	it("a sprint select field always has an option", async () => {
		for (const options of [undefined, []]) {
			const res = await rest("POST", "/api/custom-fields", {
				key: "team",
				label: "T",
				type: "select",
				appliesTo: "sprint",
				options,
			});
			expect(res.status).toBe(400);
		}
		const id = await defineField("team", { type: "select", options: ["a"] });
		for (const options of [null, []]) {
			expect((await rest("PATCH", `/api/custom-fields/${id}`, { options })).status).toBe(400);
		}
		// Issue fields keep their old rule.
		const issueField = await defineField("kind", { type: "select", appliesTo: "issue" });
		const cleared = await rest("PATCH", `/api/custom-fields/${issueField}`, { options: [] });
		expect(cleared.status).toBe(200);
	});

	it("can't change what a field applies to", async () => {
		const id = await defineField("team");
		await rest("PATCH", `/api/custom-fields/${id}`, { label: "New", appliesTo: "issue" });
		expect((await list("sprint")).map((d) => d.id)).toEqual([id]);
		expect(await list()).toEqual([]);
	});

	it("renaming a sprint option moves the definition and its values", async () => {
		const id = await defineField("team", { type: "select", options: ["web", "ops"] });
		const web = await createSprint({ team: "web" });
		const ops = await createSprint({ team: "ops" });

		const res = await rest("PATCH", `/api/custom-fields/${id}`, {
			renameOption: { from: "web", to: "frontend" },
			label: "Squad",
		});
		expect(res.status, JSON.stringify(res.body)).toBe(200);
		const [def] = await list("sprint");
		expect(def.options).toEqual(["frontend", "ops"]);
		expect((await getSprint(web)).customFields[0]).toMatchObject({
			label: "Squad",
			value: "frontend",
		});
		expect(await values(ops)).toEqual({ team: "ops" });

		await mcp("update_custom_field_def", { id, renameOption: { from: "ops", to: "infra" } });
		expect(await values(ops)).toEqual({ team: "infra" });

		for (const bad of [
			{ renameOption: { from: "gone", to: "x" } },
			{ renameOption: { from: "infra", to: "frontend" } },
			{ renameOption: { from: "infra", to: "x" }, options: ["x"] },
		]) {
			expect((await rest("PATCH", `/api/custom-fields/${id}`, bad)).status).toBe(400);
		}
		expect((await list("sprint"))[0].options).toEqual(["frontend", "infra"]);
	});

	it("renaming an issue option moves its values", async () => {
		const id = await defineField("kind", { type: "select", options: ["a"], appliesTo: "issue" });
		const issue = await seedIssue(workspaceId, projectId, userId);
		await seedCustomFieldValue(issue.id, id, "a");

		const res = await rest("PATCH", `/api/custom-fields/${id}`, {
			renameOption: { from: "a", to: "b" },
		});
		expect(res.status).toBe(200);
		const got = await rest("GET", `/api/issues/${issue.id}`);
		expect(got.body.customFields[0].value).toBe("b");
	});

	it("refuses to remove an option a sprint uses, changing nothing", async () => {
		const id = await defineField("team", { type: "select", options: ["web", "ops", "idle"] });
		await createSprint({ team: "web" });

		const res = await rest("PATCH", `/api/custom-fields/${id}`, {
			options: ["ops"],
			label: "New",
		});
		expect(res.status).toBe(409);
		expect(res.body.error).toContain("'web'");
		const viaMcp = await mcp("update_custom_field_def", { id, options: ["ops"] });
		expect(viaMcp.error?.code).toBe("conflict");
		const [def] = await list("sprint");
		expect(def).toMatchObject({ label: "team", options: ["web", "ops", "idle"] });

		const ok = await rest("PATCH", `/api/custom-fields/${id}`, { options: ["web", "new"] });
		expect(ok.status).toBe(200);
		expect((await list("sprint"))[0].options).toEqual(["web", "new"]);
	});
});

describe("deletes leave no values behind", () => {
	it("a sprint field: values go with it and are counted", async () => {
		const field = await defineField("team");
		const second = await defineField("other");
		const a = await createSprint({ team: "x", other: "y" });
		await createSprint({ team: "x" });

		const res = await rest("DELETE", `/api/custom-fields/${field}`);
		expect(res.body).toEqual({ ok: true, removedValues: 2 });
		expect(await values(a)).toEqual({ other: "y" });
		expect((await mcp("delete_custom_field_def", { id: second })).data.removedValues).toBe(1);
		expect(
			await count(
				"SELECT COUNT(*) AS n FROM sprint_field_values WHERE field_id IN (?, ?)",
				field,
				second
			)
		).toBe(0);
	});

	it("an issue field in use is still refused", async () => {
		const id = await defineField("kind", { appliesTo: "issue" });
		const issue = await seedIssue(workspaceId, projectId, userId);
		await seedCustomFieldValue(issue.id, id, "a");
		expect((await rest("DELETE", `/api/custom-fields/${id}`)).status).toBe(409);
	});

	it("a sprint", async () => {
		await defineField("team");
		const gone = await createSprint({ team: "x" });
		const kept = await createSprint({ team: "x" });
		expect((await rest("DELETE", `/api/sprints/${gone}`)).status).toBe(200);
		expect(await storedValues(gone)).toBe(0);
		expect(await storedValues(kept)).toBe(1);
	});

	it("a project", async () => {
		await defineField("shared");
		await defineField("own", { projectId });
		const id = await createSprint({ shared: "x", own: "y" });
		expect((await rest("DELETE", `/api/projects/${projectId}`)).status).toBe(200);
		expect(await storedValues(id)).toBe(0);
	});

	it("a workspace", async () => {
		const field = await defineField("team");
		// A workspace can only be deleted once its projects are gone, so plant a leftover value.
		await env.DB.prepare(
			"INSERT INTO sprint_field_values (sprint_id, field_id, value) VALUES (?, ?, 'x')"
		)
			.bind(await createSprint(), field)
			.run();
		await env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(projectId).run();

		const res = await rest("DELETE", `/api/workspaces/${slug}`);
		expect(res.status, JSON.stringify(res.body)).toBe(200);
		expect(
			await count("SELECT COUNT(*) AS n FROM sprint_field_values WHERE field_id = ?", field)
		).toBe(0);
	});
});

describe("existing issue fields ignore sprint fields", () => {
	it("in writes, the filter and reads", async () => {
		const sprintField = await defineField("story_points", { type: "select", options: ["big"] });
		const issue = await seedIssue(workspaceId, projectId, userId);

		const write = await rest("PATCH", `/api/issues/${issue.id}`, {
			customFields: { story_points: "big" },
		});
		expect(write.status).toBe(400);
		expect((await rest("GET", "/api/issues?cfKey=story_points&cfValue=big")).status).toBe(400);

		// An issue field made after the sprint field of the same key is the one issues use.
		await defineField("story_points", { type: "number", appliesTo: "issue" });
		const ok = await rest("PATCH", `/api/issues/${issue.id}`, {
			customFields: { story_points: "5" },
		});
		expect(ok.status).toBe(200);

		// Even a stray row against a sprint field stays out of issue reads.
		await seedCustomFieldValue(issue.id, sprintField, "99");
		const got = await rest("GET", `/api/issues/${issue.id}`);
		expect(got.body.customFields.map((f: Field) => f.value)).toEqual(["5"]);
	});

	it("in sorting by story points", async () => {
		const sprintField = await defineField("story_points", { type: "number" });
		const heavy = await seedIssue(workspaceId, projectId, userId);
		const light = await seedIssue(workspaceId, projectId, userId);
		await seedCustomFieldValue(light.id, sprintField, "100");

		const { data } = await mcp("get_prioritized_issues", { projectId, includeNotReady: true });
		const scores = (data.issues as Array<{ score: number }>).map((i) => i.score);
		expect(scores).toHaveLength(2);
		expect(scores[0]).toBe(scores[1]);
		expect(heavy.id).not.toBe(light.id);
	});

	it("still seeds story_points when a sprint field has that key", async () => {
		const { seedDefaultCustomFields } = await import("../services/custom-fields");
		await defineField("story_points");
		await seedDefaultCustomFields(env.DB, workspaceId);
		expect(
			await count(
				"SELECT COUNT(*) AS n FROM custom_field_definitions WHERE workspace_id = ? AND applies_to = 'issue'",
				workspaceId
			)
		).toBe(1);
	});

	it("filters issues by a key two projects both define (PROJ-1046)", async () => {
		const other = await seedProject(workspaceId, "TWO");
		const a = await defineField("estimate", { projectId, appliesTo: "issue" });
		const b = await defineField("estimate", { projectId: other.id, appliesTo: "issue" });
		const issueA = await seedIssue(workspaceId, projectId, userId);
		const issueB = await seedIssue(workspaceId, other.id, userId);
		await seedCustomFieldValue(issueA.id, a, "3");
		await seedCustomFieldValue(issueB.id, b, "3");

		const ids = async (query: string) =>
			(await rest("GET", `/api/issues?cfKey=estimate&cfValue=3${query}`)).body.items
				.map((i: { id: string }) => i.id)
				.sort();
		expect(await ids(`&projectId=${projectId}`)).toEqual([issueA.id]);
		expect(await ids(`&projectId=${other.id}`)).toEqual([issueB.id]);
		expect(await ids("")).toEqual([issueA.id, issueB.id].sort());
	});
});
