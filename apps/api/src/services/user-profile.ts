import { z } from "zod";
import { NotFoundError, ValidationError } from "./errors";

export type UserNameSource = "fallback" | "provider" | "user" | "skipped";

export const MAX_DISPLAY_NAME_LENGTH = 100;

// Unicode bidirectional control characters: embeddings/overrides (LRE, RLE, PDF,
// LRO, RLO), isolates (LRI, RLI, FSI, PDI), and directional marks (LRM, RLM,
// ALM). They carry no visible glyph and can make a name read in a different
// order than it was stored, so strip them. ZWNJ/ZWJ are deliberately left out:
// Persian, Indic scripts and emoji ZWJ sequences need those joiners.
const DIRECTION_OVERRIDE_CHARS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

// A name needs at least one character that renders a glyph of its own. Whitespace,
// control, format characters (zero-width space, joiners, BOM) and combining marks
// display nothing on their own.
const HAS_VISIBLE_CHARACTER = /[^\s\p{Cc}\p{Cf}\p{Cs}\p{Mn}\p{Me}]/u;

export function normalizeDisplayName(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const collapsed = raw.replace(DIRECTION_OVERRIDE_CHARS, "").replace(/\s+/g, " ").trim();
	if (!collapsed || !HAS_VISIBLE_CHARACTER.test(collapsed)) return null;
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

export interface StoredUserDisplayName {
	name: string;
	nameSource: UserNameSource | null;
}

/**
 * Read the display name and its source straight from D1. `GET /auth/me` uses this
 * instead of the authenticated user from middleware/auth.ts: that copy is cached
 * per isolate (and in KV) for five minutes, so a name saved by a request handled
 * on another isolate would otherwise look unsaved, or prompt again, until it
 * expired.
 */
export async function readUserDisplayName(ctx: ProfileCtx): Promise<StoredUserDisplayName | null> {
	return ctx.db
		.prepare("SELECT name, name_source AS nameSource FROM users WHERE id = ?")
		.bind(ctx.userId)
		.first<StoredUserDisplayName>();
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
			const message =
				rawName.replace(DIRECTION_OVERRIDE_CHARS, "").trim().length > 0
					? "Display name must contain at least one visible character"
					: "Display name cannot be empty";
			throw new ValidationError({
				formErrors: [message],
				fieldErrors: { name: [message] },
			});
		}
		const cleanedLength = Array.from(
			rawName.replace(DIRECTION_OVERRIDE_CHARS, "").replace(/\s+/g, " ").trim()
		).length;
		if (cleanedLength > MAX_DISPLAY_NAME_LENGTH) {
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
