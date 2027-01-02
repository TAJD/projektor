/**
 * The request the inline script in layouts/Base.astro sends while a page's scripts are still
 * loading, for `apiFetch` to pick up (PROJ-1368).
 */

interface EarlyRequest {
	path: string;
	slug: string;
	/** When it was sent. */
	t: number;
	/** The parsed body, or undefined if anything went wrong. Never rejects. */
	body: Promise<unknown>;
	firstUsed?: number;
}

declare global {
	interface Window {
		__projektorEarly?: EarlyRequest;
	}
}

const MAX_AGE_MS = 15_000;
// A page's parts start at slightly different times and all want the same answer. After that,
// a second read is a refresh and needs a new request.
const SHARED_FOR_MS = 1_000;

export function claimEarly(path: string, slug: string): Promise<unknown> | null {
	const early = typeof window === "undefined" ? undefined : window.__projektorEarly;
	if (early?.path !== path || early.slug !== slug) return null;
	const now = Date.now();
	early.firstUsed ??= now;
	if (now - early.t < MAX_AGE_MS && now - early.firstUsed < SHARED_FOR_MS) return early.body;
	dropEarly();
	return null;
}

/** After a write, an answer from before it may be wrong. */
export function dropEarly(): void {
	if (typeof window !== "undefined") delete window.__projektorEarly;
}
