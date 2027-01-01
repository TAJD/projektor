import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	hashToken,
	seedGroupGrant,
	seedIssue,
	seedMember,
	seedProject,
	seedProjectFixture,
	seedToken,
	seedUser,
	seedWorkspace,
} from "./helpers";
import { resetRateLimits, seedRateLimitCounter } from "./rate-limit-reset";

const EXECUTE = new Set(["run", "all", "first", "raw"]);

/** Waits on the database that follow one another; queries in flight together count once. */
function countD1Trips() {
	let trips = 0;
	let inFlight = 0;
	const track = async <T>(run: () => Promise<T>): Promise<T> => {
		if (inFlight++ === 0) trips++;
		try {
			return await run();
		} finally {
			inFlight--;
		}
	};
	const prepare = env.DB.prepare.bind(env.DB);
	const batch = env.DB.batch.bind(env.DB);
	// D1 rejects a proxied statement inside a batch, so keep the real one to hand over.
	const real = new WeakMap<object, D1PreparedStatement>();
	const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => {
		const proxy = new Proxy(stmt, {
			get(target, prop) {
				const value = Reflect.get(target, prop);
				if (typeof value !== "function") return value;
				return (...args: unknown[]) => {
					if (EXECUTE.has(String(prop))) return track(() => value.apply(target, args));
					const result = value.apply(target, args);
					return prop === "bind" ? wrap(result) : result;
				};
			},
		});
		real.set(proxy, stmt);
		return proxy;
	};
	vi.spyOn(env.DB, "prepare").mockImplementation((q: string) => wrap(prepare(q)));
	vi.spyOn(env.DB, "batch").mockImplementation((stmts: D1PreparedStatement[]) =>
		track(() => batch(stmts.map((s) => real.get(s) ?? s)))
	);
	return () => trips;
}

function get(path: string, token: string, slug: string) {
	return SELF.fetch(`http://localhost${path}`, {
		headers: { Authorization: `Bearer ${token}`, "X-Workspace-Slug": slug },
	});
}

async function memberFixture() {
	const f = await seedProjectFixture({ role: "member" });
	const workspace = await env.DB.prepare("SELECT slug FROM workspaces WHERE id = ?")
		.bind(f.workspaceId)
		.first<{ slug: string }>();
	const project = await env.DB.prepare("SELECT key FROM projects WHERE id = ?")
		.bind(f.projectId)
		.first<{ key: string }>();
	const issue = await seedIssue(f.workspaceId, f.projectId, f.userId, { title: "Trips" });
	const row = await env.DB.prepare("SELECT number FROM issues WHERE id = ?")
		.bind(issue.id)
		.first<{ number: number }>();
	await env.DB.prepare(
		`INSERT INTO issue_comments (id, issue_id, author_id, body, created_at, updated_at)
		 VALUES (?, ?, ?, 'hello', 1, 1)`
	)
		.bind(crypto.randomUUID(), issue.id, f.userId)
		.run();
	return {
		...f,
		issueId: issue.id,
		slug: workspace?.slug as string,
		ref: `${project?.key}-${row?.number}`,
	};
}

beforeEach(resetRateLimits);
afterEach(() => vi.restoreAllMocks());

describe("PROJ-1359: database trips for a REST request with a token", () => {
	it("signs in with one trip and lists an issue's comments with another, by ref or id", async () => {
		const f = await memberFixture();
		// The first request also records the token's last use.
		expect((await get("/api/task-types", f.token, f.slug)).status).toBe(200);

		for (const id of [f.ref, f.issueId]) {
			const trips = countD1Trips();
			const res = await get(`/api/issues/${id}/comments`, f.token, f.slug);
			vi.restoreAllMocks();
			expect(await res.json()).toMatchObject([{ body: "hello" }]);
			expect(trips()).toBe(2);
		}
	});

	it("starts the token lookup without waiting for the rate limiter", async () => {
		const f = await memberFixture();
		const saved = env.RATE_LIMITER;
		let answer: (v: { count: number; slot: number }) => void = () => {};
		const verdict = new Promise<{ count: number; slot: number }>((resolve) => {
			answer = resolve;
		});
		env.RATE_LIMITER = {
			idFromName: (name: string) => name,
			get: () => ({ increment: () => verdict }),
		} as unknown as typeof env.RATE_LIMITER;
		try {
			const trips = countD1Trips();
			const pending = get("/api/task-types", f.token, f.slug);
			await vi.waitFor(() => expect(trips()).toBe(1));
			answer({ count: 1, slot: 0 });
			expect((await pending).status).toBe(200);
		} finally {
			env.RATE_LIMITER = saved;
		}
	});
});

