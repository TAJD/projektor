import { env } from "cloudflare:test";
import { onTestFinished } from "vitest";
import { limiterNowMs, rateLimiterObjectName } from "../middleware/rate-limit";

/**
 * Start every rate-limit counter afresh (PROJ-867).
 *
 * Counters live in RateLimiter Durable Objects, one per key, held in memory, so there is
 * no table to wipe. Instead this moves the test env to a new RATE_LIMIT_TEST_EPOCH, which
 * the limiter folds into every object name outside production — the next request lands
 * in a brand-new object with a zero count.
 */
export async function resetRateLimits(): Promise<void> {
	env.RATE_LIMIT_TEST_EPOCH = crypto.randomUUID();
}

/**
 * Put a limiter key at `count` hits in the current fixed window, as if `count` requests had
 * already been made. Goes straight to the key's RateLimiter object, so it exercises the
 * same counter the middleware uses.
 *
 * Pins the limiter clock to the start of the current window for the rest of the test, so
 * the seeded counter and the requests that follow always share one window.
 */
export async function seedRateLimitCounter(
	key: string,
	count: number,
	windowSecs = 60
): Promise<void> {
	if (!env.RATE_LIMIT_TEST_NOW_MS) {
		const windowMs = windowSecs * 1000;
		env.RATE_LIMIT_TEST_NOW_MS = String(Math.floor(Date.now() / windowMs) * windowMs);
		onTestFinished(() => {
			env.RATE_LIMIT_TEST_NOW_MS = undefined;
		});
	}
	const ns = env.RATE_LIMITER;
	if (!ns) throw new Error("RATE_LIMITER binding missing from wrangler.test.toml");
	const stub = ns.get(ns.idFromName(rateLimiterObjectName(env, key)));
	const nowSecs = Math.floor(limiterNowMs(env) / 1000);
	for (let i = 0; i < count; i++) await stub.increment(windowSecs, nowSecs);
}
