import { env, SELF } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetAuthCachesForTests } from "../middleware/auth";
import { authHeaders, seedFixture, seedProject, seedToken } from "./helpers";

const CF_DOMAIN = "display-name-test.example.com";
const CF_AUDIENCE = "display-name-test-aud";

function b64url(bytes: Uint8Array): string {
	let bin = "";
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}

function encodePart(obj: unknown): string {
	return b64url(new TextEncoder().encode(JSON.stringify(obj)));
}

let privateKey: CryptoKey;
let publicJwk: JsonWebKey;

async function signAccessJwt(claims: Record<string, unknown>): Promise<string> {
	const header = encodePart({ alg: "RS256", typ: "JWT" });
	const body = encodePart({
		exp: Math.floor(Date.now() / 1000) + 3600,
		aud: CF_AUDIENCE,
		iss: `https://${CF_DOMAIN}`,
		...claims,
	});
	const sig = await crypto.subtle.sign(
		"RSASSA-PKCS1-v1_5",
		privateKey,
		new TextEncoder().encode(`${header}.${body}`)
	);
	return `${header}.${body}.${b64url(new Uint8Array(sig))}`;
}

async function fetchMeWithJwt(jwt: string) {
	const res = await SELF.fetch("http://localhost/auth/me", {
		headers: { "Cf-Access-Jwt-Assertion": jwt },
	});
	expect(res.status).toBe(200);
	return (await res.json()) as {
		user: { id: string; email: string; name: string };
		needsDisplayName?: boolean;
		workspaces: Array<{ id: string; role: string }>;
	};
}

