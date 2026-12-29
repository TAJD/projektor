import * as cache from "./cache";
import { ForbiddenError } from "./errors";
import type { ServiceCtx } from "./types";

// Free-plan limits, grounded in Cloudflare's own pricing/limits pages as of
// December 2026. These are static reference data, not measured usage — keep
// them next to the code that reports them so a docs change has one place to land.
export const LIMITS_AS_OF = "2026-12-02";

export const LIMITS_SOURCES: Record<string, string> = {
	workers: "https://developers.cloudflare.com/workers/platform/pricing/",
	d1: "https://developers.cloudflare.com/d1/platform/pricing/",
	kv: "https://developers.cloudflare.com/kv/platform/pricing/",
	r2: "https://developers.cloudflare.com/r2/pricing/",
	"durable-objects": "https://developers.cloudflare.com/durable-objects/platform/pricing/",
	access: "https://www.cloudflare.com/en-ca/products/access/",
};

export interface LimitEntry {
	label: string;
	value: string;
}

export interface D1Usage {
	tables: Array<{ name: string; rows: number }>;
	totalRows: number;
	/** Database file size in bytes. Always null in practice: D1's supported
	 * PRAGMA list is schema-only (table_list, table_info, foreign_keys, …) —
	 * page_count/page_size are not exposed — so the attempt below is kept
	 * only in case D1 ever opens it up. Callers must treat null as unknown,
	 * never as zero. */
	sizeBytes: number | null;
}

export interface KvUsage {
	keys: number;
	/** True when the namespace holds more keys than the single capped list. */
	truncated: boolean;
}

export interface R2Usage {
	objects: number;
	totalBytes: number;
	/** True when the bucket holds more objects than the single capped list. */
	truncated: boolean;
}

export interface ResourceLimitsResource {
	id: string;
	name: string;
	binding: string | null;
	/** Measured usage, or null when the Worker cannot measure this resource. */
	usage: D1Usage | KvUsage | R2Usage | null;
	/** Why usage is null, when it is. */
	usageNote: string | null;
	limits: LimitEntry[];
}

export interface ResourceLimitsResult {
	generatedAt: number;
	limitsAsOf: string;
	limitsSources: Record<string, string>;
	resources: ResourceLimitsResource[];
}

// FTS shadow tables (issues_fts_data, wiki_fts_idx, …) are storage internals of
// the issues_fts / wiki_fts virtual tables — counting them separately would
// double-count the same content, so only the virtual tables are reported.
const FTS_SHADOW_SUFFIXES = [
	"_fts_content",
	"_fts_data",
	"_fts_docsize",
	"_fts_idx",
	"_fts_config",
];

