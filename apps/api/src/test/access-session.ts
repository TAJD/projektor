// A Cloudflare Access session signed with a key the Worker is told to trust.
import { env } from "cloudflare:workers";
import { resetAuthCachesForTests } from "../middleware/auth";

const CF_DOMAIN = "test-access.example.com";
const CF_AUDIENCE = "test-access-audience";

function b64url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=/g, "");
}

let signingKey: CryptoKey;

/** Returns the two variables that turn Access on for an env passed to app.fetch. */
export async function installAccessKeys() {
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
	signingKey = pair.privateKey;
	resetAuthCachesForTests();
	await env.KV.put(
		"cf-access-certs",
		JSON.stringify([await crypto.subtle.exportKey("jwk", pair.publicKey)])
	);
	return { CF_ACCESS_TEAM_DOMAIN: CF_DOMAIN, CF_ACCESS_AUDIENCE: CF_AUDIENCE };
}

export async function accessJwt(email: string): Promise<string> {
	const part = (obj: unknown) => b64url(new TextEncoder().encode(JSON.stringify(obj)));
	const header = part({ alg: "RS256", typ: "JWT" });
	const body = part({
		exp: Math.floor(Date.now() / 1000) + 3600,
		aud: CF_AUDIENCE,
		iss: `https://${CF_DOMAIN}`,
		email,
	});
	const sig = await crypto.subtle.sign(
		"RSASSA-PKCS1-v1_5",
		signingKey,
		new TextEncoder().encode(`${header}.${body}`)
	);
	return `${header}.${body}.${b64url(new Uint8Array(sig))}`;
}
