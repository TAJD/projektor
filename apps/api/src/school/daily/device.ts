// The classroom mic (agents/classroom-mic) signs in with a Cloudflare Access service token, as it does
// on the current board. Access puts a signed JWT on the request; a service token's JWT has no email,
// so upstream's auth (which signs in people) skips it. Here the JWT is checked the same way (Access's
// keys, audience, issuer, expiry) and its `common_name` must be the mic's client id
// (secret SCHOOL_MIC_CLIENT_ID). Anything else is not the mic. Nothing is logged.

export interface DeviceEnv {
	CF_ACCESS_TEAM_DOMAIN?: string;
	CF_ACCESS_AUDIENCE?: string;
	SCHOOL_MIC_CLIENT_ID?: string;
}
export const MIC_USER = "device:classroom-mic";

const b64url = (s: string) => {
	const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
	return Uint8Array.from(b, (ch) => ch.charCodeAt(0));
};
const json = (s: string) => {
	try {
		return JSON.parse(new TextDecoder().decode(b64url(s))) as Record<string, unknown>;
	} catch {
		return null;
	}
};

let cache: { team: string; at: number; keys: JsonWebKey[] } | null = null;
const KEYS_TTL_MS = 10 * 60_000;
async function accessKeys(team: string, fetcher: typeof fetch): Promise<JsonWebKey[]> {
	if (cache && cache.team === team && Date.now() - cache.at < KEYS_TTL_MS) return cache.keys;
	const r = await fetcher(`https://${team}/cdn-cgi/access/certs`);
	if (!r.ok) return [];
	const keys = ((await r.json()) as { keys?: JsonWebKey[] }).keys ?? [];
	cache = { team, at: Date.now(), keys };
	return keys;
}

/** The mic's identity when the request carries a valid Access JWT for its service token, else null. */
export async function micFromRequest(
	request: Request,
	env: DeviceEnv,
	{ fetcher = fetch, now = Date.now() }: { fetcher?: typeof fetch; now?: number } = {}
): Promise<string | null> {
	const client = env.SCHOOL_MIC_CLIENT_ID;
	const team = env.CF_ACCESS_TEAM_DOMAIN;
	const aud = env.CF_ACCESS_AUDIENCE;
	if (!client || !team || !aud) return null;
	const jwt = request.headers.get("Cf-Access-Jwt-Assertion");
	if (!jwt) return null;
	const parts = jwt.split(".");
	if (parts.length !== 3) return null;
	const header = json(parts[0]);
	const payload = json(parts[1]);
	if (!header || !payload || header.alg !== "RS256") return null;
	const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
	if (!auds.includes(aud) || payload.iss !== `https://${team}`) return null;
	if (typeof payload.exp !== "number" || payload.exp * 1000 < now) return null;
	if (payload.common_name !== client) return null;
	const data = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
	const sig = b64url(parts[2]);
	for (const k of await accessKeys(team, fetcher)) {
		if (header.kid && (k as JsonWebKey & { kid?: string }).kid !== header.kid) continue;
		try {
			const key = await crypto.subtle.importKey(
				"jwk",
				k,
				{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
				false,
				["verify"]
			);
			if (await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, data)) return MIC_USER;
		} catch {}
	}
	return null;
}

/** For tests: forget the cached keys. */
export function resetDeviceKeys() {
	cache = null;
}
