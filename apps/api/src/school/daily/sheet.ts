// Putting a day's daily into the school's DS sheet (fork-only; the same relay as the current board).
//
// The Worker has no key to the school's Google. The end screen's one button leaves a request here; the
// relay on mini (the current board's scripts/daily-sheet/relay.mjs, no AI) takes it, writes with gog, and
// returns the result. The relay's door (/relay/daily-sheet) only takes one request and returns its result,
// with a passphrase (secret DAILY_SHEET_RELAY_SECRET, 32+ chars); without it the door is 404.
//
// - Requests are made from the day's saved entries (members only; not the AI, MCP or the classroom mic).
// - Real names never go into the Durable Object: a request holds GitHub logins, and the relay gets the
//   sheet's names from the secret DAILY_SHEET_MEMBERS ([{"login","name"}, …] in the sheet's row order).
// - A request taken but never answered becomes "unknown" and is not sent again (people check the sheet;
//   the relay finds rows by date and name, so pressing again does not add rows).
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { ForbiddenError, NotFoundError, ValidationError } from "../../services/errors";
import type { ServiceCtx } from "../../services/types";
import { jstDate } from "./calendar";
import { schoolDailyEntries } from "./schema";
import { dailyMembers } from "./service";

interface Storage {
	get<T>(key: string): Promise<T | undefined>;
	put<T>(key: string, value: T): Promise<void>;
	delete(key: string): Promise<boolean>;
}

export type SheetRowInput = {
	login: string;
	absent: boolean;
	yesterday: string;
	today: string;
	blockers: string;
};
export type SheetResult = {
	ok: boolean;
	error?: string;
	message?: string;
	tab?: string;
	firstRow?: number;
	lastRow?: number;
	appended?: number;
	cells?: string[];
	warnings?: string[];
	/** The relay's sheet id and the tab's gid, so the screen can open the rows it wrote. */
	spreadsheetId?: string;
	gid?: number;
};
export type SheetJobState =
	| "pending"
	| "working"
	| "done"
	| "failed"
	| "unknown"
	| "superseded"
	| "expired";
export type SheetJob = {
	id: string;
	requestId: string;
	date: string;
	rows: SheetRowInput[];
	by: string;
	state: SheetJobState;
	createdAt: number;
	claimedAt?: number;
	finishedAt?: number;
	result?: SheetResult;
};

export const SHEET_LEASE_MS = 5 * 60_000;
export const SHEET_PENDING_MS = 3 * 86400_000;
export const SHEET_KEEP_MS = 7 * 86400_000;
export const SHEET_ALIVE_MS = 150_000;
export const SHEET_DAILY_MAX = 60;
export const SHEET_QUEUE_NAME = "daily-sheet";
const CELL_MAX = 1000;

const shiftDay = (day: string, delta: number) =>
	new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86400_000).toISOString().slice(0, 10);

/** One cell of the sheet: lines joined with "、", list marks and trailing punctuation dropped. */
export function sheetCell(text: string): string {
	return String(text ?? "")
		.split(/\r?\n/)
		.map((l) =>
			l
				.replace(/\t/g, " ")
				.replace(/^\s*(?:[・•●○*‐－]|-(?=\s)|\d+[)．）]|\d+\.(?=\s))\s*/, "")
				.replace(/[、,。．.\s]+$/, "")
				.trim()
		)
		.filter(Boolean)
		.join("、");
}

/** The sheet's names, in its row order (secret DAILY_SHEET_MEMBERS). Bad entries are dropped. */
export function sheetNames(raw: string | undefined): Map<string, string> {
	const out = new Map<string, string>();
	if (!raw) return out;
	let list: unknown;
	try {
		list = JSON.parse(raw);
	} catch {
		return out;
	}
	if (!Array.isArray(list)) return out;
	for (const m of list) {
		const login = (m as { login?: unknown })?.login;
		const name = (m as { name?: unknown })?.name;
		if (typeof login !== "string" || typeof name !== "string") continue;
		const n = name.trim();
		if (!/^[A-Za-z0-9-]{1,39}$/.test(login) || !n || [...n].length > 40) continue;
		if (!out.has(login.toLowerCase())) out.set(login.toLowerCase(), n);
	}
	return out;
}

