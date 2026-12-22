import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { beforeEach, describe, expect, it } from "vitest";
import { app } from "../index";
import {
	authHeaders,
	seedMember,
	seedToken,
	seedUser,
	seedUserToken,
	seedWorkspace,
} from "./helpers";

const SHELL = "<!doctype html><html><head><title>Wiki</title></head><body></body></html>";
const SECRET = "other workspace page body";

describe("PROJ-1230: wiki SSR honours a token's workspace confinement", () => {
	let otherSlug: string;
	let homeId: string;
	let otherId: string;
	let userId: string;

	beforeEach(async () => {
		const home = await seedWorkspace();
		const other = await seedWorkspace();
		const user = await seedUser(`ssr-${crypto.randomUUID()}@example.com`);
		homeId = home.id;
		otherId = other.id;
		otherSlug = other.slug;
		userId = user.id;
		await seedMember(homeId, userId, "owner");
		await seedMember(otherId, userId, "owner");
		const now = Math.floor(Date.now() / 1000);
		await env.DB.prepare(
			`INSERT INTO wiki_pages (id, workspace_id, slug, title, content, created_by_id, updated_by_id, created_at, updated_at)
			 VALUES (?, ?, 'secret-page', 'Secret', ?, ?, ?, ?, ?)`
		)
			.bind(crypto.randomUUID(), otherId, SECRET, userId, userId, now, now)
			.run();
	});

	async function get(path: string, token: string) {
		const ctx = createExecutionContext();
		const res = await app.fetch(
			new Request(`http://localhost${path}`, { headers: authHeaders(token, otherSlug) }),
			{
				...(env as unknown as Env),
				ASSETS: { fetch: async () => new Response(SHELL) } as unknown as Fetcher,
			},
			ctx
		);
		const body = await res.text();
		await waitOnExecutionContext(ctx);
		return { res, body };
	}

	it("injects nothing and redirects nowhere for a token confined to another workspace", async () => {
		const token = await seedToken(homeId, userId);

		const page = await get("/wiki/secret-page", token);
		expect(page.body).toBe(SHELL);

		const legacy = await get("/wiki?slug=secret-page", token);
		expect(legacy.res.status).toBe(200);
		expect(legacy.res.headers.get("location")).toBeNull();
		expect(legacy.body).toBe(SHELL);
	});

	it("still renders for a token confined to that workspace and for a user-scoped token", async () => {
		for (const token of [await seedToken(otherId, userId), await seedUserToken(userId)]) {
			expect((await get("/wiki/secret-page", token)).body).toContain(SECRET);
			expect((await get("/wiki?slug=secret-page", token)).res.status).toBe(301);
		}
	});
});
