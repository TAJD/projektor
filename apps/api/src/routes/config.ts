import type { Env, HonoEnv } from "@projektor/types";
import { Hono } from "hono";

const router = new Hono<HonoEnv>();

function firstChar(value: string): string {
	return [...value][0] ?? "";
}

export function deriveBrandMark(name: string): string {
	const trimmed = name.trim();
	return trimmed ? firstChar(trimmed).toUpperCase() : "P";
}

/**
 * Runtime capability flags, read by the web app from the same cached brand
 * response. A missing WORKSPACE_HUB binding reports realtime disabled.
 */
export function featureConfig(env: Pick<Env, "WORKSPACE_HUB">): {
	realtime: { enabled: boolean };
} {
	return { realtime: { enabled: Boolean(env.WORKSPACE_HUB) } };
}

router.get("/brand", (c) => {
	const name = c.env.BRAND_NAME?.trim() || "Projektor";
	const markOverride = c.env.BRAND_MARK?.trim();
	return c.json(
		{
			name,
			mark: markOverride ? firstChar(markOverride) : deriveBrandMark(name),
			accent: c.env.BRAND_ACCENT?.trim() || null,
			onAccent: c.env.BRAND_ON_ACCENT?.trim() || null,
			logoUrl: c.env.BRAND_LOGO_URL?.trim() || null,
			features: featureConfig(c.env),
		},
		200,
		{ "Cache-Control": "public, max-age=300" }
	);
});

export { router as configRouter };