/** The relay's result, cut down to the known shape (it is shown on the screen). */
export function parseSheetResult(raw: unknown): SheetResult | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const o = raw as Record<string, unknown>;
	if (typeof o.ok !== "boolean") return null;
	const text = (v: unknown, max: number) =>
		typeof v === "string" ? [...v].slice(0, max).join("") : undefined;
	const num = (v: unknown) =>
		Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) < 1e6
			? (v as number)
			: undefined;
	return {
		ok: o.ok,
		error: o.ok ? undefined : (text(o.error, 40) ?? "failed"),
		message: text(o.message, 300),
		tab: text(o.tab, 60),
		firstRow: num(o.firstRow),
		lastRow: num(o.lastRow),
		appended: num(o.appended),
		cells: Array.isArray(o.cells)
			? o.cells
					.filter((c): c is string => typeof c === "string" && /^[A-L]\d{1,6}$/.test(c))
					.slice(0, 200)
			: undefined,
		warnings: Array.isArray(o.warnings)
			? o.warnings
					.map((w) => text(w, 200))
					.filter((w): w is string => !!w)
					.slice(0, 3)
			: undefined,
		spreadsheetId:
			typeof o.spreadsheetId === "string" && /^[A-Za-z0-9_-]{20,100}$/.test(o.spreadsheetId)
				? o.spreadsheetId
				: undefined,
		gid: Number.isSafeInteger(o.gid) && (o.gid as number) >= 0 ? (o.gid as number) : undefined,
	};
}

export type SheetJobView = {
	id: string;
	date: string;
	state: SheetJobState;
	createdAt: number;
	finishedAt?: number;
	result?: SheetResult;
};
const view = (j: SheetJob): SheetJobView => ({
	id: j.id,
	date: j.date,
	state: j.state,
	createdAt: j.createdAt,
	finishedAt: j.finishedAt,
	result: j.result,
});

/** The requests, kept in one Durable Object's storage (the same rules as the current board). */
export class DailySheetQueue {
	constructor(
		private storage: Storage,
		private now: () => number = Date.now,
		private newId: () => string = () => crypto.randomUUID()
	) {}
	private async ids() {
		return (await this.storage.get<string[]>("sheet-jobs")) ?? [];
	}
	private job(id: string) {
		return this.storage.get<SheetJob>(`sheet-job:${id}`);
	}
	private save(job: SheetJob) {
		return this.storage.put(`sheet-job:${job.id}`, job);
	}
	private async sweep() {
		const now = this.now();
		const keep: string[] = [];
		for (const id of await this.ids()) {
			const j = await this.job(id);
			if (!j) continue;
			if (now - j.createdAt > SHEET_KEEP_MS) {
				await this.storage.delete(`sheet-job:${id}`);
				await this.storage.delete(`sheet-req:${j.requestId}`);
				continue;
			}
			if (j.state === "working" && now - (j.claimedAt ?? 0) > SHEET_LEASE_MS) {
				j.state = "unknown";
				j.finishedAt = now;
				await this.save(j);
			} else if (j.state === "pending" && now - j.createdAt > SHEET_PENDING_MS) {
				j.state = "expired";
				j.finishedAt = now;
				await this.save(j);
			}
			keep.push(id);
		}
		await this.storage.put("sheet-jobs", keep);
		return keep;
	}
	/** One request per requestId; a newer request for the same day replaces one not yet taken. */
	async enqueue(
		requestId: string,
		date: string,
		rows: SheetRowInput[],
		by: string
	): Promise<{ job: SheetJobView } | { error: string }> {
		const prior = await this.storage.get<string>(`sheet-req:${requestId}`);
		if (prior) {
			const j = await this.job(prior);
			if (j) return { job: view(j) };
		}
		const ids = await this.sweep();
		const today = jstDate(this.now());
		const counter = (await this.storage.get<{ day: string; n: number }>("sheet-count")) ?? {
			day: today,
			n: 0,
		};
		if (counter.day !== today) Object.assign(counter, { day: today, n: 0 });
		if (counter.n >= SHEET_DAILY_MAX) return { error: "sheet_daily_limit" };
		for (const id of ids) {
			const j = await this.job(id);
			if (j && j.state === "pending" && j.date === date) {
				j.state = "superseded";
				j.finishedAt = this.now();
				await this.save(j);
			}
		}
		const job: SheetJob = {
			id: this.newId(),
			requestId,
			date,
			rows,
			by,
			state: "pending",
			createdAt: this.now(),
		};
		await this.save(job);
		await this.storage.put(`sheet-req:${requestId}`, job.id);
		await this.storage.put("sheet-jobs", [...ids, job.id]);
		counter.n++;
		await this.storage.put("sheet-count", counter);
		return { job: view(job) };
	}
	async status(q: { id?: string; date?: string }) {
		await this.sweep();
		let job: SheetJob | undefined;
		if (q.id) job = await this.job(q.id);
		else if (q.date)
			for (const id of [...(await this.ids())].reverse()) {
				const j = await this.job(id);
				if (j?.date === q.date) {
					job = j;
					break;
				}
			}
		const seen = (await this.storage.get<number>("sheet-relay-seen")) ?? 0;
		return {
			job: job ? view(job) : null,
			relay: { alive: this.now() - seen < SHEET_ALIVE_MS, seenAt: seen || null },
		};
	}
	async claim(): Promise<SheetJob | null> {
		await this.storage.put("sheet-relay-seen", this.now());
		for (const id of await this.sweep()) {
			const j = await this.job(id);
			if (j?.state !== "pending") continue;
			j.state = "working";
			j.claimedAt = this.now();
			await this.save(j);
			return j;
		}
		return null;
	}
	async finish(id: string, result: SheetResult) {
		await this.sweep();
		const j = await this.job(id);
		if (!j || j.state !== "working") return false;
		j.state = result.ok ? "done" : "failed";
		j.finishedAt = this.now();
		j.result = result;
		await this.save(j);
		return true;
	}
}

