import { drizzle, schema } from "@projektor/db";
import { parseRank, ranksBetween } from "@projektor/types";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import { settledValue } from "../lib/settled";
import { CreateIssueSchema, CreateIssuesSchema } from "../schemas/issues";
import {
	canWriteProject,
	effectiveProjectRole,
	isWorkspaceAdmin,
	requireProjectInWorkspace,
	requireWorkspaceMembers,
} from "./access";
import { type ActionAttribution, resolveActionAttribution } from "./attribution";
import { buildAddCommentInsertStatement } from "./comments";
import { buildCustomFieldUpsertStatements, validateCustomFields } from "./custom-fields";
import { dorColumns } from "./definition-of-ready";
import {
	ConflictError,
	ForbiddenError,
	NotFoundError,
	toItemError,
	ValidationError,
} from "./errors";
import { isExternallyVerifiableEvidence } from "./evidence-classification";
import { buildTouchAgentHeartbeatStatement, readAgentWorkFlags } from "./issue-leases";
import { createLink, type ProjectRoleCache, prepareNewIssueLinks } from "./issue-links";
import { resolveIssueIdParam } from "./issue-ref";
import {
	buildCompletedAtTransition,
	buildFlowTimestampTransitions,
	buildReviewTransitions,
	completionReportCommentBody,
	isAgentCredential,
	isDoneState,
	isOpenPastBacklog,
} from "./issue-status";
import {
	buildActivityInsertStatement,
	buildAssigneeSetStatements,
	buildFtsInsertStatements,
	type ExistingIssue,
	normalizeAssigneeIds,
	now,
	resolveTypeId,
	runIssueWriteBatch,
	type SetValues,
	toD1Statement,
	validateParent,
	validateSprintForProject,
} from "./issue-writes";
import { buildIssueTagStatements, loadTagsByIssue, tagFields } from "./project-tags";
import { resolveProjectIdParam } from "./projects";
import {
	isRankRace,
	RANK_WRITE_ATTEMPTS,
	rankBackoff,
	readTopRank,
	topBucketGuard,
} from "./rank-rebalance";
import { broadcastWorkspaceEvent } from "./realtime";
import { resolveStatus } from "./task-statuses";
import type { ServiceCtx } from "./types";

type CreateIssueData = z.infer<typeof CreateIssueSchema>;

// PROJ-870: build (without executing) the single INSERT that creates the issue row.
// status_category is bound directly from the category resolveStatus already read (no
// separate post-insert UPDATE re-looking it up), and RETURNING number hands back the
// atomically-allocated number without a follow-up SELECT. Kept as a raw ctx.db.prepare
// (like the pre-PROJ-870 version) since the number subquery isn't expressible through
// drizzle's insert builder.
function buildInsertIssueStatement(
	ctx: ServiceCtx,
	params: Readonly<{
		id: string;
		projectId: string;
		title: string;
		resolvedBody: string;
		resolvedStatusKey: string;
		resolvedStatusId: string | null;
		resolvedStatusCategory: string | null;
		priority: CreateIssueData["priority"];
		assigneeId: string | null;
		sprintId: string | null;
		parentId: string | null;
		resolvedTypeId: string | null;
		// PROJ-921: set when the issue is created straight into a ready status.
		readyAt: number | null;
		rank: string;
		now: number;
		attribution: ActionAttribution;
	}>
): D1PreparedStatement {
	// Atomic number allocation: the subquery for MAX(number) and the INSERT run as
	// a single SQLite statement, eliminating the read-then-write race that existed
	// when they were two separate operations. The UNIQUE index on (project_id, number)
	// is a hard safety net — see migration 0002_issue_number_unique.sql.
	return ctx.db
		.prepare(
			`INSERT INTO issues
			   (id, workspace_id, project_id, number, title, body, status, status_id,
			    status_category, priority, assignee_id, sprint_id, parent_id, type_id,
			    created_by_id, author_kind, agent_name, created_at, updated_at, dor_ready, dor_missing, ready_at,
			    rank)
			 VALUES
			   (?, ?, ?, (SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = ?),
			    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 RETURNING number`
		)
		.bind(
			params.id,
			ctx.workspaceId,
			params.projectId,
			params.projectId,
			params.title,
			params.resolvedBody,
			params.resolvedStatusKey,
			params.resolvedStatusId ?? null,
			params.resolvedStatusCategory ?? "",
			params.priority ?? "none",
			params.assigneeId ?? null,
			params.sprintId ?? null,
			params.parentId ?? null,
			params.resolvedTypeId,
			ctx.userId,
			// PROJ-396: stamped from the authenticated principal type, not a caller-supplied
			// field — see ServiceCtx.authKind and the issueComments.authorKind precedent (PROJ-328).
			params.attribution.authorKind,
			params.attribution.agentName,
			params.now,
			params.now,
			...dorColumns(params.resolvedBody),
			params.readyAt,
			params.rank
		);
}