describe("Provider-agnostic profile display name", () => {
	beforeAll(async () => {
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
		privateKey = pair.privateKey;
		publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
	});

	beforeEach(async () => {
		resetAuthCachesForTests();
		env.CF_ACCESS_TEAM_DOMAIN = CF_DOMAIN;
		env.CF_ACCESS_AUDIENCE = CF_AUDIENCE;
		await env.KV.put("cf-access-certs", JSON.stringify([publicJwk]));
	});

	it("uses verified OIDC name, given_name/family_name, single names, and non-Latin scripts on first sign-in", async () => {
		const cases = [
			{
				email: `oidc-full-${crypto.randomUUID().slice(0, 6)}@example.com`,
				claims: { name: "Ayşe Yılmaz" },
				expected: "Ayşe Yılmaz",
			},
			{
				email: `oidc-parts-${crypto.randomUUID().slice(0, 6)}@example.com`,
				claims: { given_name: "Kenji", family_name: "Sato" },
				expected: "Kenji Sato",
			},
			{
				email: `oidc-single-${crypto.randomUUID().slice(0, 6)}@example.com`,
				claims: { given_name: "さくら" },
				expected: "さくら",
			},
			{
				email: `oidc-custom-${crypto.randomUUID().slice(0, 6)}@example.com`,
				claims: { custom: { given_name: "Sam", family_name: "" } },
				expected: "Sam",
			},
		];

		for (const c of cases) {
			const jwt = await signAccessJwt({ email: c.email, ...c.claims });
			const me = await fetchMeWithJwt(jwt);
			expect(me.user.name).toBe(c.expected);
			expect(me.needsDisplayName).toBe(false);
		}
	});

	it("prompts once when an identity provider supplies only email or blank claims, and respects skip", async () => {
		const email = `opaque-${crypto.randomUUID().slice(0, 6)}@example.com`;
		const jwt = await signAccessJwt({ email, name: "   ", given_name: "" });

		const first = await fetchMeWithJwt(jwt);
		expect(first.user.name).toBe(email.split("@")[0]);
		expect(first.needsDisplayName).toBe(true);

		// Skip for now: retains fallback and stops prompting across future logins/cache resets
		const skipRes = await SELF.fetch("http://localhost/auth/me", {
			method: "PATCH",
			headers: { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" },
			body: JSON.stringify({ skip: true }),
		});
		expect(skipRes.status).toBe(200);
		const skipped = (await skipRes.json()) as {
			user: { name: string };
			needsDisplayName: boolean;
		};
		expect(skipped.user.name).toBe(email.split("@")[0]);
		expect(skipped.needsDisplayName).toBe(false);

		resetAuthCachesForTests();
		await env.KV.put("cf-access-certs", JSON.stringify([publicJwk]));
		const nextLogin = await fetchMeWithJwt(jwt);
		expect(nextLogin.user.name).toBe(email.split("@")[0]);
		expect(nextLogin.needsDisplayName).toBe(false);
	});

	it("preserves a user-chosen display name on later sign-ins even when a provider supplies a different name", async () => {
		const email = `alias-${crypto.randomUUID().slice(0, 6)}@example.com`;
		const emailOnlyJwt = await signAccessJwt({ email });

		const initial = await fetchMeWithJwt(emailOnlyJwt);
		expect(initial.needsDisplayName).toBe(true);

		const saveRes = await SELF.fetch("http://localhost/auth/me", {
			method: "PATCH",
			headers: { "Cf-Access-Jwt-Assertion": emailOnlyJwt, "Content-Type": "application/json" },
			body: JSON.stringify({ name: "Sam" }),
		});
		expect(saveRes.status).toBe(200);
		const saved = (await saveRes.json()) as {
			user: { id: string; email: string; name: string };
			needsDisplayName: boolean;
		};
		expect(saved.user.name).toBe("Sam");
		expect(saved.needsDisplayName).toBe(false);

		// Later sign-in with a directory name must NOT overwrite "Sam"
		resetAuthCachesForTests();
		await env.KV.put("cf-access-certs", JSON.stringify([publicJwk]));
		const dirJwt = await signAccessJwt({ email, name: "Directory Legal Name" });
		const later = await fetchMeWithJwt(dirJwt);
		expect(later.user.id).toBe(initial.user.id);
		expect(later.user.name).toBe("Sam");
		expect(later.needsDisplayName).toBe(false);
	});

	it("does not treat an invited placeholder as a user choice", async () => {
		const owner = await seedFixture({ role: "owner" });

		// 1. Invited user whose first sign-in supplies a provider name -> upgraded automatically
		const invitedNamed = `inv-named-${crypto.randomUUID().slice(0, 6)}@example.com`;
		const invite1 = await SELF.fetch(
			`http://localhost/api/workspaces/${owner.workspace.slug}/members`,
			{
				method: "POST",
				headers: authHeaders(owner.token, owner.workspace.slug),
				body: JSON.stringify({ email: invitedNamed, role: "member" }),
			}
		);
		expect(invite1.status).toBe(201);

		const namedJwt = await signAccessJwt({ email: invitedNamed, name: "김민수" });
		const me1 = await fetchMeWithJwt(namedJwt);
		expect(me1.user.name).toBe("김민수");
		expect(me1.needsDisplayName).toBe(false);
		expect(me1.workspaces.some((w) => w.id === owner.workspace.id && w.role === "member")).toBe(
			true
		);

		// 2. Invited user whose first sign-in supplies only email -> offered the optional prompt
		const invitedOpaque = `inv-opaque-${crypto.randomUUID().slice(0, 6)}@example.com`;
		const invite2 = await SELF.fetch(
			`http://localhost/api/workspaces/${owner.workspace.slug}/members`,
			{
				method: "POST",
				headers: authHeaders(owner.token, owner.workspace.slug),
				body: JSON.stringify({ email: invitedOpaque, role: "viewer" }),
			}
		);
		expect(invite2.status).toBe(201);

		const opaqueJwt = await signAccessJwt({ email: invitedOpaque });
		const me2 = await fetchMeWithJwt(opaqueJwt);
		expect(me2.user.name).toBe(invitedOpaque.split("@")[0]);
		expect(me2.needsDisplayName).toBe(true);
		expect(me2.workspaces.some((w) => w.id === owner.workspace.id && w.role === "viewer")).toBe(
			true
		);

		// Changing display name does not change identity or permissions
		const renameRes = await SELF.fetch("http://localhost/auth/me", {
			method: "PATCH",
			headers: { "Cf-Access-Jwt-Assertion": opaqueJwt, "Content-Type": "application/json" },
			body: JSON.stringify({ name: "Owner" }),
		});
		expect(renameRes.status).toBe(200);
		const afterRename = await fetchMeWithJwt(opaqueJwt);
		expect(afterRename.user.name).toBe("Owner");
		expect(afterRename.user.id).toBe(me2.user.id);
		expect(
			afterRename.workspaces.some((w) => w.id === owner.workspace.id && w.role === "viewer")
		).toBe(true);
	});

	it("never blocks headless API clients, rejects blank names, and preserves legacy rows", async () => {
		const f = await seedFixture({ role: "owner" });
		await seedProject(f.workspace.id, "DN");

		// Mark user as fallback to prove headless bearer clients are never blocked
		await env.DB.prepare("UPDATE users SET name_source = 'fallback' WHERE id = ?")
			.bind(f.user.id)
			.run();
		const tok = await seedToken(f.workspace.id, f.user.id);

		const apiRes = await SELF.fetch("http://localhost/api/projects", {
			headers: authHeaders(tok, f.workspace.slug),
		});
		expect(apiRes.status).toBe(200);

		const meRes = await SELF.fetch("http://localhost/auth/me", {
			headers: { Authorization: `Bearer ${tok}` },
		});
		expect(meRes.status).toBe(200);
		expect(((await meRes.json()) as { needsDisplayName: boolean }).needsDisplayName).toBe(false);

		// API token cannot mutate profile display name (interactive human only)
		const deniedPatch = await SELF.fetch("http://localhost/auth/me", {
			method: "PATCH",
			headers: authHeaders(tok, f.workspace.slug),
			body: JSON.stringify({ name: "Bot" }),
		});
		expect(deniedPatch.status).toBe(403);

		// Blank name rejected with 400
		const jwt = await signAccessJwt({ email: f.user.email });
		const blankPatch = await SELF.fetch("http://localhost/auth/me", {
			method: "PATCH",
			headers: { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" },
			body: JSON.stringify({ name: "   " }),
		});
		expect(blankPatch.status).toBe(400);

		// Legacy row (name_source IS NULL) is neither overwritten nor prompted
		const legacyEmail = `legacy-${crypto.randomUUID().slice(0, 6)}@example.com`;
		await env.DB.prepare(
			"INSERT INTO users (id, email, name, name_source, created_at) VALUES (?, ?, ?, NULL, ?)"
		)
			.bind(crypto.randomUUID(), legacyEmail, "Kiwi", Math.floor(Date.now() / 1000))
			.run();
		const legacyJwt = await signAccessJwt({ email: legacyEmail, name: "Directory Name" });
		const legacyMe = await fetchMeWithJwt(legacyJwt);
		expect(legacyMe.user.name).toBe("Kiwi");
		expect(legacyMe.needsDisplayName).toBe(false);
	});

	it("rejects names with no visible characters and strips direction overrides while keeping joiners", async () => {
		const f = await seedFixture({ role: "owner" });
		const jwt = await signAccessJwt({ email: f.user.email });
		const patch = (name: string) =>
			SELF.fetch("http://localhost/auth/me", {
				method: "PATCH",
				headers: { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" },
				body: JSON.stringify({ name }),
			});

		// Zero-width characters, joiners alone, and direction overrides alone all display nothing.
		for (const invisible of ["\u200B\u200C\u200D\uFEFF", "\u2060\u180E", "\u202E\u2066 "]) {
			const res = await patch(invisible);
			expect(res.status).toBe(400);
			const body = (await res.json()) as { error: { formErrors: string[] } };
			expect(body.error.formErrors[0]).toMatch(/visible character|empty/);
		}

		// Direction overrides are removed from an otherwise real name.
		const stripped = await patch("Ay\u202Eşe\u2066\u200F");
		expect(stripped.status).toBe(200);
		expect(((await stripped.json()) as { user: { name: string } }).user.name).toBe("Ayşe");

		// Joiners needed by real scripts and emoji ZWJ sequences survive.
		for (const kept of ["علی\u200Cرضا", "👨\u200D👩\u200D👧"]) {
			const res = await patch(kept);
			expect(res.status).toBe(200);
			expect(((await res.json()) as { user: { name: string } }).user.name).toBe(kept);
		}
	});

	it("returns the name and name source straight from D1 so another isolate's save shows immediately", async () => {
		const email = `stale-${crypto.randomUUID().slice(0, 6)}@example.com`;
		const jwt = await signAccessJwt({ email });

		// First request populates this isolate's five-minute user cache with the fallback row.
		const first = await fetchMeWithJwt(jwt);
		expect(first.user.name).toBe(email.split("@")[0]);
		expect(first.needsDisplayName).toBe(true);

		// Simulate another isolate saving a name: update D1 only, leaving this
		// isolate's in-memory cache and KV entry untouched.
		await env.DB.prepare("UPDATE users SET name_source = 'skipped' WHERE email = ?")
			.bind(email)
			.run();
		const skipped = await fetchMeWithJwt(jwt);
		expect(skipped.user.name).toBe(email.split("@")[0]);
		expect(skipped.needsDisplayName).toBe(false);

		await env.DB.prepare("UPDATE users SET name = ?, name_source = 'user' WHERE email = ?")
			.bind("Deniz", email)
			.run();
		const renamed = await fetchMeWithJwt(jwt);
		expect(renamed.user.name).toBe("Deniz");
		expect(renamed.needsDisplayName).toBe(false);
	});
});
