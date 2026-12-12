// GitHub login → Laminar user (person / unperson ops). Contracts kept: the email never comes
// back from any read or result; a login waits until a user with that email is in the
// workspace and is then joined; joining sets Laminar's assignees from github_assignees on
// issues that were already there (imported ones), not only on later writes.
import { env, SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedDefaultCustomFields } from "../../services/custom-fields";
import { seedDefaultTaskStatuses } from "../../services/task-statuses";
import { seedDefaultTaskTypes } from "../../services/task-types";
import { authHeaders, seedFixture, seedMember, seedUser } from "../../test/helpers";
import { seedSchoolDefaults } from "../seed";

let headers: Record<string, string>;
let workspaceId: string;
let n = 0;
const rid = () => `people-request-${Date.now()}-${++n}`;
const EMAIL = "fictional.person@example.com";

const prevApiMax = env.RATE_LIMIT_API_MAX;
beforeAll(() => {
	env.RATE_LIMIT_API_MAX = "1000";
});
afterAll(() => {
	env.RATE_LIMIT_API_MAX = prevApiMax;
});

beforeEach(async () => {
	const f = await seedFixture({ role: "admin" });
	await seedDefaultTaskTypes(env.DB, f.workspace.id);
	await seedDefaultTaskStatuses(env.DB, f.workspace.id);
	await seedDefaultCustomFields(env.DB, f.workspace.id);
	await seedSchoolDefaults(env.DB, f.workspace.id);
	headers = authHeaders(f.token, f.workspace.slug);
	workspaceId = f.workspace.id;
});

async function write(body: unknown) {
	const res = await SELF.fetch("http://localhost/bot/scrum", {
		method: "POST",
		headers,
		body: JSON.stringify(body),
	});
	return { status: res.status, text: await res.text() };
}
async function read() {
	const res = await SELF.fetch("http://localhost/bot/scrum", { headers });
	return { status: res.status, text: await res.text() };
}
const assigneesOf = async (ref: string) =>
	(
		await env.DB.prepare(
			`SELECT ia.user_id FROM issue_assignees ia JOIN custom_field_values v ON v.issue_id = ia.issue_id
			 JOIN custom_field_definitions d ON d.id = v.field_id AND d.key = 'ideaboost_ref' WHERE v.value = ?`
		)
			.bind(ref)
			.all<{ user_id: string }>()
	).results.map((r) => r.user_id);

describe("person op", () => {
	it("keeps an email until that person is in the workspace, then joins and assigns existing issues", async () => {
		// An issue that was there before anyone was joined (like the imported ones).
		await write({
			requestId: rid(),
			ops: [
				{ op: "pbi", ref: "p", title: "架空の PBI" },
				{ op: "task", ref: "t", pbi: "p", title: "架空の作業", assignees: ["fictional-person"] },
			],
		});
		const w = await write({
			requestId: rid(),
			ops: [{ op: "person", login: "fictional-person", email: EMAIL }],
		});
		expect(w.status).toBe(200);
		expect(w.text).not.toContain(EMAIL);
		let r = await read();
		expect(r.text).not.toContain(EMAIL);
		expect(JSON.parse(r.text).people).toEqual([{ login: "fictional-person", linked: false }]);
		expect(await assigneesOf("t")).toEqual([]);

		// The person signs in for the first time (a user with that email joins the workspace).
		const user = await seedUser(EMAIL.toUpperCase());
		await seedMember(workspaceId, user.id);
		r = await read();
		expect(JSON.parse(r.text).people).toEqual([{ login: "fictional-person", linked: true }]);
		expect(r.text).not.toContain(EMAIL);
		expect(await assigneesOf("t")).toEqual([user.id]);
		const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM school_people_emails").first<{
			n: number;
		}>();
		expect(left?.n).toBe(0);
	});

	it("joins by user id at once, replaces the same login, and unperson removes it", async () => {
		const a = await seedUser("fictional.a@example.com");
		const b = await seedUser("fictional.b@example.com");
		await seedMember(workspaceId, a.id);
		await seedMember(workspaceId, b.id);
		await write({
			requestId: rid(),
			ops: [
				{ op: "pbi", ref: "p2", title: "架空の PBI" },
				{ op: "task", ref: "t2", pbi: "p2", title: "架空の作業", assignees: ["Someone"] },
			],
		});
		await write({ requestId: rid(), ops: [{ op: "person", login: "someone", userId: a.id }] });
		expect(await assigneesOf("t2")).toEqual([a.id]);
		await write({ requestId: rid(), ops: [{ op: "person", login: "someone", userId: b.id }] });
		expect(await assigneesOf("t2")).toEqual([b.id]);
		await write({ requestId: rid(), ops: [{ op: "unperson", login: "someone" }] });
		expect(JSON.parse((await read()).text).people).toEqual([]);
	});

	it("refuses a user outside the workspace and needs exactly one of email and userId", async () => {
		const outsider = await seedUser("fictional.outsider@example.com");
		const w = await write({
			requestId: rid(),
			ops: [{ op: "person", login: "x", userId: outsider.id }],
		});
		expect(w.status).toBe(404);
		const both = await write({
			requestId: rid(),
			ops: [{ op: "person", login: "x", userId: outsider.id, email: EMAIL }],
		});
		expect(both.status).toBe(400);
		expect(both.text).not.toContain(EMAIL);
		expect((await write({ requestId: rid(), ops: [{ op: "person", login: "x" }] })).status).toBe(
			400
		);
	});
});
