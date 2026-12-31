import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const TEST_DIR = fileURLToPath(new URL("..", import.meta.url).href);

// Importing `cloudflare:test` loads the whole app, once per test file (PROJ-1313).
it("takes `env` from cloudflare:workers unless the file also needs the app", () => {
	const envOnly = readdirSync(TEST_DIR)
		.filter((name) => name.endsWith(".ts"))
		.filter((name) =>
			/^import \{ env \} from "cloudflare:test"/m.test(readFileSync(join(TEST_DIR, name), "utf8"))
		);
	expect(envOnly).toEqual([]);
});

it("keeps the shared test files from loading the app in every test", () => {
	const shared = readdirSync(TEST_DIR).filter(
		(name) => name.endsWith(".ts") && !name.endsWith(".test.ts")
	);
	expect(shared).toContain("setup.ts");
	const loadsApp = shared.filter((name) =>
		/^(import|export) (?!type ).*from "cloudflare:test"/m.test(
			readFileSync(join(TEST_DIR, name), "utf8")
		)
	);
	expect(loadsApp).toEqual([]);
});
