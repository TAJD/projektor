import type { Env as ProjektorEnv } from "@projektor/types";

// @cloudflare/vitest-plugin types `cloudflare:test`'s `env` as `Cloudflare.Env`.
// Augment that global namespace with our binding shape so `env.DB` / `env.KV` / …
// are typed in tests.
declare global {
	namespace Cloudflare {
		interface Env extends ProjektorEnv {}
	}
}