async function resolveCreateIssueDeps(ctx: ServiceCtx, data: CreateIssueData, projectId: string) {
	const [parentCheck, typeRead, statusRead, cfRead] = await Promise.allSettled([
		data.parentId ? validateParent(ctx, data.parentId, null) : undefined,
		resolveTypeId(ctx, data.typeId),
		resolveStatus(ctx, data.statusId, data.status),
		data.customFields
			? validateCustomFields(ctx.db, ctx.workspaceId, { projectId }, data.customFields)
			: { writes: [], clears: [] },
	]);
	settledValue(parentCheck);
	const resolvedTypeId = settledValue(typeRead);
	const {
		id: resolvedStatusId,
		key: resolvedStatusKey,
		category: resolvedStatusCategory,
		isReviewStep: resolvedIsReviewStep,
	} = settledValue(statusRead);
	const { writes: cfWrites } = settledValue(cfRead);

	return {
		resolvedTypeId,
		resolvedStatusId,
		resolvedStatusKey,
		resolvedStatusCategory,
		resolvedIsReviewStep,
		cfWrites,
	};
}

async function resolveTypeNameParam(
	ctx: ServiceCtx,
	type: string | undefined,
	typeId: string | null | undefined
): Promise<string | null | undefined> {
	if (type === undefined) return typeId;
	const orm = drizzle(ctx.db, { schema });
	const types = await orm
		.select({ id: schema.taskTypes.id, key: schema.taskTypes.key, name: schema.taskTypes.name })
		.from(schema.taskTypes)
		.where(eq(schema.taskTypes.workspaceId, ctx.workspaceId));
	const wanted = type.trim().toLowerCase();
	const match =
		types.find((t) => t.key.toLowerCase() === wanted) ??
		types.find((t) => t.name.toLowerCase() === wanted);
	if (!match) {
		const valid = types.map((t) => t.key).sort();
		throw new ValidationError({
			formErrors: [],
			fieldErrors: { type: [`Unknown type "${type}". Valid: ${valid.join(", ")}`] },
		});
	}
	if (typeId && typeId !== match.id) {
		throw new ValidationError({
			formErrors: [],
			fieldErrors: { type: [`type "${type}" conflicts with typeId; pass only one`] },
		});
	}
	return match.id;
}

export async function createIssue(ctx: ServiceCtx, raw: unknown) {
	const prepared = await prepareCreateIssue(ctx, raw);
	const { results, ranks } = await writeAtTop(ctx, 1, ([rank]) => prepared.statements(rank));
	return { ...(await prepared.finish(insertedNumber(results[0]))), rank: ranks[0] };
}

export async function createIssues(ctx: ServiceCtx, raw: unknown) {
	const parsed = CreateIssuesSchema.safeParse(raw);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const projectId = await resolveProjectIdParam(ctx, parsed.data.projectId);
	await requireProjectWrite(ctx, projectId);
	const project = await drizzle(ctx.db, { schema })
		.select({ key: schema.projects.key })
		.from(schema.projects)
		.where(and(eq(schema.projects.id, projectId), eq(schema.projects.workspaceId, ctx.workspaceId)))
		.get();
	if (!project) throw new NotFoundError("Project not found");

	const roles: ProjectRoleCache = new Map();
	const prepared = await Promise.all(
		parsed.data.items.map((item) =>
			prepareCreateIssue(ctx, { ...item, projectId }, projectId, roles).then(
				(ok) => ({ ok }),
				(e) => ({ error: toItemError(e) })
			)
		)
	);
	// Later items land higher, as if each were created at the top after the one before.
	const okCount = prepared.filter((p) => "ok" in p).length;
	let insertAt: number[] = [];
	let rankOf: string[] = [];
	const written =
		okCount === 0
			? []
			: (
					await writeAtTop(ctx, okCount, (ranks) => {
						const statements: D1PreparedStatement[] = [];
						let k = 0;
						rankOf = [];
						insertAt = prepared.map((p, i) => {
							if (!("ok" in p)) return -1;
							const at = statements.length;
							rankOf[i] = ranks[okCount - 1 - k++];
							statements.push(...p.ok.statements(rankOf[i]));
							return at;
						});
						return statements;
					})
				).results;
	const results = await Promise.all(
		prepared.map(async (p, i) => {
			if (!("ok" in p)) return p;
			const created = await p.ok.finish(insertedNumber(written[insertAt[i]]));
			return { ref: `${project.key}-${created.number}`, ...created, rank: rankOf[i] };
		})
	);
	return { results };
}

