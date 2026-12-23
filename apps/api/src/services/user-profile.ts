import { z } from "zod";
import { NotFoundError, ValidationError } from "./errors";

export type UserNameSource = "fallback" | "provider" | "user" | "skipped";

export const MAX_DISPLAY_NAME_LENGTH = 100;

export function normalizeDisplayName(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const collapsed = raw.replace(/\s+/g, " ").trim();
	if (!collapsed) return null;
	// Slice by Unicode code points so multi-byte / non-Latin scripts are never split mid-character.
	return Array.from(collapsed).slice(0, MAX_DISPLAY_NAME_LENGTH).join("");
}

function displayNameFromRecord(rec: Record<string, unknown>): string | null {
	const full = normalizeDisplayName(rec.name);
	if (full) return full;
	const given = normalizeDisplayName(rec.given_name);
	const family = normalizeDisplayName(rec.family_name);
	if (given && family) return normalizeDisplayName(`${given} ${family}`);
	return given ?? family ?? null;
}

/**
 * Extract a non-blank display name from verified JWT/OIDC claims (`name`, or
 * `given_name` + `family_name`), including Cloudflare Access `custom` claim bags.
 * Accepts single names and non-Latin scripts; returns null when claims are absent or blank.
 */
export function extractProviderDisplayName(claims: Record<string, unknown>): string | null {
	const top = displayNameFromRecord(claims);
	if (top) return top;
	const custom = claims.custom;
	if (custom && typeof custom === "object" && !Array.isArray(custom)) {
		return displayNameFromRecord(custom as Record<string, unknown>);
	}
	return null;
}

const UpdateDisplayNameSchema = z.union([
	z.object({
		name: z.string(),
		skip: z.undefined().optional(),
	}),
	z.object({
		skip: z.literal(true),
		name: z.undefined().optional(),
	}),
]);

export interface ProfileCtx {
	db: D1Database;
	userId: string;
}

export async function updateUserDisplayName(
	ctx: ProfileCtx,
	raw: unknown
): Promise<{ user: { id: string; email: string; name: string }; needsDisplayName: false }> {
	const parsed = UpdateDisplayNameSchema.safeParse(raw);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());

	if ("skip" in parsed.data && parsed.data.skip === true) {
		await ctx.db
			.prepare("UPDATE users SET name_source = 'skipped' WHERE id = ? AND name_source = 'fallback'")
			.bind(ctx.userId)
			.run();
	} else {
		const rawName = (parsed.data as { name: string }).name;
		const normalized = normalizeDisplayName(rawName);
		if (!normalized) {
			throw new ValidationError({
				formErrors: [],
				fieldErrors: { name: ["Display name cannot be empty"] },
			});
		}
		if (Array.from(rawName.replace(/\s+/g, " ").trim()).length > MAX_DISPLAY_NAME_LENGTH) {
			throw new ValidationError({
				formErrors: [],
				fieldErrors: {
					name: [`Display name must be at most ${MAX_DISPLAY_NAME_LENGTH} characters`],
				},
			});
		}
		await ctx.db
			.prepare("UPDATE users SET name = ?, name_source = 'user' WHERE id = ?")
			.bind(normalized, ctx.userId)
			.run();
	}

	const user = await ctx.db
		.prepare("SELECT id, email, name FROM users WHERE id = ?")
		.bind(ctx.userId)
		.first<{ id: string; email: string; name: string }>();
	if (!user) throw new NotFoundError("User not found");
	return { user, needsDisplayName: false };
}