export type SheetQueueApi = {
	sheetEnqueue(
		requestId: string,
		date: string,
		rows: SheetRowInput[],
		by: string
	): Promise<{ job: SheetJobView } | { error: string }>;
	sheetStatus(q: { id?: string; date?: string }): Promise<{
		job: SheetJobView | null;
		relay: { alive: boolean; seenAt: number | null };
	}>;
	sheetClaim(): Promise<SheetJob | null>;
	sheetFinish(id: string, result: SheetResult): Promise<boolean>;
};
export interface SheetEnv {
	/** "1" shows the button. Off until the relay on mini is switched to Laminar (docs/SCHOOL-DAILY.md). */
	DAILY_SHEET_ON?: string;
	DAILY_SHEET_RELAY_SECRET?: string;
	DAILY_SHEET_MEMBERS?: string;
	SCHOOL_DAILY_LIVE?: { getByName(name: string): unknown };
}
export const sheetConfigured = (env: SheetEnv) =>
	typeof env.DAILY_SHEET_RELAY_SECRET === "string" &&
	env.DAILY_SHEET_RELAY_SECRET.length >= 32 &&
	sheetNames(env.DAILY_SHEET_MEMBERS).size > 0 &&
	!!env.SCHOOL_DAILY_LIVE;
/** The end screen's button: set up, and switched on (until then a press would wait 3 days for nobody). */
export const sheetButtonOn = (env: SheetEnv) => env.DAILY_SHEET_ON === "1" && sheetConfigured(env);
const queueOf = (env: SheetEnv) =>
	env.SCHOOL_DAILY_LIVE?.getByName(SHEET_QUEUE_NAME) as unknown as SheetQueueApi;

/** Days the screen may put in (today and up to 7 days back). */
export function sheetDateAllowed(date: unknown, now: number) {
	if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
	const today = jstDate(now);
	return date <= today && date >= shiftDay(today, -7);
}

const bad = (code: string, extra: Record<string, string> = {}) =>
	new ValidationError({
		formErrors: [code],
		fieldErrors: extra.login ? { login: [extra.login] } : {},
	});

/** The day's rows from what is saved, in the sheet's order. Members without a name in the sheet are left out. */
export async function sheetRowsOf(ctx: ServiceCtx, date: string, names: Map<string, string>) {
	const members = await dailyMembers(ctx);
	const entries = await drizzle(ctx.db)
		.select()
		.from(schoolDailyEntries)
		.where(
			and(eq(schoolDailyEntries.workspaceId, ctx.workspaceId), eq(schoolDailyEntries.date, date))
		);
	const byId = new Map(entries.map((e) => [e.userId, e]));
	const order = [...names.keys()];
	const rows: SheetRowInput[] = [];
	let skipped = 0;
	for (const m of members) {
		const login = m.userId.startsWith("gh:") ? m.userId.slice(3).toLowerCase() : "";
		if (!login || !names.has(login)) {
			skipped++;
			continue;
		}
		const e = byId.get(m.userId);
		const absent = !!e?.absent;
		const cell = (v: string | undefined) => (absent ? "" : sheetCell(v ?? ""));
		const row = {
			login,
			absent,
			yesterday: cell(e?.yesterday),
			today: cell(e?.today),
			blockers: cell(e?.blockers),
		};
		for (const k of ["yesterday", "today", "blockers"] as const)
			if ([...row[k]].length > CELL_MAX) throw bad("sheet_cell_too_long", { login: m.name });
		rows.push(row);
	}
	rows.sort((a, b) => order.indexOf(a.login) - order.indexOf(b.login));
	return { rows, skipped };
}

