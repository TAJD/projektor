import { drizzle, schema } from "@projektor/db";
import { type AnyColumn, and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { ISSUE_REF_PATTERN } from "../schemas/common";
import {
	assertProjectAccess,
	effectiveProjectRole,
	isWorkspaceAdmin,
	visibleProjectPredicate,
} from "./access";
import { NotFoundError } from "./errors";
import { resolveProjectIdParam } from "./projects";
import { inChunks } from "./sql";
import type { ServiceCtx } from "./types";

export { ISSUE_REF_PATTERN };

/**
 * PROJ-1099: a workspace-scope term that SQLite will not pick an index for.
 *
 * `issues` has several indexes that lead with `workspace_id`. With no `sqlite_stat1` rows
 * (the migrations' `PRAGMA optimize` runs on empty tables), SQLite guesses an equality on
 * any indexed column is selective, picks a `workspace_id` index, and walks every issue in
 * the workspace: about two rows read per issue, on every ref lookup. The unary `+` keeps
 * the filter (the security invariant: every query is scoped by workspace) but takes it
 * out of index selection, so the planner uses the selective index the query was written
 * for. `ANALYZE` is not a substitute: it fixes some plans and makes others worse.
 */
export function workspaceScopeNoIndex(column: AnyColumn | SQL, workspaceId: string): SQL {
	return sql`+${column} = ${workspaceId}`;
}

/**
 * PROJ-1099: WHERE terms for "issues numbered `number` in project `key`, in this
 * workspace". Use with `issues INNER JOIN projects`. The project is found through
 * `idx_projects_ws_key`, then the issue through the `(project_id, number)` unique index,
 * whatever the table statistics say.
 */
export function issueRefConditions(ctx: ServiceCtx, key: string, numberTerm: SQL): SQL[] {
	return [
		eq(schema.projects.workspaceId, ctx.workspaceId),
		eq(schema.projects.key, key),
		numberTerm,
		workspaceScopeNoIndex(schema.issues.workspaceId, ctx.workspaceId),
	];
}

/**
 * Accept either identifier wherever an issue id is taken: a UUID passes straight through
 * (no query), a ref like "PROJ-42" is looked up.
 *
 * PROJ-438: only `GET /api/issues/:id` understood a ref, so a browser landing on
 * /projects/KEY/N/… had to resolve the UUID and only then ask for that issue's comments
 * and links — a full round trip of dead time on the critical path, per sub-resource.
 * PROJ-959: the MCP tools (add_comment, claim_issue, claim_files, …) had the same gap, which
 * agents hit as "Issue not found" after passing a ref. Services now resolve at their entry
 * point, so REST and MCP behave identically.
 *
 * This resolves within `ctx.workspaceId` only, and answers "not found" for a ref that
 * doesn't, so it can't be used to probe for issues in another workspace.
 *
 * It does NOT check project visibility, and a ref — unlike a UUID — is enumerable
 * (PROJ-1, PROJ-2, …). Use it ONLY where the returned id goes straight into code that
 * enforces visibility itself and answers a hidden issue exactly as it answers an unknown
 * one (PROJ-311): the comments service, issue links, and the issue services (issues.ts and
 * the files split from it). Everywhere else use {@link resolveVisibleIssueIdParam}, which
 * applies the visibility rule itself.
 */
export async function resolveIssueIdParam(
	ctx: ServiceCtx,
	param: string,
	notFoundMessage = "Issue not found"
): Promise<string> {
	const m = param.match(ISSUE_REF_PATTERN);
	if (!m) return param;

	const orm = drizzle(ctx.db, { schema });
	const row = await orm
		.select({ id: schema.issues.id })
		.from(schema.issues)
		.innerJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
		.where(and(...issueRefConditions(ctx, m[1], eq(schema.issues.number, parseInt(m[2], 10)))))
		.get();
	if (!row) throw new NotFoundError(notFoundMessage);
	return row.id;
}

/**
 * Like {@link resolveIssueIdParam}, but a ref only resolves to an issue in a project the
 * caller can see (owner/admin see all; everyone else needs a group grant — PROJ-311). A
 * ref to a hidden issue throws the SAME `NotFoundError` as a ref to no issue at all, so the
 * resolution can't be used to count which issues exist in projects the caller was never
 * granted, nor to learn a hidden issue's UUID.
 *
 * A UUID gets the same check (PROJ-976): it must be in this workspace and in a project the
 * caller can see, else the same `NotFoundError`.
 */
export async function resolveVisibleIssueIdParam(
	ctx: ServiceCtx,
	param: string,
	notFoundMessage = "Issue not found"
): Promise<string> {
	const m = param.match(ISSUE_REF_PATTERN);
	if (!m) {
		const orm = drizzle(ctx.db, { schema });
		const found = await orm
			.select({ id: schema.issues.id })
			.from(schema.issues)
			.where(
				and(
					eq(schema.issues.id, param),
					eq(schema.issues.workspaceId, ctx.workspaceId),
					visibleProjectPredicate(ctx, schema.issues.projectId)
				)
			)
			.get();
		if (!found) throw new NotFoundError(notFoundMessage);
		return found.id;
	}

	const orm = drizzle(ctx.db, { schema });
	const row = await orm
		.select({ id: schema.issues.id, projectId: schema.issues.projectId })
		.from(schema.issues)
		.innerJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
		.where(and(...issueRefConditions(ctx, m[1], eq(schema.issues.number, parseInt(m[2], 10)))))
		.get();
	if (!row) throw new NotFoundError(notFoundMessage);
	if (!isWorkspaceAdmin(ctx.role) && (await effectiveProjectRole(ctx, row.projectId)) === null) {
		throw new NotFoundError(notFoundMessage);
	}
	return row.id;
}

/**
 * {@link resolveVisibleIssueIdParam} as a query to run beside, or nest in, the reads that
 * need the id. No row means unknown or hidden, which callers must answer identically.
 */
export function visibleIssueQuery(
	ctx: ServiceCtx,
	orm: DrizzleD1Database<typeof schema>,
	param: string
) {
	const m = param.match(ISSUE_REF_PATTERN);
	const named = m
		? issueRefConditions(ctx, m[1], eq(schema.issues.number, parseInt(m[2], 10)))
		: [
				eq(schema.issues.id, param),
				workspaceScopeNoIndex(schema.issues.workspaceId, ctx.workspaceId),
			];
	return orm
		.select({ id: schema.issues.id })
		.from(schema.issues)
		.innerJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
		.where(and(...named, visibleProjectPredicate(ctx, schema.issues.projectId)));
}

/**
 * {@link resolveVisibleIssueIdParam} for an optional *filter or link* value, with one
 * difference: a ref or UUID that doesn't resolve (unknown OR hidden) returns an
 * `unresolved:`-prefixed value instead of throwing.
 *
 * That value can never equal an issue UUID, so a filter on it matches nothing (an empty
 * list), and a caller that goes on to look the issue up (register_agent) still gets its own
 * "Issue not found". Unknown and hidden ids therefore answer identically — a list call
 * can't tell "no such issue" from "no results".
 */
export async function resolveOptionalIssueId(
	ctx: ServiceCtx,
	param: string | undefined
): Promise<string | undefined> {
	if (param === undefined) return undefined;
	try {
		return await resolveVisibleIssueIdParam(ctx, param);
	} catch (e) {
		if (e instanceof NotFoundError) return `unresolved:${param}`;
		throw e;
	}
}

/**
 * Resolve a batch (e.g. move_issues_to_sprint's `issueIds`, up to 500), preserving order.
 * UUIDs cost nothing. Refs are grouped by project key and looked up as `number IN (…)` per
 * key (inChunks keeps each query under D1's parameter cap), and only resolve to issues in
 * projects the caller can see. PROJ-1100: one query per key, not ORed (key, number) pairs:
 * SQLite answered the OR form by walking every issue in the workspace or the project.
 *
 * Any ref that doesn't resolve fails the whole batch as "Issue not found: <the ref as the
 * caller wrote it>". Unknown and hidden refs are indistinguishable, and the error never
 * names a UUID.
 */
export async function resolveIssueIdsParam(ctx: ServiceCtx, params: string[]): Promise<string[]> {
	const ids = await resolveIssueIdsIfFound(ctx, params);
	return params.map((p, i) => {
		const id = ids[i];
		if (!id) throw new NotFoundError(`Issue not found: ${p}`);
		return id;
	});
}

export async function resolveIssueIdsIfFound(
	ctx: ServiceCtx,
	params: string[]
): Promise<Array<string | undefined>> {
	const pairs = new Map<string, { key: string; number: number }>();
	for (const p of params) {
		const m = p.match(ISSUE_REF_PATTERN);
		if (!m) continue;
		const number = parseInt(m[2], 10);
		pairs.set(`${m[1]}-${number}`, { key: m[1], number });
	}
	if (pairs.size === 0) return params;

	const orm = drizzle(ctx.db, { schema });
	const visible = visibleProjectPredicate(ctx, schema.issues.projectId);
	const numbersByKey = new Map<string, number[]>();
	for (const { key, number } of pairs.values()) {
		const list = numbersByKey.get(key);
		if (list) list.push(number);
		else numbersByKey.set(key, [number]);
	}
	const resolved = new Map<string, string>();
	for (const [key, numbers] of numbersByKey) {
		const rows = await inChunks(numbers, (chunk) =>
			orm
				.select({ id: schema.issues.id, number: schema.issues.number })
				.from(schema.issues)
				.innerJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
				.where(and(...issueRefConditions(ctx, key, inArray(schema.issues.number, chunk)), visible))
		);
		for (const row of rows) resolved.set(`${key}-${row.number}`, row.id);
	}

	return params.map((p) => {
		const m = p.match(ISSUE_REF_PATTERN);
		if (!m) return p;
		// Look up through the same normalised key the map was built with, so "PROJ-007" and
		// "PROJ-7" are the same issue.
		return resolved.get(`${m[1]}-${parseInt(m[2], 10)}`);
	});
}

/**
 * Edit access to an issue's project; returns that project's id. Owner/admin pass it for any
 * issue in the workspace, so a caller that has already resolved the id may skip it for them.
 */
export async function assertIssueEditAccess(ctx: ServiceCtx, issueId: string): Promise<string> {
	const issue = await drizzle(ctx.db, { schema })
		.select({ projectId: schema.issues.projectId })
		.from(schema.issues)
		.where(and(eq(schema.issues.id, issueId), eq(schema.issues.workspaceId, ctx.workspaceId)))
		.get();
	if (!issue) throw new NotFoundError("Issue not found");
	await assertProjectAccess(ctx, issue.projectId, "edit", {
		projectLoadedFromWorkspaceRow: true,
		notFoundMessage: "Issue not found",
	});
	return issue.projectId;
}

/**
 * Canonical agent-message channel: "issue:<uuid>" for an issue ref or UUID (prefixed or
 * bare), "project:<uuid>" for a project key or UUID, "workspace" when nothing names one.
 *
 * A hidden or unknown issue/project is NotFound. `lenient` (the read path) returns a scope
 * no row can have instead, so the listing is empty.
 */
export async function resolveMessageScope(
	ctx: ServiceCtx,
	input: Readonly<{ scope?: string; projectId?: string }>,
	opts: Readonly<{ lenient?: boolean }> = {}
): Promise<string> {
	const scope = input.scope ?? (input.projectId === undefined ? "workspace" : "project");
	if (scope === "workspace") return scope;

	let projectTarget: string | undefined;
	if (scope === "project") projectTarget = input.projectId;
	else if (scope.startsWith("project:")) projectTarget = scope.slice("project:".length);
	if (projectTarget !== undefined) {
		try {
			const projectId = await resolveProjectIdParam(ctx, projectTarget);
			await assertProjectAccess(ctx, projectId, "read", { notFoundMessage: "Project not found" });
			return `project:${projectId}`;
		} catch (e) {
			if (opts.lenient && e instanceof NotFoundError) return `project:unresolved:${projectTarget}`;
			throw e;
		}
	}

	const target = scope.startsWith("issue:") ? scope.slice("issue:".length) : scope;
	if (opts.lenient) {
		const resolved = await resolveOptionalIssueId(ctx, target);
		return `issue:${resolved}`;
	}
	return `issue:${await resolveVisibleIssueIdParam(ctx, target)}`;
}
