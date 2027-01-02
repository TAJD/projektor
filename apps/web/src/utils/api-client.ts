import { t } from "../i18n";
import { claimEarly, dropEarly } from "./early-request";

function buildHeaders(
	workspaceSlug: string | undefined,
	extra: Record<string, string> = {}
): Record<string, string> {
	const h: Record<string, string> = { ...extra };
	if (workspaceSlug) h["X-Workspace-Slug"] = workspaceSlug;
	return h;
}

/**
 * Thrown when `apiFetch`'s underlying `fetch` call rejects (network failure/offline), as opposed
 * to a completed HTTP error response.
 */
export class ApiOfflineError extends Error {
	constructor(path: string, method: string) {
		super(`API ${method} ${path} failed: network unavailable`);
		this.name = "ApiOfflineError";
	}
}

/** Thrown when the Cloudflare Access session is gone and reloading has already failed to restore it. */
export class SessionExpiredError extends Error {
	constructor() {
		super(t("shared.sessionExpired"));
		this.name = "SessionExpiredError";
	}
}

// PROJ-602: several callers (WikiPage's 409/404 handling, ShareView's 404 handling) pattern-match
// on `message`'s `failed: ${status}` suffix, so it can't be widened to carry the server's detail
// text without breaking them. Carry the parsed detail separately instead — `message` keeps its
// original shape, `detail` is for callers (like IssueDetail's type-change error) that want to
// show the actual reason.
export class ApiError extends Error {
	readonly status: number;
	readonly detail: string;
	/** The response body, if it was JSON. */
	readonly body: unknown;
	constructor(path: string, method: string, status: number, detail: string, body?: unknown) {
		super(`API ${method} ${path} failed: ${status}`);
		this.name = "ApiError";
		this.status = status;
		this.detail = detail;
		this.body = body;
	}
}

// Set once a 401 triggers window.location.reload(). The reload doesn't tear down the
// page instantly, so other in-flight calls can still land (or get aborted by the
// navigation) in the meantime — once we're reloading, suppress their errors too rather
// than flashing an unrelated "failed to load"/offline error right before the page goes away.
let reauthReloadInFlight = false;

// PROJ-430: the reload above only restores a session if the navigation actually
// reaches Cloudflare Access. When it doesn't, the reloaded page 401s immediately and
// reloads again — an unattended tab did this all night, thousands of times. Persist the
// attempt across the navigation (module state doesn't survive it) so the second 401
// surfaces to the user instead of starting another lap.
const REAUTH_MARKER_KEY = "projektor:reauth-attempted-at";
const REAUTH_MARKER_TTL_MS = 60_000;

// Read once per page load rather than on every response: the marker only changes
// when we set or clear it below.
let reauthAttemptedAt: number | null = readReauthMarker();

function readReauthMarker(): number | null {
	try {
		const raw = sessionStorage.getItem(REAUTH_MARKER_KEY);
		const at = raw === null ? Number.NaN : Number(raw);
		return Number.isFinite(at) && Date.now() - at < REAUTH_MARKER_TTL_MS ? at : null;
	} catch {
		// Storage blocked (private mode, cookies-off). Degrade to the pre-PROJ-430
		// behaviour — reload every time — rather than refusing to re-authenticate.
		return null;
	}
}

function markReauthAttempt(): void {
	reauthAttemptedAt = Date.now();
	try {
		sessionStorage.setItem(REAUTH_MARKER_KEY, String(reauthAttemptedAt));
	} catch {}
}

function clearReauthMarker(): void {
	reauthAttemptedAt = null;
	try {
		sessionStorage.removeItem(REAUTH_MARKER_KEY);
	} catch {}
}

// Every reader of the project list requests this one path, because apiFetch only shares
// concurrent requests whose paths are identical.
export const PROJECTS_PATH = "/api/projects?orderBy=recent";

// PROJ-443: dedupe concurrent identical GETs so e.g. several islands mounting at once
// don't each fire the same request. Not a cache — no TTL, no stored responses; an entry
// only exists while its request is in flight, and every joiner shares the outcome
// (success or failure) of that one request. Note joiners receive the SAME parsed JSON
// object — treat responses as immutable (no current caller mutates them in place).
//
// PROJ-1317: a GET sent before a write may answer without it. Once a write finishes, the next
// GET for that path is sent afresh, and callers of the older one get the newer answer too, so
// an old reply arriving last can't undo the refresh.
type SharedGet = { request: Promise<unknown>; stale: boolean; replacedBy?: SharedGet };
const inFlightGets = new Map<string, SharedGet>();

