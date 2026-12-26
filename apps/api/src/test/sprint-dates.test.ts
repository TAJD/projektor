import { env, SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { authHeaders, seedIssue, seedProjectFixture, toolError } from "./helpers";

const MESSAGE = "End date can't be before the start date";
const DAY = 86400;
const START = 1_800_000_000;

describe("Sprint date order and several active sprints", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let projectId: string;
	let userId: string;

	// The test config allows 5 requests per token; these flows send more, and none is about limits.
	const prevApiMax = env.RATE_LIMIT_API_MAX;
	beforeAll(() => {
		env.RATE_LIMIT_API_MAX = "1000";
	});
	afterAll(() => {
		env.RATE_LIMIT_API_MAX = prevApiMax;
	});

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture());
	});

	function rest(method: string, path: string, body?: unknown) {
		return SELF.fetch(`http://localhost/api${path}`, {
			method,
			headers: authHeaders(token, slug),
			...(body ? { body: JSON.stringify(body) } : {}),
		});
	}

	async function mcp(name: string, args: Record<string, unknown>) {
		const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name, arguments: args },
			}),
		});
		return res.json();
	}

	async function create(body: Record<string, unknown> = {}) {
		const res = await rest("POST", "/sprints", { projectId, name: "S", ...body });
		expect(res.status).toBe(201);
		return ((await res.json()) as { id: string }).id;
	}

	async function read(id: string) {
		return (await (await rest("GET", `/sprints/${id}`)).json()) as {
			name: string;
			goal: string | null;
			status: string;
			startDate: number | null;
			endDate: number | null;
		};
	}

	/** A pair stored before the rule existed, or written around it. */
	async function createBadPair() {
		const id = await create();
		await env.DB.prepare("UPDATE sprints SET start_date = ?, end_date = ? WHERE id = ?")
			.bind(START, START - DAY, id)
			.run();
		return id;
	}

	async function expectRefused(res: Response) {
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			error: { formErrors: [MESSAGE], fieldErrors: { endDate: [MESSAGE] } },
		});
	}

	it("refuses an end before the start on create, and creates nothing", async () => {
		await expectRefused(
			await rest("POST", "/sprints", {
				projectId,
				name: "S",
				startDate: START,
				endDate: START - 1,
			})
		);
		const list = (await (await rest("GET", `/sprints?projectId=${projectId}`)).json()) as {
			items: unknown[];
		};
		expect(list.items).toEqual([]);
	});

	it("accepts equal start and end", async () => {
		await create({ startDate: START, endDate: START });
	});

	it.each([
		["both", { startDate: START + 2 * DAY, endDate: START + DAY }],
		["the start only", { startDate: START + 8 * DAY }],
		["the end only", { endDate: START - DAY }],
	])("refuses a bad update sending %s, leaving the dates alone", async (_, patch) => {
		const id = await create({ startDate: START, endDate: START + 7 * DAY });
		await expectRefused(await rest("PATCH", `/sprints/${id}`, patch));
		expect(await read(id)).toMatchObject({ startDate: START, endDate: START + 7 * DAY });
	});

	it("accepts one date when the other is cleared or missing", async () => {
		const id = await create({ startDate: START });
		expect((await rest("PATCH", `/sprints/${id}`, { startDate: null, endDate: 1 })).status).toBe(
			200
		);
		expect((await rest("PATCH", `/sprints/${id}`, { endDate: null })).status).toBe(200);
	});

	it("lets a bad stored pair change name, goal and status", async () => {
		const id = await createBadPair();
		const res = await rest("PATCH", `/sprints/${id}`, {
			name: "Renamed",
			goal: "G",
			status: "active",
		});
		expect(res.status).toBe(200);
		expect(await read(id)).toMatchObject({ name: "Renamed", goal: "G", status: "active" });
		await expectRefused(await rest("PATCH", `/sprints/${id}`, { endDate: START - 2 * DAY }));
		expect((await rest("PATCH", `/sprints/${id}`, { endDate: START })).status).toBe(200);
	});

	it("applies the same rule over MCP", async () => {
		const refused = { code: "validation", message: MESSAGE, fields: { endDate: [MESSAGE] } };
		const bad = { projectId, name: "S", startDate: START, endDate: START - DAY };
		expect(toolError(await mcp("create_sprint", bad))).toMatchObject(refused);

		const id = await create({ startDate: START, endDate: START + DAY });
		for (const patch of [{ startDate: START + 2 * DAY }, { endDate: START - DAY }]) {
			expect(toolError(await mcp("update_sprint", { id, ...patch }))).toMatchObject(refused);
		}

		const stored = await createBadPair();
		expect(toolError(await mcp("update_sprint", { id: stored, name: "Renamed" }))).toBeUndefined();
		expect((await read(stored)).name).toBe("Renamed");
	});

	it("keeps two sprints active, and completing one leaves the other", async () => {
		const first = await create();
		const second = await create();
		for (const id of [first, second]) {
			expect((await rest("PATCH", `/sprints/${id}`, { status: "active" })).status).toBe(200);
		}
		expect((await read(first)).status).toBe("active");
		expect((await read(second)).status).toBe("active");

		expect((await rest("POST", `/sprints/${first}/complete`)).status).toBe(200);
		expect((await read(first)).status).toBe("completed");
		expect((await read(second)).status).toBe("active");
	});

	// The delete confirmation takes its count from this list, then deletes.
	it("counts a sprint's issues and keeps them all on delete", async () => {
		const id = await create();
		const issues = [
			await seedIssue(workspaceId, projectId, userId, { title: "A" }),
			await seedIssue(workspaceId, projectId, userId, { title: "B", status: "done" }),
		];
		await rest("POST", `/sprints/${id}/move-issues`, { issueIds: issues.map((i) => i.id) });
		const counted = await rest("GET", `/issues?sprintId=${id}&limit=1`);
		expect(((await counted.json()) as { total: number }).total).toBe(2);

		expect((await rest("DELETE", `/sprints/${id}`)).status).toBe(200);
		for (const issue of issues) {
			const res = await rest("GET", `/issues/${issue.id}`);
			expect(res.status).toBe(200);
			expect(((await res.json()) as { sprint_id: string | null }).sprint_id).toBeNull();
		}
	});
});
