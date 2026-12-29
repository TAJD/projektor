import { env } from "cloudflare:test";
import { beforeAll, beforeEach } from "vitest";
import { MIGRATIONS } from "./migrations";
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

beforeAll(async () => {
	await env.DB.batch(MIGRATIONS.flatMap(splitStatements).map((stmt) => env.DB.prepare(stmt)));
});

// @cloudflare/vitest-pool-workers ≥0.13 isolates storage per *file*, not per
// *test* (the old `isolatedStorage` per-test rollback was removed). The transient
// rate-limit counter therefore accumulates across tests in a file and trips the
// low test limits (AUTH_LIMIT=3). Reset it before each test so every test starts
// from a clean window — restoring the per-test freshness the old isolation gave.
beforeEach(async () => {
	await resetRateLimits();
	// Each test starts as an instance that has not yet copied ADMIN_EMAILS.
	await env.DB.batch([
		env.DB.prepare("DELETE FROM deployment_admins"),
		env.DB.prepare("DELETE FROM deployment_admin_seed"),
	]);
});
