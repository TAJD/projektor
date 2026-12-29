import { sql } from "drizzle-orm";

// ASCII only, to agree with SQLite's lower().
export function normalizeEmail(email: string): string {
	return email.replace(/[A-Z]+/g, (run) => run.toLowerCase());
}

export type UserByEmail = {
	id: string;
	email: string;
	name: string;
	nameSource: "fallback" | "provider" | "user" | "skipped" | null;
};

/**
 * Accounts for an address, however it is capitalised. More than one only for duplicates made
 * before PROJ-1272. They are never merged, so the order decides which one is used: the exact
 * spelling, then the lower case one, then the oldest.
 */
export async function findUsersByEmail(db: D1Database, email: string): Promise<UserByEmail[]> {
	const { results } = await db
		.prepare(
			`SELECT id, email, name, name_source AS nameSource FROM users
			 WHERE lower(email) = ?1
			 ORDER BY email = ?2 DESC, email = ?1 DESC, created_at, id`
		)
		.bind(normalizeEmail(email), email)
		.all<UserByEmail>();
	return results;
}

// For drizzle conditions: the ids of every account with the same address as this one.
export function accountsSharingEmail(userId: string) {
	return sql`(SELECT id FROM users WHERE lower(email) =
		(SELECT lower(email) FROM users WHERE id = ${userId}))`;
}