describe("PROJ-1359: refusals are unchanged", () => {
	async function refusal(res: Response) {
		return { status: res.status, ...((await res.json()) as { error: string }) };
	}

	it("over the limit: 429 before any route runs, for a good token and a bad one", async () => {
		const f = await memberFixture();
		const bad = "pk_not-a-real-token";
		for (const token of [f.token, bad]) {
			await seedRateLimitCounter(`tok:${(await hashToken(token)).slice(0, 16)}`, 5);
			const res = await SELF.fetch(`http://localhost/api/issues/${f.issueId}/comments`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"X-Workspace-Slug": f.slug,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ body: "too many" }),
			});
			expect(res.status).toBe(429);
			expect(res.headers.get("Retry-After")).toBeTruthy();
		}
		const { n } = (await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM issue_comments WHERE issue_id = ?"
		)
			.bind(f.issueId)
			.first<{ n: number }>()) as { n: number };
		expect(n).toBe(1);
	});

	it("bad token, no workspace, unknown workspace, another workspace, non-member", async () => {
		const f = await memberFixture();
		const other = await seedWorkspace();
		const user = await seedUser(`u-${crypto.randomUUID().slice(0, 8)}@example.com`);
		const mine = await seedWorkspace();
		await seedMember(mine.id, user.id, "member");
		const roaming = await seedToken(mine.id, user.id);
		await env.DB.prepare("UPDATE api_tokens SET workspace_id = NULL WHERE user_id = ?")
			.bind(user.id)
			.run();

		const path = "/api/task-types";
		expect(await refusal(await get(path, "pk_nope", f.slug))).toEqual({
			status: 401,
			error: "Unauthorized",
		});
		expect(
			(
				await SELF.fetch(`http://localhost${path}`, {
					headers: { Authorization: `Bearer ${f.token}` },
				})
			).status
		).toBe(400);
		expect(await refusal(await get(path, f.token, "no-such-workspace"))).toEqual({
			status: 404,
			error: "Workspace not found",
		});
		expect(await refusal(await get(path, f.token, other.slug))).toEqual({
			status: 403,
			error: "Forbidden",
		});
		expect((await get(path, roaming, mine.slug)).status).toBe(200);
		expect(await refusal(await get(path, roaming, other.slug))).toEqual({
			status: 403,
			error: "Forbidden",
		});
	});

	it("expired token: 401; read-only token writing: 403", async () => {
		const f = await memberFixture();
		await env.DB.prepare("UPDATE api_tokens SET scopes = '[\"read\"]' WHERE token_hash = ?")
			.bind(await hashToken(f.token))
			.run();
		const write = await SELF.fetch(`http://localhost/api/issues/${f.issueId}/comments`, {
			method: "POST",
			headers: { Authorization: `Bearer ${f.token}`, "X-Workspace-Slug": f.slug },
			body: "{}",
		});
		expect(await refusal(write)).toEqual({ status: 403, error: "Token lacks 'write' scope" });

		await env.DB.prepare("UPDATE api_tokens SET expires_at = 1 WHERE token_hash = ?")
			.bind(await hashToken(f.token))
			.run();
		expect((await get("/api/task-types", f.token, f.slug)).status).toBe(401);
	});

	it("comments on an unknown issue, a hidden one and another workspace's are the same 404", async () => {
		const f = await memberFixture();
		const hidden = await seedProject(f.workspaceId, "HIDE");
		const hiddenIssue = await seedIssue(f.workspaceId, hidden.id, f.userId, { title: "Hidden" });
		const elsewhere = await memberFixture();
		for (const id of [
			"HIDE-1",
			hiddenIssue.id,
			"HIDE-999",
			elsewhere.issueId,
			crypto.randomUUID(),
		]) {
			const res = await get(`/api/issues/${id}/comments`, f.token, f.slug);
			expect(await refusal(res)).toEqual({ status: 404, error: "Issue not found" });
		}

		await seedGroupGrant(f.workspaceId, f.userId, hidden.id, "viewer");
		await resetRateLimits();
		expect((await get(`/api/issues/${hiddenIssue.id}/comments`, f.token, f.slug)).status).toBe(200);
	});
});