/** The end screen's button: leave a request for the day. */
export async function requestSheet(
	ctx: ServiceCtx,
	env: SheetEnv,
	input: Record<string, unknown>,
	now = Date.now()
) {
	if (ctx.role === undefined || ctx.role === "viewer" || !ctx.userId)
		throw new ForbiddenError("Insufficient permissions");
	if (!sheetButtonOn(env)) throw new NotFoundError("The sheet is not set up");
	const requestId = input.requestId;
	if (typeof requestId !== "string" || !/^[A-Za-z0-9-]{8,80}$/.test(requestId))
		throw bad("invalid_request");
	if (!sheetDateAllowed(input.date, now)) throw bad("invalid_date");
	const date = input.date as string;
	const { rows, skipped } = await sheetRowsOf(ctx, date, sheetNames(env.DAILY_SHEET_MEMBERS));
	if (!rows.length) throw bad("no_sheet_rows");
	const r = await queueOf(env).sheetEnqueue(requestId, date, rows, ctx.userId);
	if ("error" in r) throw bad(r.error);
	return { ...r, skipped };
}

export async function sheetStatus(
	ctx: ServiceCtx,
	env: SheetEnv,
	q: { id?: string; date?: string }
) {
	if (ctx.role === undefined) throw new ForbiddenError("Insufficient permissions");
	if (!sheetConfigured(env)) throw new NotFoundError("The sheet is not set up");
	if (q.id !== undefined && !/^[A-Za-z0-9-]{1,80}$/.test(q.id)) throw bad("invalid_query");
	if (q.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(q.date)) throw bad("invalid_query");
	return queueOf(env).sheetStatus(q);
}

export const RELAY_PATH = "/relay/daily-sheet";
function sameSecret(given: string, expected: string) {
	const a = new TextEncoder().encode(given);
	const b = new TextEncoder().encode(expected);
	let diff = a.length ^ b.length;
	for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i];
	return diff === 0;
}
const json = (body: unknown, status = 200) => Response.json(body, { status });

/** The relay's POST: take one request (logins turned into the sheet's names here) or return a result. */
export async function handleSheetRelay(request: Request, env: SheetEnv): Promise<Response> {
	const secret = env.DAILY_SHEET_RELAY_SECRET;
	if (!sheetConfigured(env) || typeof secret !== "string")
		return json({ ok: false, error: "not_found" }, 404);
	if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
	const auth = request.headers.get("authorization") ?? "";
	if (!auth.startsWith("Bearer ") || !sameSecret(auth.slice(7), secret))
		return json({ ok: false, error: "unauthorized" }, 401);
	if (new URL(request.url).search) return json({ ok: false, error: "invalid_query" }, 400);
	const raw = await request.text();
	if (raw.length > 20_000) return json({ ok: false, error: "too_large" }, 413);
	let body: Record<string, unknown>;
	try {
		body = JSON.parse(raw);
	} catch {
		return json({ ok: false, error: "invalid_request" }, 400);
	}
	if (!body || typeof body !== "object" || Array.isArray(body))
		return json({ ok: false, error: "invalid_request" }, 400);
	const queue = queueOf(env);
	if (body.op === "claim" && Object.keys(body).length === 1) {
		const job = await queue.sheetClaim();
		if (!job) return json({ ok: true, job: null });
		const names = sheetNames(env.DAILY_SHEET_MEMBERS);
		return json({
			ok: true,
			job: {
				id: job.id,
				date: job.date,
				rows: job.rows
					.filter((r) => names.has(r.login))
					.map((r) => ({
						name: names.get(r.login),
						absent: r.absent,
						yesterday: r.yesterday,
						today: r.today,
						blockers: r.blockers,
					})),
			},
		});
	}
	if (
		body.op === "finish" &&
		typeof body.id === "string" &&
		body.id.length <= 80 &&
		Object.keys(body).every((k) => ["op", "id", "result"].includes(k))
	) {
		const result = parseSheetResult(body.result);
		if (!result) return json({ ok: false, error: "invalid_request" }, 400);
		return json({ ok: true, accepted: await queue.sheetFinish(body.id, result) });
	}
	return json({ ok: false, error: "invalid_request" }, 400);
}