function isReportableTable(name: string): boolean {
	if (!/^[a-z][a-z0-9_]*$/.test(name)) return false;
	if (name.startsWith("sqlite_") || name.startsWith("_")) return false;
	return !FTS_SHADOW_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

async function d1Usage(ctx: ServiceCtx): Promise<D1Usage> {
	const { results } = await ctx.db
		.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
		.all<{ name: string }>();
	const tables = (results ?? []).map((r) => r.name).filter(isReportableTable);
	// D1 rejects a UNION ALL with more than 5 terms ("too many terms in compound
	// SELECT"), so count in 5-table chunks — 8 count queries for ~40 tables, far
	// under the 50-query invocation cap.
	const rows: Array<{ name: string; rows: number }> = [];
	for (let at = 0; at < tables.length; at += 5) {
		const chunk = tables.slice(at, at + 5);
		const counted =
			(
				await ctx.db
					.prepare(
						chunk
							.map((t) => `SELECT '${t}' AS name, COUNT(*) AS rows FROM "${t}"`)
							.join(" UNION ALL ")
					)
					.all<{ name: string; rows: number }>()
			).results ?? [];
		for (const c of counted) rows.push({ name: c.name, rows: Number(c.rows) });
	}
	// D1 may not expose storage pragmas; a missing size is reported as unknown,
	// not as zero. (It never exposes them today: the supported PRAGMA list at
	// developers.cloudflare.com/d1/sql-api/sql-statements/ is schema-only —
	// table_list, table_info, foreign_keys, quick_check, optimize — with
	// page_count/page_size disabled. The attempt is kept in case that changes.)
	let sizeBytes: number | null = null;
	try {
		const pageCount = await ctx.db.prepare("PRAGMA page_count").first<{ page_count: number }>();
		const pageSize = await ctx.db.prepare("PRAGMA page_size").first<{ page_size: number }>();
		if (
			pageCount &&
			typeof pageCount.page_count === "number" &&
			pageSize &&
			typeof pageSize.page_size === "number"
		) {
			sizeBytes = pageCount.page_count * pageSize.page_size;
		}
	} catch {
		sizeBytes = null;
	}
	return { tables: rows, totalRows: rows.reduce((sum, t) => sum + t.rows, 0), sizeBytes };
}

async function kvUsage(ctx: ServiceCtx): Promise<KvUsage | null> {
	if (!ctx.kv) return null;
	// One capped list call: a full key scan would burn the 1,000/day free list
	// quota, so the count is exact up to the cap and flagged beyond it.
	const page = await ctx.kv.list({ limit: 1000 });
	return { keys: page.keys.length, truncated: !page.list_complete };
}

async function r2Usage(ctx: ServiceCtx): Promise<R2Usage | null> {
	if (!ctx.r2) return null;
	// One capped list call (ListObjects is a Class A operation); sizes ride
	// along with the listing, so no per-object reads are needed.
	const page = await ctx.r2.list({ limit: 1000 });
	return {
		objects: page.objects.length,
		totalBytes: page.objects.reduce((sum, o) => sum + (o.size ?? 0), 0),
		truncated: page.truncated,
	};
}

/**
 * Current usage of the Cloudflare resources this deployment uses, next to each
 * resource's Free-plan limit. Usage is measured live where the Worker can see
 * it (D1 row counts, KV key counts, R2 object counts + bytes); anything the
 * Worker cannot see — request/CPU counters, the OAuth KV namespace (not bound
 * to the Worker), Access seats — is reported as unmeasurable rather than
 * guessed. No per-request counting: a KV write per request would burn the
 * 1,000/day free write quota. No Cloudflare management API calls: no token.
 */
export const USAGE_CACHE_KEY = "resource-limits:usage:v1";
export const USAGE_CACHE_TTL_SECONDS = 6 * 60 * 60;

interface MeasuredUsage {
	measuredAt: number;
	d1: D1Usage;
	kv: KvUsage | null;
	r2: R2Usage | null;
}

async function measuredUsage(ctx: ServiceCtx): Promise<MeasuredUsage> {
	const cached = ctx.kv ? await cache.get<MeasuredUsage>(ctx.kv, USAGE_CACHE_KEY) : null;
	if (cached) return cached;
	const [d1, kv, r2] = await Promise.all([d1Usage(ctx), kvUsage(ctx), r2Usage(ctx)]);
	const fresh = { measuredAt: Math.floor(Date.now() / 1000), d1, kv, r2 };
	if (ctx.kv) await cache.set(ctx.kv, USAGE_CACHE_KEY, fresh, USAGE_CACHE_TTL_SECONDS);
	return fresh;
}

export async function getResourceLimits(ctx: ServiceCtx): Promise<ResourceLimitsResult> {
	if (!(await ctx.config?.isDeploymentAdmin?.())) {
		throw new ForbiddenError(
			"Resource usage covers the whole deployment, so only deployment administrators can see it"
		);
	}
	const { measuredAt, d1, kv, r2 } = await measuredUsage(ctx);
	return {
		generatedAt: measuredAt,
		limitsAsOf: LIMITS_AS_OF,
		limitsSources: LIMITS_SOURCES,
		resources: [
			{
				id: "workers",
				name: "Workers — projektor",
				binding: null,
				usage: null,
				usageNote:
					"Request and CPU usage are not visible from inside the Worker — Cloudflare reports them in the dashboard, not to the Worker.",
				limits: [
					{ label: "Requests", value: "100,000 / day" },
					{ label: "CPU time", value: "10 ms per invocation" },
					{ label: "Burst rate", value: "1,000 requests / min" },
					{ label: "Memory", value: "128 MB" },
				],
			},
			{
				id: "d1",
				name: "D1 — projektor",
				binding: "DB",
				usage: d1,
				// The row counts above are measured live, but the database size
				// is not: D1 does not expose storage pragmas from inside the
				// Worker. Say so on the card instead of letting the limit
				// figures read as if a size had been measured.
				usageNote:
					d1.sizeBytes === null
						? "Database size is not visible from inside the Worker — D1 only exposes schema PRAGMAs, not storage size. The row counts above are measured."
						: null,
				limits: [
					{ label: "Rows read", value: "5,000,000 / day" },
					{ label: "Rows written", value: "100,000 / day" },
					{ label: "Storage", value: "5 GB total (account)" },
					{ label: "Database size", value: "500 MB" },
					{ label: "Databases", value: "10 per account" },
					{ label: "Queries per Worker invocation", value: "50" },
				],
			},
			{
				id: "kv",
				name: "Workers KV — projektor",
				binding: "KV",
				usage: kv,
				usageNote: null,
				limits: [
					{ label: "Keys read", value: "100,000 / day" },
					{ label: "Keys written", value: "1,000 / day" },
					{ label: "Keys deleted", value: "1,000 / day" },
					{ label: "List requests", value: "1,000 / day" },
					{ label: "Stored data", value: "1 GB" },
					{ label: "Namespaces", value: "1,000 per account" },
					{ label: "Max value size", value: "25 MiB" },
				],
			},
			{
				id: "kv-oauth",
				name: "Workers KV — projektor-oauth",
				binding: "OAUTH_KV",
				usage: null,
				usageNote:
					"Usage is not visible from inside the Worker — this namespace holds OAuth grants and tokens and is not bound to it.",
				limits: [
					{ label: "Keys read", value: "100,000 / day" },
					{ label: "Keys written", value: "1,000 / day" },
					{ label: "Keys deleted", value: "1,000 / day" },
					{ label: "List requests", value: "1,000 / day" },
					{ label: "Stored data", value: "1 GB" },
				],
			},
			{
				id: "r2",
				name: "R2 — projektor-files",
				binding: "R2",
				usage: r2,
				usageNote: null,
				limits: [
					{ label: "Storage", value: "10 GB-month / month" },
					{ label: "Class A operations", value: "1,000,000 / month" },
					{ label: "Class B operations", value: "10,000,000 / month" },
					{ label: "Egress", value: "Free" },
				],
			},
			{
				id: "durable-objects",
				name: "Durable Objects — RATE_LIMITER",
				binding: "RATE_LIMITER",
				usage: null,
				usageNote:
					"Request and duration usage are not visible from inside the Worker — Cloudflare reports them in the dashboard, not to the Worker.",
				limits: [
					{ label: "Requests", value: "100,000 / day" },
					{ label: "Duration", value: "13,000 GB-s / day" },
					{ label: "SQLite rows read", value: "5,000,000 / day" },
					{ label: "SQLite rows written", value: "100,000 / day" },
					{ label: "SQL stored data", value: "5 GB total" },
				],
			},
			{
				id: "access",
				name: "Cloudflare Access — projektor",
				binding: null,
				usage: null,
				usageNote:
					"Seat usage is not visible from inside the Worker — Cloudflare reports it in the Zero Trust dashboard, not to the Worker.",
				limits: [{ label: "Users", value: "50" }],
			},
		],
	};
}