function insertedNumber(result: D1Result | undefined): number | undefined {
	return (result?.results as Array<{ number: number }> | undefined)?.[0]?.number;
}

type CreatedIssue = {
	id: string;
	number: number | undefined;
	commentId?: string;
	linkIds?: string[];
	needsAudit?: boolean;
	followUp?: { id: string; ref: string };
	followUpError?: string;
};

async function prepareCreateIssue(
	ctx: ServiceCtx,
	raw: unknown,
	checkedProjectId?: string,
	roles?: ProjectRoleCache
): Promise<{
	statements: (rank: string) => D1PreparedStatement[];
	finish: (number: number | undefined) => Promise<CreatedIssue>;
}> {
	const result = CreateIssueSchema.safeParse(raw);
	if (!result.success) throw new ValidationError(result.error.flatten());
	const projectId = await resolveProjectIdParam(ctx, result.data.projectId);
	const parentId = result.data.parentId
		? await resolveIssueIdParam(ctx, result.data.parentId)
		: result.data.parentId;
	const typeId = await resolveTypeNameParam(ctx, result.data.type, result.data.typeId);
	const data = { ...result.data, projectId, parentId, typeId };
	const { title, body, priority, labels, agentSessionId, completionReport, comment } = data;
	// Multiple assignees (Dec 2026): assigneeIds governs when present; a lone
	// assigneeId is a one-element set. issues.assignee_id stores the first.
	const assigneeIds = normalizeAssigneeIds(data);

	if (projectId !== checkedProjectId) await requireProjectWrite(ctx, projectId);

	// PROJ-785: every assignee must be a member of this workspace — otherwise we'd
	// persist a dangling or wrong-workspace user reference. One chunked query for
	// the whole set (see requireWorkspaceMembers).
	if (assigneeIds && assigneeIds.length > 0) {
		await requireWorkspaceMembers(
			ctx,
			assigneeIds,
			data.assigneeIds !== undefined ? "assigneeIds" : "assigneeId"
		);
	}

	// A sprint must belong to the issue's project — a sprint from another project
	// would silently file the issue under the wrong plan.
	if (data.sprintId) {
		await validateSprintForProject(ctx, data.sprintId, projectId);
	}

	const {
		resolvedTypeId,
		resolvedStatusId,
		resolvedStatusKey,
		resolvedStatusCategory,
		resolvedIsReviewStep,
		cfWrites,
	} = await resolveCreateIssueDeps(ctx, data, projectId);

	const id = crypto.randomUUID();
	const nowTs = now();
	const resolvedBody = body ?? "";
	const readyAt = isOpenPastBacklog(resolvedStatusKey, resolvedStatusCategory) ? nowTs : null;
	const enteringDone = isDoneState(resolvedStatusCategory, resolvedStatusKey);
	const reporting = resolvedIsReviewStep || enteringDone;
	if (completionReport && !reporting) {
		throw new ValidationError({
			formErrors: [],
			fieldErrors: {
				completionReport: ["completionReport only applies when creating in in_review or done"],
			},
		});
	}
	if (agentSessionId && reporting && !completionReport) {
		throw new ValidationError({
			formErrors: [],
			fieldErrors: {
				completionReport: [
					"A create with agentSessionId into in_review or done requires completionReport (summary and verification)",
				],
			},
		});
	}

	const [linkPlan, agentWork, attribution] = await Promise.all([
		data.links ? prepareNewIssueLinks(ctx, id, data.links, roles) : undefined,
		agentSessionId && reporting ? readAgentWorkFlags(ctx, id, agentSessionId) : undefined,
		resolveActionAttribution(ctx, agentSessionId),
	]);

	const blank: ExistingIssue = {
		id,
		parentId: parentId ?? null,
		typeId: resolvedTypeId,
		title,
		body: resolvedBody,
		status: "",
		statusCategory: null,
		readyAt,
		claimedAt: null,
		doneAt: null,
		completionReportAt: null,
		inReviewAt: null,
		reviewBounceCount: 0,
		statusIsReviewStep: false,
	};
	const category = resolvedStatusCategory ?? undefined;
	const stamps: SetValues = {
		...buildCompletedAtTransition(blank, resolvedStatusKey, category),
		...buildFlowTimestampTransitions(blank, resolvedStatusKey, category, resolvedIsReviewStep),
		...buildReviewTransitions(blank, {
			resolvedStatusKey,
			newStatusCategory: category,
			newIsReviewStep: resolvedIsReviewStep,
			enteringInReview: resolvedIsReviewStep,
			enteringDone,
		}).setValues,
	};
	if (completionReport) stamps.completionReportAt = nowTs;
	// Same rule as computeNeedsAudit: a live session, or an agent credential supplying a
	// report (a new issue has never been leased).
	const agentInitiated =
		agentWork?.sessionLive || (isAgentCredential(ctx) && Boolean(completionReport));
	if (agentInitiated && enteringDone) {
		stamps.needsAudit =
			!completionReport || !isExternallyVerifiableEvidence(completionReport.verification);
	}

	const orm = drizzle(ctx.db, { schema });
	const reportCommentId = completionReport ? crypto.randomUUID() : undefined;
	const commentId = comment ? crypto.randomUUID() : undefined;

	// PROJ-870: everything below is independent of everything above it having already
	// happened (all validation/resolution reads are done), so the issue INSERT (with its
	// status_category computed inline and its allocated number returned), the FTS mirror
	// insert, the custom-field upserts, and the activity-log insert all go in one
	// ctx.db.batch() — one D1 round trip instead of up to 6 sequential ones. The rank is
	// bound last (PROJ-1188): it comes from a MIN(rank) read the caller retries on a race.
	const insertWithRank = (rank: string) =>
		buildInsertIssueStatement(ctx, {
			id,
			projectId,
			title,
			resolvedBody,
			resolvedStatusKey,
			resolvedStatusId,
			resolvedStatusCategory,
			priority,
			assigneeId: assigneeIds?.[0] ?? null,
			sprintId: data.sprintId ?? null,
			parentId: parentId ?? null,
			resolvedTypeId,
			readyAt,
			rank,
			now: nowTs,
			attribution,
		});
	const statements: D1PreparedStatement[] = [
		...buildFtsInsertStatements(ctx, id, title, resolvedBody),
		...buildIssueTagStatements(ctx, {
			issueId: id,
			projectId,
			names: labels ?? [],
			replace: false,
		}),
		...(assigneeIds !== undefined ? buildAssigneeSetStatements(ctx, id, assigneeIds) : []),
		...buildCustomFieldUpsertStatements(ctx.db, id, cfWrites),
		buildActivityInsertStatement(ctx, orm, {
			entityType: "issue",
			entityId: id,
			action: "created",
			attribution,
		}),
	];
	if (Object.keys(stamps).length > 0) {
		statements.push(
			toD1Statement(
				ctx,
				orm
					.update(schema.issues)
					.set(stamps)
					.where(and(eq(schema.issues.id, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
					.toSQL()
			)
		);
	}
	if (reportCommentId && completionReport) {
		statements.push(
			buildAddCommentInsertStatement(ctx, orm, {
				id: reportCommentId,
				issueId: id,
				body: completionReportCommentBody(completionReport, false),
				now: nowTs,
				attribution,
			})
		);
	}
	if (commentId && comment) {
		statements.push(
			buildAddCommentInsertStatement(ctx, orm, {
				id: commentId,
				issueId: id,
				body: comment,
				now: nowTs,
				attribution,
			})
		);
	}
	if (linkPlan) statements.push(...linkPlan.statements);
	if (agentSessionId) statements.push(buildTouchAgentHeartbeatStatement(ctx, agentSessionId));

	return { statements: (rank: string) => [insertWithRank(rank), ...statements], finish };

	async function finish(number: number | undefined) {
		await broadcastWorkspaceEvent(ctx, {
			type: "issue.created",
			projectId: data.projectId,
			data: { id, number, title: data.title, status: resolvedStatusKey ?? "todo" },
		});
		for (const cid of [reportCommentId, commentId]) {
			if (!cid) continue;
			await broadcastWorkspaceEvent(ctx, {
				type: "comment.created",
				projectId,
				data: { id: cid, issueId: id, authorId: ctx.userId },
			});
		}

		let followUp: { id: string; ref: string } | undefined;
		let followUpError: string | undefined;
		if (enteringDone && completionReport?.remainder) {
			try {
				followUp = await createRemainderFollowUp(
					ctx,
					orm,
					{ ...blank, projectId },
					completionReport.remainder
				);
			} catch (e) {
				followUpError = `Issue created as done, but the follow-up for the remainder could not be created: ${
					e instanceof Error ? e.message : String(e)
				}. Create it manually.`;
			}
		}

		return {
			id,
			number,
			...(commentId ? { commentId } : {}),
			...(linkPlan ? { linkIds: linkPlan.ids } : {}),
			...(stamps.needsAudit ? { needsAudit: true } : {}),
			...(followUp ? { followUp } : {}),
			...(followUpError ? { followUpError } : {}),
		};
	}
}

async function requireProjectWrite(ctx: ServiceCtx, projectId: string): Promise<void> {
	await requireProjectInWorkspace(ctx, projectId);
	if (!isWorkspaceAdmin(ctx.role)) {
		const projRole = await effectiveProjectRole(ctx, projectId);
		if (projRole === null) throw new NotFoundError("Project not found");
		if (!canWriteProject(projRole)) throw new ForbiddenError("Insufficient permissions");
	}
}

// PROJ-961: the work an agent reports as not done becomes its own issue — same parent
// (so it stays under the epic) and labels, linked follows_from the original — instead of
// living in a comment nobody triages. Runs after the update batch: only a real transition
// to done reaches it, so a retried done-update can't create a second follow-up.
export async function createRemainderFollowUp(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	existing: ExistingIssue & { projectId: string },
	remainder: string
): Promise<{ id: string; ref: string }> {
	const [row, tagsByIssue] = await Promise.all([
		orm
			.select({ number: schema.issues.number, projectKey: schema.projects.key })
			.from(schema.issues)
			.innerJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
			.where(and(eq(schema.issues.id, existing.id), eq(schema.issues.workspaceId, ctx.workspaceId)))
			.get(),
		loadTagsByIssue(ctx, [existing.id]),
	]);
	const originalRef = row ? `${row.projectKey}-${row.number}` : existing.id;
	const created = await createIssue(ctx, {
		projectId: existing.projectId,
		title: `Follow-up: ${existing.title}`.slice(0, 500),
		body: `Remainder from ${originalRef} (marked done):\n\n${remainder}`,
		labels: tagFields(tagsByIssue.get(existing.id)).labels,
		...(existing.parentId ? { parentId: existing.parentId } : {}),
	});
	await createLink(ctx, {
		sourceIssueId: created.id,
		targetIssueId: existing.id,
		type: "follows_from",
	});
	return { id: created.id, ref: `${row?.projectKey ?? ""}-${created.number}` };
}

// PROJ-1188: an issue's rank is "<bucket>|<fractional-indexing key>" (see @projektor/types
// rank.ts), unique per workspace. A write never renumbers other issues: it computes a key
// from the rows it read and applies only if the order it relies on still holds, retrying on
// a race; a retry draws a random key in the gap so writers that read the same rows part ways.
// Long keys are shortened later by the background rebalance (services/rank-rebalance.ts).

// Runs build(ranks) as one batch holding n new issues above the workspace's top, behind a
// guard that the top is still in the bucket read (see topBucketGuard).
async function writeAtTop(
	ctx: ServiceCtx,
	n: number,
	build: (ranks: string[]) => D1PreparedStatement[]
): Promise<{ results: D1Result[]; ranks: string[] }> {
	for (let attempt = 0; attempt < RANK_WRITE_ATTEMPTS; attempt++) {
		if (attempt > 0) await rankBackoff(attempt);
		const top = await readTopRank(ctx.db, ctx.workspaceId);
		const ranks = ranksBetween(null, top, n, attempt > 0);
		const guard = topBucketGuard(ctx.db, ctx.workspaceId, parseRank(ranks[0]).bucket);
		try {
			const results = await runIssueWriteBatch(ctx, [guard, ...build(ranks)]);
			return { results: results.slice(1), ranks };
		} catch (err) {
			if (!isRankRace(err)) throw err;
		}
	}
	throw new ConflictError("Issues were being created at the same moment; retry the call");
}
