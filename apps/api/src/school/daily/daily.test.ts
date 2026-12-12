import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
	authHeaders,
	seedGroupGrant,
	seedIssue,
	seedMember,
	seedProject,
	seedToken,
	seedUser,
	seedWorkspace,
} from "../../test/helpers";
import { jstDate, jstStartUnix } from "./calendar";

// Made-up people only: the fork is a public repository.
type View = {
	date: string;
	previousDate: string | null;
	sprint: { name: string; day: number | null; total: number | null } | null;
	members: { userId: string; name: string; callNames: string[]; avatar: string | null }[];
	entries: Record<string, { yesterday: string; today: string; blockers: string; rev: number }>;
	previous: Record<string, { today: string }>;
	notes: Record<string, { body: string; rev: number }>;
	tasks: Record<string, { ref: string; title: string }[]>;
	trace: Record<string, { ref: string; change: string }[]>;
	canWrite: boolean;
};

const URL_BASE = "http://localhost/api/school/daily";

describe("school daily API", () => {
	let slug: string;
	let wsId: string;
	let owner: { id: string; token: string };
	let member: { id: string; token: string };
	let viewer: { id: string; token: string };
	let projectId: string;

	async function person(role: string) {
		const u = await seedUser(`${role}-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(wsId, u.id, role);
		return { id: u.id, token: await seedToken(wsId, u.id) };
	}
	const call = (token: string, path: string, init: RequestInit = {}) =>
		SELF.fetch(`${URL_BASE}${path}`, {
			...init,
			headers: { ...authHeaders(token, slug), ...(init.headers ?? {}) },
		});

	beforeEach(async () => {
		({ id: wsId, slug } = await seedWorkspace());
		owner = await person("owner");
		member = await person("member");
		viewer = await person("viewer");
		projectId = (await seedProject(wsId, "SCH")).id;
		await seedGroupGrant(wsId, member.id, projectId, "member");
		await seedGroupGrant(wsId, viewer.id, projectId, "viewer");
	});

	it("needs a login", async () => {
		const res = await SELF.fetch(URL_BASE, { headers: { "X-Workspace-Slug": slug } });
		expect(res.status).toBe(401);
	});

	it("lists the configured members in order with their call names", async () => {
		for (const [i, p, names] of [
			[1, member, ["テスト花子", "はなこ"]],
			[0, owner, ["テスト太郎"]],
		] as const) {
			const res = await call(owner.token, `/members/${p.id}`, {
				method: "PUT",
				body: JSON.stringify({ position: i, callNames: names, discordId: "123456789012345678" }),
			});
			expect(res.status).toBe(200);
		}
		const view = (await (await call(member.token, "?date=2026-12-10")).json()) as View;
		expect(view.members.map((m) => m.name)).toEqual(["テスト太郎", "テスト花子"]);
		expect(view.members[1].callNames).toEqual(["テスト花子", "はなこ"]);
		expect(view.canWrite).toBe(true);
	});

	it("takes members without an account by GitHub login, next to account members", async () => {
		const login = "gh:test-sora";
		for (const [id, body] of [
			[login, { position: 0, callNames: ["テストそら"] }],
			[member.id, { position: 1, callNames: ["テスト花子"] }],
		] as const) {
			const res = await call(owner.token, `/members/${encodeURIComponent(id)}`, {
				method: "PUT",
				body: JSON.stringify(body),
			});
			expect(res.status).toBe(200);
		}
		expect(
			(await call(owner.token, "/members/gh:-bad", { method: "PUT", body: "{}" })).status
		).toBe(404);
		// In production the colon can arrive still encoded; it is the same member.
		expect(
			(
				await call(owner.token, "/members/gh%253Atest-sora", {
					method: "PUT",
					body: JSON.stringify({
						callNames: ["テストそら", "そら", "ソラ", "そらちゃん", "空", "sora", "SORA", "そーら"],
					}),
				})
			).status
		).toBe(200);
		expect(
			(
				await call(owner.token, `/members/${login}`, {
					method: "PUT",
					body: JSON.stringify({ callNames: ["1", "2", "3", "4", "5", "6", "7", "8", "9"] }),
				})
			).status
		).toBe(400);
		const view = (await (await call(member.token, "?date=2026-12-10")).json()) as View;
		expect(view.members.map((m) => [m.userId, m.name])).toEqual([
			[login, "テストそら"],
			[member.id, "テスト花子"],
		]);
		const put = await call(member.token, `/entries/2026-12-10/${encodeURIComponent(login)}`, {
			method: "PUT",
			body: JSON.stringify({ rev: 0, fields: { today: "画面のテスト" } }),
		});
		expect(put.status).toBe(200);
	});

	it("only lets an admin set up members, the calendar and avatars", async () => {
		expect(
			(await call(member.token, `/members/${member.id}`, { method: "PUT", body: "{}" })).status
		).toBe(403);
		expect(
			(await call(member.token, "/days", { method: "PUT", body: JSON.stringify({ days: [] }) }))
				.status
		).toBe(403);
	});

	it("saves an entry with optimistic revisions and refuses viewers", async () => {
		const put = (token: string, rev: number, today: string) =>
			call(token, `/entries/2026-12-10/${member.id}`, {
				method: "PUT",
				body: JSON.stringify({ rev, fields: { today, yesterday: "  ログイン画面の下書き \r\n" } }),
			});
		const first = await put(member.token, 0, "API をつなぐ");
		expect(first.status).toBe(200);
		expect(((await first.json()) as { rev: number }).rev).toBe(1);
		expect((await put(member.token, 0, "二重")).status).toBe(409);
		expect((await put(member.token, 1, "API をつなぐ・テスト")).status).toBe(200);
		expect((await put(viewer.token, 2, "見るだけ")).status).toBe(403);

		const view = (await (await call(viewer.token, "?date=2026-12-10")).json()) as View;
		expect(view.entries[member.id]).toMatchObject({
			today: "API をつなぐ・テスト",
			yesterday: "ログイン画面の下書き",
			rev: 2,
		});
		expect(view.canWrite).toBe(false);
	});

	it("rejects an entry for someone who is not in the daily", async () => {
		const other = await seedWorkspace();
		const stranger = await seedUser(`s-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(other.id, stranger.id, "member");
		const res = await call(member.token, `/entries/2026-12-10/${stranger.id}`, {
			method: "PUT",
			body: JSON.stringify({ rev: 0, fields: { today: "x" } }),
		});
		expect(res.status).toBe(400);
	});

	it("keeps entries per workspace", async () => {
		await call(member.token, `/entries/2026-12-10/${member.id}`, {
			method: "PUT",
			body: JSON.stringify({ rev: 0, fields: { today: "秘密ではない作り物" } }),
		});
		const other = await seedWorkspace();
		const outsider = await seedUser(`o-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(other.id, outsider.id, "owner");
		const token = await seedToken(other.id, outsider.id);
		const res = await SELF.fetch(`${URL_BASE}?date=2026-12-10`, {
			headers: authHeaders(token, other.slug),
		});
		const view = (await res.json()) as View;
		expect(Object.keys(view.entries)).toEqual([]);
	});

	it("shows the previous school day's plan, the sprint day, tasks and the work trace", async () => {
		// Thu 12/10 is a day off, so Fri 12/11 looks back to Wed 12/09.
		expect(
			(
				await call(owner.token, "/days", {
					method: "PUT",
					body: JSON.stringify({
						days: [{ date: "2026-12-10", school: false, event: "学校行事" }],
					}),
				})
			).status
		).toBe(200);
		await call(member.token, `/entries/2026-12-09/${member.id}`, {
			method: "PUT",
			body: JSON.stringify({ rev: 0, fields: { today: "一覧画面を作る" } }),
		});
		const now = Math.floor(Date.now() / 1000);
		await env.DB.prepare(
			"INSERT INTO sprints (id, workspace_id, project_id, name, status, start_date, end_date, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)"
		)
			.bind(
				crypto.randomUUID(),
				wsId,
				projectId,
				"Sprint 3",
				jstStartUnix("2026-12-07"),
				jstStartUnix("2026-12-18"),
				now,
				now
			)
			.run();
		const sprint = await env.DB.prepare("SELECT id FROM sprints WHERE workspace_id = ?")
			.bind(wsId)
			.first<{ id: string }>();
		const task = await seedIssue(wsId, projectId, owner.id, {
			title: "一覧画面",
			status: "in_progress",
			assigneeId: member.id,
		});
		await env.DB.prepare("UPDATE issues SET sprint_id = ? WHERE id = ?")
			.bind(sprint?.id, task.id)
			.run();
		await env.DB.prepare(
			"INSERT INTO activity (id, workspace_id, entity_type, entity_id, actor_id, action, diff, created_at) VALUES (?, ?, 'issue', ?, ?, 'updated', ?, ?)"
		)
			.bind(
				crypto.randomUUID(),
				wsId,
				task.id,
				member.id,
				JSON.stringify({ status: "in_progress" }),
				jstStartUnix("2026-12-10") + 3600
			)
			.run();

		const view = (await (await call(member.token, "?date=2026-12-11")).json()) as View;
		expect(view.previousDate).toBe("2026-12-09");
		expect(view.previous[member.id]).toEqual({ today: "一覧画面を作る", blockers: "" });
		expect(view.sprint).toMatchObject({ name: "Sprint 3", day: 3, total: 8 });
		expect(view.tasks[member.id]).toEqual([
			expect.objectContaining({ ref: `SCH-${task.number}`, title: "一覧画面" }),
		]);
		expect(view.trace[member.id]).toEqual([
			expect.objectContaining({ change: "status:in_progress" }),
		]);
	});

	it("hides the sprint of a project the caller cannot see", async () => {
		const hidden = await seedProject(wsId, "HID");
		const now = Math.floor(Date.now() / 1000);
		await env.DB.prepare(
			"INSERT INTO sprints (id, workspace_id, project_id, name, status, created_at, updated_at) VALUES (?, ?, ?, 'Hidden', 'active', ?, ?)"
		)
			.bind(crypto.randomUUID(), wsId, hidden.id, now, now)
			.run();
		const view = (await (await call(member.token, "")).json()) as View;
		expect(view.sprint).toBeNull();
		expect(view.date).toBe(jstDate(Date.now()));
	});

	it("saves the general and teacher notes", async () => {
		const res = await call(member.token, "/notes/2026-12-10/teacher", {
			method: "PUT",
			body: JSON.stringify({ rev: 0, body: "見積もりを毎日見直す" }),
		});
		expect(res.status).toBe(200);
		expect(
			(await call(member.token, "/notes/2026-12-10/other", { method: "PUT", body: "{}" })).status
		).toBe(400);
		const view = (await (await call(member.token, "?date=2026-12-10")).json()) as View;
		expect(view.notes.teacher).toEqual({ body: "見積もりを毎日見直す", rev: 1 });
	});

	it("stores and serves a WebP avatar", async () => {
		await call(owner.token, `/members/${member.id}`, {
			method: "PUT",
			body: JSON.stringify({ callNames: ["テスト花子"] }),
		});
		const webp = new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80, 0, 0]);
		const bad = await call(owner.token, `/avatars/${member.id}`, {
			method: "PUT",
			body: new Uint8Array([1, 2, 3]),
		});
		expect(bad.status).toBe(400);
		const res = await call(owner.token, `/avatars/${member.id}`, { method: "PUT", body: webp });
		expect(res.status).toBe(200);
		const view = (await (await call(member.token, "?date=2026-12-10")).json()) as View;
		const url = view.members.find((m) => m.userId === member.id)?.avatar;
		expect(url).toMatch(/^\/api\/school\/daily\/avatars\//);
		const img = await SELF.fetch(`http://localhost${url}`, {
			headers: { Authorization: `Bearer ${member.token}` },
		});
		expect(img.status).toBe(200);
		expect(img.headers.get("Content-Type")).toBe("image/webp");
		expect(img.headers.get("Cache-Control")).toContain("immutable");
		expect(new Uint8Array(await img.arrayBuffer())).toEqual(webp);
	});
});
