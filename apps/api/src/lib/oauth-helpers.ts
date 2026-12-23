import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { Env } from "@projektor/types";

// Supplied by the Worker entry point: the OAuth library needs cloudflare:workers, which
// the Node doc generators that load the services don't have.
let supplied: ((env: Env) => OAuthHelpers) | undefined;

export function provideOAuthHelpers(helpers: typeof supplied): void {
	supplied = helpers;
}

export function suppliedOAuthHelpers(env: Env): OAuthHelpers {
	if (!supplied) throw new Error("OAuth helpers were not supplied");
	return supplied(env);
}