/** Test-only: reset module state between tests (see the module-level state above). */
export function __resetApiFetchStateForTests(): void {
	reauthReloadInFlight = false;
	reauthAttemptedAt = readReauthMarker();
	inFlightGets.clear();
}

type ApiFetchOpts = {
	workspaceSlug?: string;
	method?: string;
	body?: unknown;
	headers?: Record<string, string>;
	on401?: "reload" | "throw";
	retryDeleteOnNetworkError?: boolean;
	/** Lets the request outlive the page. Browsers refuse bodies over 64 KB. */
	keepalive?: boolean;
};

export async function apiFetch<T = unknown>(path: string, opts: ApiFetchOpts = {}): Promise<T> {
	const method = opts.method ?? "GET";
	const dedupeKey = dedupeKeyFor(path, method, opts);
	if (dedupeKey === null) {
		try {
			return await apiFetchUncached<T>(path, opts, method);
		} finally {
			if (method !== "GET") {
				for (const get of inFlightGets.values()) get.stale = true;
				dropEarly();
			}
		}
	}

	let shared = inFlightGets.get(dedupeKey);
	if (!shared || shared.stale) {
		const send = () => apiFetchUncached<T>(path, opts, method, true);
		const early = claimEarly(path, opts.workspaceSlug ?? "");
		const newer = shareGet(
			dedupeKey,
			early ? early.then((body) => (body === undefined ? send() : body)) : send()
		);
		if (shared) shared.replacedBy = newer;
		shared = newer;
	}
	return newestAnswer(shared, (e) => {
		if (e instanceof SharedUnauthorized) return handleUnauthorized<T>(path, method, opts.on401);
		throw e;
	}) as Promise<T>;
}

class SharedUnauthorized extends Error {}

function dedupeKeyFor(path: string, method: string, opts: ApiFetchOpts): string | null {
	const dedupeable =
		method === "GET" &&
		opts.body === undefined &&
		opts.headers === undefined &&
		(path.startsWith("/api/") || path.startsWith("/auth/"));
	return dedupeable ? `${path}\x00${opts.workspaceSlug ?? ""}` : null;
}

function shareGet(dedupeKey: string, request: Promise<unknown>): SharedGet {
	const get: SharedGet = { request, stale: false };
	inFlightGets.set(dedupeKey, get);
	const clear = () => {
		if (inFlightGets.get(dedupeKey) === get) inFlightGets.delete(dedupeKey);
	};
	request.then(clear, clear);
	return get;
}

function newestAnswer(get: SharedGet, onError: (e: unknown) => unknown): Promise<unknown> {
	return get.request.then(
		(body) => (get.replacedBy ? newestAnswer(get.replacedBy, onError) : body),
		(e) => (get.replacedBy ? newestAnswer(get.replacedBy, onError) : onError(e))
	);
}

function buildRequestInit(method: string, opts: ApiFetchOpts, isFormData: boolean): RequestInit {
	return {
		method,
		credentials: "include",
		...(opts.keepalive ? { keepalive: true } : {}),
		headers: {
			...buildHeaders(opts.workspaceSlug, opts.headers),
			...(opts.body && !isFormData ? { "Content-Type": "application/json" } : {}),
		},
		...(opts.body
			? { body: isFormData ? (opts.body as FormData) : JSON.stringify(opts.body) }
			: {}),
	};
}

// A 401 here means the Cloudflare Access session expired mid-use (the app itself
// never prompts re-login). Reload so Access can challenge and bounce the user back.
function handleUnauthorized<T>(
	path: string,
	method: string,
	on401: "reload" | "throw" | undefined
): Promise<T> {
	if (on401 === "throw") {
		throw new Error(`API ${method} ${path} failed: 401`);
	}
	// A reload this page load has already been triggered by an earlier 401 — this
	// is the same expiry, not a second failed attempt. Without this, whichever
	// request happens to 401 second surfaces "your session has expired" on screen
	// for the instant before the reload navigates away. Which request that is comes
	// down to effect ordering, so it moves whenever the page's fetches are
	// rearranged (it moved onto the issue page in PROJ-438).
	if (reauthReloadInFlight) return new Promise<T>(() => {});
	if (reauthAttemptedAt !== null) throw new SessionExpiredError();
	markReauthAttempt();
	reauthReloadInFlight = true;
	window.location.reload();
	return new Promise<T>(() => {});
}

