import { env } from "cloudflare:workers";
import { beforeAll, beforeEach } from "vitest";
import { MIGRATIONS } from "./migrations";
import { rememberResolvedModules } from "./module-runner";
import { resetRateLimits } from "./rate-limit-reset";

// Strip line comments before splitting on ; — semicolons inside comments would
// otherwise produce spurious fragments.
function splitStatements(sql: string): string[] {
	return sql
		.replace(/--[^\n]*/g, "")
		.split(";")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
}

rememberResolvedModules();

beforeAll(async () => {
	await env.DB.batch(MIGRATIONS.flatMap(splitStatements).map((stmt) => env.DB.prepare(stmt)));
});

// @cloudflare/vitest-plugin isolates storage per *file*, not per
// *test*. The transient rate-limit counter therefore accumulates across tests in a
// file and trips the low test limits (AUTH_LIMIT=3). Reset it before each test so
// every test starts from a clean window.
beforeEach(async () => {
	await resetRateLimits();
	// Each test starts as an instance that has not yet copied ADMIN_EMAILS.
	await env.DB.batch([
		env.DB.prepare("DELETE FROM deployment_admins"),
		env.DB.prepare("DELETE FROM deployment_admin_seed"),
	]);
});
