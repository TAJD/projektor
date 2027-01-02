// Runs the bundled Worker in Miniflare. `wrangler dev` does the same behind a proxy, whose
// connections to the Worker drop writes sent just as they reach their 5 s idle limit
// (PROJ-1321).
import { createRequire } from "node:module";
import { resolve } from "node:path";

const [state, port] = process.argv.slice(2);
const api = createRequire(new URL("../../api/package.json", import.meta.url));
const { unstable_getMiniflareWorkerOptions } = api("wrangler");
const { Miniflare, convertV4MiniflareOptions } = createRequire(api.resolve("wrangler"))("miniflare");

const { workerOptions, main, externalWorkers } = unstable_getMiniflareWorkerOptions(
	resolve(state, "wrangler.toml"),
);
const server = new Miniflare(
	convertV4MiniflareOptions({
		host: "127.0.0.1",
		port: Number(port),
		resourcePersistencePath: resolve(state, "data/v3"),
		workers: [
			{
				...workerOptions,
				modulesRules: undefined,
				modules: [{ type: "ESModule", path: main }],
				bindings: {
					...workerOptions.bindings,
					ENVIRONMENT: "development",
					DEV_USER_EMAIL: "dev@projektor.dev",
					ADMIN_EMAILS: "dev@projektor.dev",
					BOOTSTRAP_SECRET: "e2e",
					RATE_LIMIT_AUTH_MAX: "10000",
				},
			},
			...externalWorkers,
		],
	}),
);
console.log(`Ready on ${await server.ready}`);
// page-load.mjs starts this with a channel, and closes it to stop the server and its workerd.
process.once("disconnect", () => server.dispose());
