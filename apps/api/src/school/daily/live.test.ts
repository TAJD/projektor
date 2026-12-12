import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { ServiceCtx } from "../../services/types";
import { authHeaders, seedFixture } from "../../test/helpers";
import { MIC_USER, micFromRequest, resetDeviceKeys } from "./device";
import { micVoiceToken, notifyLive, openLive, sameOrigin } from "./live";

const TEAM = "team.example.com";
const AUD = "aud-123";
const CLIENT = "mic-client.access";
const b64url = (b: ArrayBuffer | Uint8Array | string) =>
	btoa(
		typeof b === "string"
			? b
			: String.fromCharCode(...new Uint8Array(b instanceof Uint8Array ? b : new Uint8Array(b)))
	)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");

async function keyPair() {
	const pair = (await crypto.subtle.generateKey(
		{
			name: "RSASSA-PKCS1-v1_5",
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: "SHA-256",
		},
		true,
		["sign", "verify"]
	)) as CryptoKeyPair;
	const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
	return { pair, jwk: { ...jwk, kid: "k1" } };
}
async function sign(pair: CryptoKeyPair, payload: Record<string, unknown>) {
	const head = b64url(JSON.stringify({ alg: "RS256", kid: "k1" }));
	const body = b64url(JSON.stringify(payload));
	const sig = await crypto.subtle.sign(
		"RSASSA-PKCS1-v1_5",
		pair.privateKey,
		new TextEncoder().encode(`${head}.${body}`)
	);
	return `${head}.${body}.${b64url(sig)}`;
}

describe("classroom mic sign-in", () => {
	beforeEach(() => resetDeviceKeys());
	const devEnv = {
		CF_ACCESS_TEAM_DOMAIN: TEAM,
		CF_ACCESS_AUDIENCE: AUD,
		SCHOOL_MIC_CLIENT_ID: CLIENT,
	};
	const now = Date.parse("2026-12-14T00:00:00Z");
	const good = { aud: [AUD], iss: `https://${TEAM}`, exp: now / 1000 + 600, common_name: CLIENT };

	it("takes only the mic's own service token, signed by Access", async () => {
		const { pair, jwk } = await keyPair();
		const other = await keyPair();
		const fetcher = (async () => Response.json({ keys: [jwk] })) as unknown as typeof fetch;
		const req = async (payload: Record<string, unknown>, p = pair) =>
			new Request("https://x/api/daily/live", {
				headers: { "Cf-Access-Jwt-Assertion": await sign(p, payload) },
			});
		expect(await micFromRequest(await req(good), devEnv, { fetcher, now })).toBe(MIC_USER);
		expect(
			await micFromRequest(await req({ ...good, common_name: "bot" }), devEnv, { fetcher, now })
		).toBeNull();
		expect(
			await micFromRequest(await req({ ...good, aud: ["other"] }), devEnv, { fetcher, now })
		).toBeNull();
		expect(
			await micFromRequest(await req({ ...good, exp: now / 1000 - 1 }), devEnv, { fetcher, now })
		).toBeNull();
		expect(await micFromRequest(await req(good, other.pair), devEnv, { fetcher, now })).toBeNull();
		expect(await micFromRequest(new Request("https://x/"), devEnv, { fetcher, now })).toBeNull();
		expect(
			await micFromRequest(
				await req(good),
				{ ...devEnv, SCHOOL_MIC_CLIENT_ID: "" },
				{ fetcher, now }
			)
		).toBeNull();
	});
});

describe("live room door", () => {
	it("keeps the mic's addresses closed to everyone else", async () => {
		for (const [path, method] of [
			["/api/daily/live?date=2026-12-14", "GET"],
			["/api/daily/voice-token", "POST"],
		] as const) {
			const res = await SELF.fetch(`http://localhost${path}`, { method });
			expect(res.status).toBe(404);
		}
	});

	it("lets a member open the room from the same origin only", async () => {
		const { workspace, token } = await seedFixture();
		const url = `http://localhost/api/school/daily/live?date=2026-12-14&workspace=${workspace.slug}`;
		const cross = await SELF.fetch(url, {
			headers: { ...authHeaders(token, workspace.slug), Origin: "https://elsewhere.example" },
		});
		expect(cross.status).toBe(403);
		expect((await SELF.fetch(url)).status).toBe(401);
		expect(sameOrigin(new Request("https://a/x", { headers: { Origin: "https://a" } }))).toBe(true);
		expect(sameOrigin(new Request("https://a/x"))).toBe(true);
	});

	it("hands the room the checked user and sends notices", async () => {
		const seen: { url: string; user: string | null; body?: string }[] = [];
		const ns = {
			idFromName: (n: string) => n,
			get: () => ({
				fetch: async (r: Request) => {
					seen.push({
						url: r.url,
						user: r.headers.get("x-verified-user-id"),
						body: await r.text(),
					});
					return new Response(null, { status: 204 });
				},
			}),
		};
		await openLive(
			{ SCHOOL_DAILY_LIVE: ns },
			"ws1",
			"member:u1",
			new Request("https://x/live?date=2026-12-14", {
				headers: { "x-verified-user-id": "member:forged" },
			})
		);
		expect(seen[0].user).toBe("member:u1");
		await notifyLive({ SCHOOL_DAILY_LIVE: ns }, "ws1", "2026-12-14", { t: "saved" });
		expect(JSON.parse(seen[1].body ?? "")).toEqual({ date: "2026-12-14", payload: { t: "saved" } });
		expect((await openLive({}, "ws1", "member:u1", new Request("https://x/"))).status).toBe(404);
	});

	it("gives the mic a single-use voice token within the day's connections", async () => {
		const ctx = {
			kv: env.KV,
			workspaceId: crypto.randomUUID(),
			role: "member",
		} as unknown as ServiceCtx;
		const fetcher = (async () => Response.json({ token: "single-use" })) as unknown as typeof fetch;
		const key = { ELEVENLABS_API_KEY: "k".repeat(32) };
		const res = await micVoiceToken(ctx, key, fetcher);
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			ok: true,
			token: "single-use",
			params: { model_id: "scribe_v2_realtime" },
		});
		expect((await micVoiceToken(ctx, {}, fetcher)).status).toBe(404);
		const broken = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
		expect((await micVoiceToken(ctx, key, broken)).status).toBe(502);
	});
});