// PROJ-602: a service-layer rejection (ValidationError) reaches here as `{ error: {
// formErrors: string[], fieldErrors: {...} } }` — see http/error-adapter.ts. Without this,
// every caller's catch block only ever saw the generic "failed: 400", never the actual
// reason (e.g. "Cannot change type: this epic still has child issues"), even though
// several call sites already show `String(e)` to the user assuming it would be useful.
function describeApiError(status: number, body: unknown): string {
	const error = (
		body as {
			error?: { formErrors?: string[]; fieldErrors?: Record<string, string[]> } | string;
		} | null
	)?.error;
	if (typeof error === "string") return error;
	const message = error?.formErrors?.[0] ?? Object.values(error?.fieldErrors ?? {})[0]?.[0];
	return message || String(status);
}

// A fetch that rejects got no response at all — the request may have reached
// the Worker or died on the way, so only an idempotent method may be retried.
// Browser verification of the v11 delete button saw the first DELETE of two
// different issues fail this way and the manual retry succeed, both times after
// the tab had sat blocked on the native confirm dialog for ~2 minutes; the
// in-app confirm (DeleteIssueButton) removes that stall, and this one retry
// covers the remaining transient class instead of making the user retry by hand.
// POST/PATCH/PUT are never retried: a lost response there must not re-run a
// non-idempotent mutation.
async function fetchWithTransientRetry(
	path: string,
	method: string,
	opts: ApiFetchOpts,
	isFormData: boolean
): Promise<Response> {
	try {
		return await fetch(path, buildRequestInit(method, opts, isFormData));
	} catch (e) {
		if (method !== "DELETE") throw e;
		await new Promise((resolve) => setTimeout(resolve, 200));
		return fetch(path, buildRequestInit(method, opts, isFormData));
	}
}

async function apiFetchUncached<T>(
	path: string,
	opts: ApiFetchOpts,
	method: string,
	shared = false
): Promise<T> {
	const isFormData = opts.body instanceof FormData;
	let res: Response;
	try {
		// Only DELETE goes through the retry wrapper: the extra await in it
		// adds a microtask tick to the resolution chain, and on the shared
		// GET path that tick delayed the in-flight-GET dedupe entry's
		// clearing past a remount's fetch — the remount joined the
		// still-pending fetch instead of issuing its own (IssueList date
		// filter test, PROJ-212). Every other method keeps the exact
		// original fetch call so shared timing is untouched.
		res =
			method === "DELETE" && opts.retryDeleteOnNetworkError
				? await fetchWithTransientRetry(path, method, opts, isFormData)
				: await fetch(path, buildRequestInit(method, opts, isFormData));
	} catch {
		if (reauthReloadInFlight) return new Promise<T>(() => {});
		throw new ApiOfflineError(path, method);
	}
	if (!res.ok) {
		if (res.status === 401) {
			if (shared) throw new SharedUnauthorized();
			return handleUnauthorized<T>(path, method, opts.on401);
		}
		if (reauthReloadInFlight) return new Promise<T>(() => {});
		let body: unknown = null;
		try {
			body = await res.json();
		} catch {
			// Not JSON, or no body: the status code has to do.
		}
		throw new ApiError(path, method, res.status, describeApiError(res.status, body), body);
	}
	// A working request proves the session is good again — re-arm the guard so a
	// later expiry gets its own reload attempt.
	if (reauthAttemptedAt !== null) clearReauthMarker();
	// PROJ-876: 204/205 and empty bodies have nothing to parse — res.json() would throw
	// and make a successful DELETE look like a failure to the caller.
	if (res.status === 204 || res.status === 205) return undefined as T;
	if (res.headers?.get?.("content-length") === "0") return undefined as T;
	return res.json() as Promise<T>;
}

/** Response of `POST /api/wiki/trash/:id/undelete` (wikiService.undeleteWikiPage). */
export interface UndeletedWikiPage {
	ok: true;
	id: string;
	slug: string;
	url: string;
	/** The page plus every descendant trashed in the same cascade batch. */
	restoredCount: number;
}

/**
 * PROJ-807: restore a trashed wiki page. Undelete is by id (a trashed page's slug can
 * already be reused by a live page) and restores the whole `trash_batch_id` batch, so a
 * page deleted with `?cascade=true` comes back with its children.
 */
export function undeleteWikiPage(
	pageId: string,
	workspaceSlug?: string
): Promise<UndeletedWikiPage> {
	return apiFetch<UndeletedWikiPage>(`/api/wiki/trash/${encodeURIComponent(pageId)}/undelete`, {
		method: "POST",
		workspaceSlug,
	});
}
