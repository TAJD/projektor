import type { Env } from "@projektor/types";
import { normalizeEmail } from "./user-emails";

type DeploymentEnv = Pick<Env, "DB" | "ADMIN_EMAILS">;

// Needs an "@", so that the template's placeholder does not use up the one-time seed.
function configuredAdmins(raw?: string): string[] {
	return (raw ?? "")
		.split(",")
		.map((e) => normalizeEmail(e.trim()))
		.filter((e) => e.includes("@"));
}

async function seedAdmins(db: D1Database, emails: string[]): Promise<void> {
	const now = Math.floor(Date.now() / 1000);
	await db.batch([
		...emails.map((email) =>
			db
				.prepare(
					`INSERT OR IGNORE INTO deployment_admins (email, added_at)
					 SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM deployment_admin_seed)`
				)
				.bind(email, now)
		),
		db
			.prepare("INSERT OR IGNORE INTO deployment_admin_seed (id, seeded_at) VALUES (1, ?)")
			.bind(now),
	]);
}

// Every read goes through here, so ADMIN_EMAILS is copied in before the list is first used.
async function readAdmins(env: DeploymentEnv, email: string) {
	const statement = env.DB.prepare(
		`SELECT EXISTS (SELECT 1 FROM deployment_admin_seed) AS seeded,
		        EXISTS (SELECT 1 FROM deployment_admins WHERE email = ?) AS listed,
		        EXISTS (SELECT 1 FROM deployment_admins) AS anyone`
	).bind(email);
	type Row = { seeded: number; listed: number; anyone: number };
	let row = await statement.first<Row>();
	if (!row?.seeded) {
		const emails = configuredAdmins(env.ADMIN_EMAILS);
		if (emails.length > 0) {
			await seedAdmins(env.DB, emails);
			row = await statement.first<Row>();
		}
	}
	return { listed: !!row?.listed, anyone: !!row?.anyone };
}

export async function isDeploymentAdmin(
	env: DeploymentEnv,
	email: string | undefined
): Promise<boolean> {
	return email !== undefined && (await readAdmins(env, email)).listed;
}

// True only before anyone can set the instance up: no administrator and no workspace.
export async function needsFirstAdministrator(env: DeploymentEnv): Promise<boolean> {
	if ((await readAdmins(env, "")).anyone) return false;
	return !(await env.DB.prepare("SELECT 1 FROM workspaces LIMIT 1").first());
}
