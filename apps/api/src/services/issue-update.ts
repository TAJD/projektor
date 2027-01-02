import { drizzle, schema } from "@projektor/db";
import { and, eq, notInArray } from "drizzle-orm";
import { settledValue, startedEarly } from "../lib/settled";
import { UpdateIssueSchema } from "../schemas/issues";
import {
	canWriteProject,
	effectiveProjectRole,
	isWorkspaceAdmin,
	requireWorkspaceMembers,
} from "./access";
import { resolveActionAttribution } from "./attribution";
import { buildAddCommentInsertStatement } from "./comments";
import {
	buildCustomFieldClearStatements,
	buildCustomFieldUpsertStatements,
	validateCustomFields,
} from "./custom-fields";
import { dorColumns } from "./definition-of-ready";
import { ForbiddenError, flattenWithPaths, NotFoundError, ValidationError } from "./errors";
import { buildReleaseClaimsForClosedIssueStatement } from "./file-claims";
import { createRemainderFollowUp } from "./issue-create";
import {
	buildReleaseLeaseForClosedIssueStatement,
	buildTouchAgentHeartbeatStatement,
	readAgentWorkFlags,
} from "./issue-leases";
import { resolveIssueIdParam } from "./issue-ref";
import {
	applyStatusFields,
	completionReportCommentBody,
	computeNeedsAudit,
	isAgentCredential,
	isCancelledState,
	isDoneState,
	type StatusReads,
	type UpdateIssueData,
} from "./issue-status";
import {
	buildActivityInsertStatement,
	buildAssigneeSetStatements,
	buildFtsInsertStatements,
	type ExistingIssue,
	FTS_ROWID_OF_ISSUE,
	normalizeAssigneeIds,
	now,
	resolveTypeId,
	runIssueWriteBatch,
	type SetValues,
	STALE_BODY_MARKER,
	toD1Statement,
	validateParent,
	validateSprintForProject,
} from "./issue-writes";
import { buildIssueTagStatements, loadTagsByIssue } from "./project-tags";
import { broadcastWorkspaceEvent } from "./realtime";
import { resolveStatus } from "./task-statuses";
import type { ServiceCtx } from "./types";

function resolvedLabelsIntoActivityStatement(
	ctx: ServiceCtx,
	activityId: string,
	issueId: string
): D1PreparedStatement {
	return ctx.db
		.prepare(
			`UPDATE activity SET diff = json_set(diff, '$.labels', json((
			   SELECT json_group_array(name) FROM (
			     SELECT t.name FROM issue_tags it
			     JOIN project_tags t ON t.id = it.tag_id AND +t.workspace_id = it.workspace_id
			     WHERE it.issue_id = ? AND +it.workspace_id = ? ORDER BY t.name_fold))))
			 WHERE id = ? AND workspace_id = ?
			 RETURNING json_extract(diff, '$.labels') AS labels`
		)
		.bind(issueId, ctx.workspaceId, activityId, ctx.workspaceId);
}

// Batched assignee lookup for a page of issues, in position order. Workspace
// scoped — a join row from another workspace can never leak in.
async function requireAddedAssigneesAreMembers(
	ctx: ServiceCtx,
	issueId: string,
	assigneeIds: readonly string[],
	field: string
): Promise<string[]> {
	const current = await ctx.db
		.prepare("SELECT user_id FROM issue_assignees WHERE issue_id = ? AND workspace_id = ?")
		.bind(issueId, ctx.workspaceId)
		.all<{ user_id: string }>();
	const currentIds = current.results.map((r) => r.user_id);
	const kept = new Set(currentIds);
	await requireWorkspaceMembers(
		ctx,
		assigneeIds.filter((uid) => !kept.has(uid)),
		field
	);
	return currentIds;
}

function assigneeSetChange(
	currentIds: readonly string[],
	nextIds: readonly string[]
): Record<string, string[]> {
	const current = new Set(currentIds);
	const next = new Set(nextIds);
	const added = [...next].filter((uid) => !current.has(uid));
	const removed = [...current].filter((uid) => !next.has(uid));
	return {
		...(added.length > 0 ? { addedAssigneeIds: added } : {}),
		...(removed.length > 0 ? { removedAssigneeIds: removed } : {}),
	};
}

function buildSimpleFields(data: UpdateIssueData): SetValues {
	const setValues: SetValues = {};
	if (data.title !== undefined) setValues.title = data.title;
	if (data.body !== undefined) {
		setValues.body = data.body;
		// PROJ-859: keep the stored definition-of-ready result in step with the body.
		const [dorReady, dorMissing] = dorColumns(data.body);
		setValues.dorReady = dorReady;
		setValues.dorMissing = dorMissing;
	}
	if (data.priority !== undefined) setValues.priority = data.priority;
	if ("assigneeId" in data) setValues.assigneeId = data.assigneeId ?? null;
	if ("sprintId" in data) setValues.sprintId = data.sprintId ?? null;
	if ("parentId" in data) setValues.parentId = data.parentId ?? null;
	return setValues;
}

// PROJ-571: changing an epic's type away from Epic silently orphans its children
// from the epic UI/rollups (parentId is untouched, but nothing surfaces the epic
// view for them anymore). Block it at the service layer so REST and MCP both get
// the guard, rather than only a frontend confirm dialog.
async function assertNotDemotingEpicWithChildren(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	existing: ExistingIssue,
	newTypeId: string | null
): Promise<void> {
	if (!existing.typeId || existing.typeId === newTypeId) return;

	const currentType = await orm
		.select({ key: schema.taskTypes.key })
		.from(schema.taskTypes)
		.where(
			and(
				eq(schema.taskTypes.id, existing.typeId),
				eq(schema.taskTypes.workspaceId, ctx.workspaceId)
			)
		)
		.get();
	if (currentType?.key !== "epic") return;

	const childCount = await orm.$count(
		schema.issues,
		and(eq(schema.issues.parentId, existing.id), eq(schema.issues.workspaceId, ctx.workspaceId))
	);
	if (childCount > 0) {
		throw new ValidationError({
			formErrors: [
				"Cannot change type: this epic still has child issues — move or remove them first",
			],
			fieldErrors: {},
		});
	}
}

async function buildUpdateSetValues(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	data: UpdateIssueData,
	existing: ExistingIssue,
	reads: StatusReads
): Promise<{
	setValues: SetValues;
	recordCompletionReport: boolean;
	reviseCompletionReport: boolean;
	enteringDone: boolean;
	enteringClosed: boolean;
	gateRejectionStatement: D1PreparedStatement | null;
	closing: boolean;
	feedbackStatus: string | null;
}> {
	const setValues: SetValues = { updatedAt: now(), ...buildSimpleFields(data) };
	const statusFields = await applyStatusFields(ctx, data, existing, reads);
	Object.assign(setValues, statusFields.setValues);
	const reviewOrDoneTransition = statusFields.reviewOrDoneTransition;
	if ("typeId" in data) {
		const resolvedTypeId = await resolveTypeId(ctx, data.typeId);
		await assertNotDemotingEpicWithChildren(ctx, orm, existing, resolvedTypeId);
		setValues.typeId = resolvedTypeId;
	}
	// PROJ-293: only stamp/post the report when the issue actually transitions into
	// review or done — a title-only update carrying a completionReport must not
	// pre-stamp completion_report_at (which would later satisfy the human-done gate).
	const recordCompletionReport = Boolean(data.completionReport) && reviewOrDoneTransition;
	if (recordCompletionReport) {
		setValues.completionReportAt = now();
	}
	const statusMoves =
		"statusId" in data || (data.status !== undefined && data.status !== existing.status);
	const reviseCompletionReport =
		Boolean(data.completionReport) &&
		!reviewOrDoneTransition &&
		!statusMoves &&
		(isDoneState(existing.statusCategory, existing.status) || existing.statusIsReviewStep);
	if (reviseCompletionReport && (data.agentSessionId || isAgentCredential(ctx))) {
		if (isDoneState(existing.statusCategory, existing.status)) {
			setValues.needsAudit = await computeNeedsAudit(ctx, data, reads);
		}
	}
	if (data.completionReport && !statusMoves && !reviseCompletionReport && !recordCompletionReport) {
		throw new ValidationError({
			formErrors: [],
			fieldErrors: {
				completionReport: [
					"completionReport only applies when entering in_review/done, or revising a finished issue",
				],
			},
		});
	}
	return {
		setValues,
		recordCompletionReport,
		reviseCompletionReport,
		enteringDone: statusFields.enteringDone,
		enteringClosed: statusFields.enteringClosed,
		gateRejectionStatement: statusFields.gateRejectionStatement,
		closing: statusFields.closing,
		feedbackStatus: statusFields.feedbackStatus,
	};
}

// PROJ-870: build (without executing) the FTS delete+insert pair using title/body already
// known from the caller (either the new value being written, or the existing row's value
// fetched alongside `existing` at the top of updateIssue) — no re-SELECT of the row that
// was just written, unlike the pre-PROJ-870 version.
function buildFtsReindexStatements(
	ctx: ServiceCtx,
	id: string,
	title: string,
	body: string
): D1PreparedStatement[] {
	return [
		ctx.db
			.prepare(`DELETE FROM issues_fts WHERE rowid = ${FTS_ROWID_OF_ISSUE}`)
			.bind(id, ctx.workspaceId),
		...buildFtsInsertStatements(ctx, id, title, body),
	];
}

// PROJ-869: body can be arbitrarily large and is already persisted on the issue row
// itself and re-indexed into issues_fts on every update — storing it again in `diff`
// (kept for the activity retention window) is the dominant source of the `activity`
// table's growth. Record just that body changed, not the text itself; every other field
// here is a small scalar, so those keep recording the actual (new) value.
function buildUpdateDiffCore(data: UpdateIssueData): Record<string, unknown> {
	const diff: Record<string, unknown> = {};
	if (data.title !== undefined) diff.title = data.title;
	if (data.body !== undefined) diff.bodyChanged = true;
	if (data.status !== undefined) diff.status = data.status;
	if (data.priority !== undefined) diff.priority = data.priority;
	if (data.labels !== undefined) diff.labels = data.labels;
	return diff;
}

function buildUpdateDiffRefs(data: UpdateIssueData): Record<string, unknown> {
	const diff: Record<string, unknown> = {};
	if ("statusId" in data) diff.statusId = data.statusId ?? null;
	if ("assigneeId" in data) diff.assigneeId = data.assigneeId ?? null;
	// Multiple assignees (Dec 2026): the whole set, in display order.
	if (data.assigneeIds !== undefined) diff.assigneeIds = data.assigneeIds;
	if ("sprintId" in data) diff.sprintId = data.sprintId ?? null;
	if ("parentId" in data) diff.parentId = data.parentId ?? null;
	if ("typeId" in data) diff.typeId = data.typeId ?? null;
	if (data.customFields !== undefined) diff.customFields = data.customFields;
	return diff;
}

// The issue fields updateIssue's checks and writes need, plus its current status's
// review-step flag.
function fetchExistingForUpdate(ctx: ServiceCtx, orm: ReturnType<typeof drizzle>, id: string) {
	return orm
		.select({
			id: schema.issues.id,
			projectId: schema.issues.projectId,
			parentId: schema.issues.parentId,
			typeId: schema.issues.typeId,
			title: schema.issues.title,
			body: schema.issues.body,
			status: schema.issues.status,
			statusCategory: schema.issues.statusCategory,
			readyAt: schema.issues.readyAt,
			claimedAt: schema.issues.claimedAt,
			doneAt: schema.issues.doneAt,
			completionReportAt: schema.issues.completionReportAt,
			inReviewAt: schema.issues.inReviewAt,
			reviewBounceCount: schema.issues.reviewBounceCount,
			statusReviewFlag: schema.taskStatuses.isReviewStep,
		})
		.from(schema.issues)
		.leftJoin(
			schema.taskStatuses,
			and(
				eq(schema.taskStatuses.id, schema.issues.statusId),
				eq(schema.taskStatuses.workspaceId, ctx.workspaceId)
			)
		)
		.where(and(eq(schema.issues.id, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
		.get();
}

function issueBodyGuard(ctx: ServiceCtx, id: string, body: string): D1PreparedStatement {
	return ctx.db
		.prepare(
			`SELECT CASE WHEN EXISTS (
			   SELECT 1 FROM issues WHERE id = ? AND workspace_id = ? AND body = ?
			 ) THEN 1 ELSE json('${STALE_BODY_MARKER}') END`
		)
		.bind(id, ctx.workspaceId, body);
}

function countOccurrences(text: string, find: string): number {
	let count = 0;
	for (let at = text.indexOf(find); at !== -1; at = text.indexOf(find, at + 1)) count++;
	return count;
}

function applyBodyEdits(
	body: string,
	edits: ReadonlyArray<{ find: string; replace: string }> | undefined,
	append: string | undefined
): string {
	let next = body;
	for (const [i, { find, replace }] of (edits ?? []).entries()) {
		const matches = countOccurrences(next, find);
		if (matches !== 1) {
			throw new ValidationError({
				formErrors: [],
				fieldErrors: {
					bodyEdits: [
						`bodyEdits[${i}].find matches ${matches} times; it must match exactly once. Nothing was written`,
					],
				},
			});
		}
		const at = next.indexOf(find);
		next = next.slice(0, at) + replace + next.slice(at + find.length);
	}
	if (append !== undefined)
		next = next.trim() === "" ? append : `${next.replace(/\s+$/, "")}\n\n${append}`;
	if (next.length > 50000) {
		throw new ValidationError({
			formErrors: [],
			fieldErrors: {
				[append !== undefined ? "appendBody" : "bodyEdits"]: [
					`The edited body is ${next.length} chars; the limit is 50000`,
				],
			},
		});
	}
	return next;
}

function startStatusReads(ctx: ServiceCtx, id: string, data: UpdateIssueData): StatusReads {
	const statusChange = data.status !== undefined || "statusId" in data;
	const statusRead = statusChange
		? startedEarly(resolveStatus(ctx, "statusId" in data ? data.statusId : undefined, data.status))
		: undefined;
	const readFlags = () => readAgentWorkFlags(ctx, id, data.agentSessionId);
	return {
		status: statusRead,
		flags:
			(data.agentSessionId || isAgentCredential(ctx)) && data.completionReport
				? startedEarly(readFlags())
				: statusRead &&
					startedEarly(
						statusRead.then((s) =>
							s.isReviewStep || s.category === "done" || s.key === "done" ? readFlags() : undefined
						)
					),
	};
}

/**
 * Reads the issue and everything the update is checked against, then reports the first failure
 * in a fixed order: parent, existence, permission, assignees. Custom fields come back settled,
 * because their error follows the sprint, body and status checks.
 */
async function readIssueForUpdate(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	id: string,
	data: UpdateIssueData,
	assigneeIds: string[] | undefined
) {
	// PROJ-1018: these reads don't depend on each other, so they run concurrently instead
	// of one round trip after another.
	const [parentCheck, existingRead, assigneeCheck, customFieldsRead] = await Promise.allSettled([
		"parentId" in data && data.parentId ? validateParent(ctx, data.parentId, id) : undefined,
		fetchExistingForUpdate(ctx, orm, id),
		// PROJ-785: every newly added assignee must be a member of this workspace; one
		// kept after their removal from it doesn't block reassigning the issue.
		assigneeIds
			? requireAddedAssigneesAreMembers(
					ctx,
					id,
					assigneeIds,
					"assigneeIds" in data ? "assigneeIds" : "assigneeId"
				)
			: undefined,
		// PROJ-870: custom-field writes are validated (read) before the batch; the upserts
		// themselves are built as statements and folded into it by buildUpdateStatements.
		data.customFields && Object.keys(data.customFields).length > 0
			? validateCustomFields(ctx.db, ctx.workspaceId, { issueId: id }, data.customFields)
			: { writes: [], clears: [] },
	]);
	settledValue(parentCheck);
	const existingRow = settledValue(existingRead);
	if (!existingRow) throw new NotFoundError("Issue not found");
	// PROJ-749: a status row's flag decides; without one only the built-in "in_review" counts.
	const { statusReviewFlag, ...existingFields } = existingRow;
	const existing = {
		...existingFields,
		statusIsReviewStep:
			statusReviewFlag == null ? existingRow.status === "in_review" : statusReviewFlag === 1,
	};

	// PROJ-311: gate the write on the effective project role (owner/admin bypass).
	// No grant → invisible → 404; a viewer grant is read-only → 403.
	if (!isWorkspaceAdmin(ctx.role)) {
		const projRole = await effectiveProjectRole(ctx, existing.projectId);
		if (projRole === null) throw new NotFoundError("Issue not found");
		if (!canWriteProject(projRole)) throw new ForbiddenError("Insufficient permissions");
	}

	return { existing, currentAssigneeIds: settledValue(assigneeCheck), customFieldsRead };
}

type IssueForUpdate = Awaited<ReturnType<typeof readIssueForUpdate>>["existing"];

// PROJ-870: the issue UPDATE (status_category included, from resolveStatus), the FTS
// delete+insert, the custom-field upserts, the completion-report comment insert, the
// gate-rejection insert, and the activity-log insert are all independent writes, built here
// for one ctx.db.batch() instead of up to ~10 sequential round trips.
function buildUpdateStatements(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	existing: IssueForUpdate,
	data: UpdateIssueData,
	plan: Awaited<ReturnType<typeof buildUpdateSetValues>>,
	{
		editingBody,
		cfWrites,
		attribution,
		diff,
	}: Readonly<{
		editingBody: boolean;
		cfWrites: Awaited<ReturnType<typeof validateCustomFields>>["writes"];
		attribution: Awaited<ReturnType<typeof resolveActionAttribution>>;
		diff: Record<string, unknown>;
	}>
) {
	const { id } = existing;
	const updateStatement = toD1Statement(
		ctx,
		orm
			.update(schema.issues)
			.set(plan.setValues)
			.where(and(eq(schema.issues.id, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
			.toSQL()
	);

	const statements: D1PreparedStatement[] = editingBody
		? [issueBodyGuard(ctx, id, existing.body), updateStatement]
		: [updateStatement];

	if (data.title !== undefined || data.body !== undefined) {
		statements.push(
			...buildFtsReindexStatements(
				ctx,
				id,
				data.title ?? existing.title,
				data.body ?? existing.body
			)
		);
	}

	if (data.labels !== undefined) {
		statements.push(
			...buildIssueTagStatements(ctx, {
				issueId: id,
				projectId: existing.projectId,
				names: data.labels,
				replace: true,
			})
		);
	}

	// Multiple assignees (Dec 2026): the join rows are rewritten in the same
	// batch as the issue row, so assignee_id and the set can never disagree.
	if (data.assigneeIds !== undefined) {
		statements.push(...buildAssigneeSetStatements(ctx, id, data.assigneeIds));
	}

	statements.push(
		...buildCustomFieldClearStatements(
			ctx.db,
			ctx.workspaceId,
			id,
			Object.keys(data.customFields ?? {}),
			cfWrites
		),
		...buildCustomFieldUpsertStatements(ctx.db, id, cfWrites)
	);

	const commentIds: string[] = [];
	const commentNow = now();
	if ((plan.recordCompletionReport || plan.reviseCompletionReport) && data.completionReport) {
		const reportCommentId = crypto.randomUUID();
		commentIds.push(reportCommentId);
		statements.push(
			buildAddCommentInsertStatement(ctx, orm, {
				id: reportCommentId,
				issueId: id,
				body: completionReportCommentBody(data.completionReport, plan.reviseCompletionReport),
				now: commentNow,
				attribution,
			})
		);
	}

	const userCommentId = data.comment ? crypto.randomUUID() : undefined;
	if (userCommentId && data.comment) {
		commentIds.push(userCommentId);
		statements.push(
			buildAddCommentInsertStatement(ctx, orm, {
				id: userCommentId,
				issueId: id,
				body: data.comment,
				now: commentNow,
				attribution,
			})
		);
	}

	if (plan.gateRejectionStatement) statements.push(plan.gateRejectionStatement);

	const activityId = crypto.randomUUID();
	statements.push(
		buildActivityInsertStatement(ctx, orm, {
			entityType: "issue",
			entityId: id,
			action: "updated",
			diff,
			id: activityId,
			attribution,
		})
	);
	const resolvedLabelsAt =
		data.labels !== undefined
			? statements.push(resolvedLabelsIntoActivityStatement(ctx, activityId, id)) - 1
			: -1;

	// PROJ-928: an issue moving to done/cancelled releases its lease and file claims so
	// they don't keep blocking the fleet after the work they were guarding is over — folded
	// into this same batch (PROJ-870 convention) rather than a separate round trip. `closing`
	// is only computed when this update actually carries a status/statusId change (see
	// applyStatusFields' early return), so a title-only save of an already-closed issue
	// never reaches here; re-saving status=done again is a harmless no-op release.
	if (plan.closing) {
		statements.push(
			buildReleaseLeaseForClosedIssueStatement(ctx, id),
			buildReleaseClaimsForClosedIssueStatement(ctx, id)
		);
	}

	// PROJ-1177: linked feedback follows the issue's done/cancelled/open state, only when it changes.
	if (plan.feedbackStatus) {
		statements.push(
			ctx.db
				.prepare("UPDATE feedback SET status = ? WHERE linked_issue_id = ? AND workspace_id = ?")
				.bind(plan.feedbackStatus, id, ctx.workspaceId)
		);
	}

	// PROJ-929: a call carrying an agentSessionId refreshes that session's heartbeat, same
	// as claim_issue/claim_files/post_message; the statement's own WHERE guard
	// (status='active' AND heartbeat > cutoff) makes it a no-op for a stale session.
	if (data.agentSessionId) {
		statements.push(buildTouchAgentHeartbeatStatement(ctx, data.agentSessionId));
	}

	return { statements, commentIds, userCommentId, resolvedLabelsAt };
}

async function broadcastIssueUpdate(
	ctx: ServiceCtx,
	existing: IssueForUpdate,
	updates: UpdateIssueData,
	commentIds: string[]
) {
	for (const commentId of commentIds) {
		await broadcastWorkspaceEvent(ctx, {
			type: "comment.created",
			projectId: existing.projectId,
			data: { id: commentId, issueId: existing.id, authorId: ctx.userId },
		});
	}
	const isStatusChange = updates.status !== undefined || updates.statusId !== undefined;
	await broadcastWorkspaceEvent(ctx, {
		type: isStatusChange ? "issue.status_changed" : "issue.updated",
		projectId: existing.projectId ?? undefined,
		data: { id: existing.id, updates },
	});
}

// PROJ-961: a done-transition that reports a remainder spawns the follow-up. The issue is
// already saved as done by now, so a failure here (e.g. the parent lives in a project the
// caller can't see) is reported rather than thrown: throwing would present a committed write
// as failed, and a retry can't recreate the follow-up.
async function followUpRemainder(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	existing: IssueForUpdate,
	remainder: string
) {
	try {
		return { followUp: await createRemainderFollowUp(ctx, orm, existing, remainder) };
	} catch (e) {
		return {
			followUpError: `Issue saved as done, but the follow-up for the remainder could not be created: ${
				e instanceof Error ? e.message : String(e)
			}. Create it manually.`,
		};
	}
}

export async function updateIssue(ctx: ServiceCtx, rawId: string, raw: unknown) {
	const result = UpdateIssueSchema.safeParse(raw);
	const [idRead, parentIdRead] = await Promise.allSettled([
		resolveIssueIdParam(ctx, rawId),
		result.success && "parentId" in result.data && result.data.parentId
			? resolveIssueIdParam(ctx, result.data.parentId)
			: undefined,
	]);
	const id = settledValue(idRead);
	if (!result.success) throw new ValidationError(flattenWithPaths(result.error));
	const parentId = settledValue(parentIdRead);
	const { appendBody, bodyEdits, ...fields } = result.data;
	let data = parentId ? { ...fields, parentId } : fields;

	const orm = drizzle(ctx.db, { schema });

	const statusReads = startStatusReads(ctx, id, data);

	// Multiple assignees (Dec 2026): resolve the set once — assigneeIds governs,
	// a lone assigneeId is a one-element set. Normalized onto data below so the
	// set-values and diff builders see assigneeId as the first element.
	const resolvedAssigneeIds = normalizeAssigneeIds(data);

	const { existing, currentAssigneeIds, customFieldsRead } = await readIssueForUpdate(
		ctx,
		orm,
		id,
		data,
		resolvedAssigneeIds
	);

	// Multiple assignees (Dec 2026): keep the two inputs in sync for the builders
	// below — assigneeId is the first element of the resolved set, so the issue
	// row and the join table are written from one decision.
	if (resolvedAssigneeIds !== undefined) {
		data = {
			...data,
			assigneeIds: resolvedAssigneeIds,
			assigneeId: resolvedAssigneeIds[0] ?? null,
		};
	}

	// A sprint must belong to the issue's own project (same check as create).
	if ("sprintId" in data && data.sprintId) {
		await validateSprintForProject(ctx, data.sprintId, existing.projectId);
	}

	const editingBody = appendBody !== undefined || bodyEdits !== undefined;
	if (editingBody) data = { ...data, body: applyBodyEdits(existing.body, bodyEdits, appendBody) };

	const plan = await buildUpdateSetValues(ctx, orm, data, existing, statusReads);

	const { writes: cfWrites } = settledValue(customFieldsRead);
	const attribution = await resolveActionAttribution(ctx, data.agentSessionId);

	const diff = {
		...buildUpdateDiffCore(data),
		...buildUpdateDiffRefs(data),
		...(currentAssigneeIds && resolvedAssigneeIds
			? assigneeSetChange(currentAssigneeIds, resolvedAssigneeIds)
			: {}),
	};

	const { statements, commentIds, userCommentId, resolvedLabelsAt } = buildUpdateStatements(
		ctx,
		orm,
		existing,
		data,
		plan,
		{ editingBody, cfWrites, attribution, diff }
	);
	const written = await runIssueWriteBatch(ctx, statements, editingBody);
	const updates =
		resolvedLabelsAt >= 0
			? {
					...data,
					labels: JSON.parse(
						(written[resolvedLabelsAt].results[0] as { labels: string } | undefined)?.labels ?? "[]"
					) as string[],
				}
			: data;
	const tags =
		data.labels !== undefined ? ((await loadTagsByIssue(ctx, [id])).get(id) ?? []) : undefined;

	await broadcastIssueUpdate(ctx, existing, updates, commentIds);

	const remainder = data.completionReport?.remainder;
	const followUp =
		remainder && plan.enteringDone
			? await followUpRemainder(ctx, orm, existing, remainder)
			: undefined;

	// PROJ-962: runs after the follow-up exists, so an open follow-up under the same epic
	// keeps it from being reported ready (or closed) while work remains. Only on a real
	// transition into done/cancelled, never a re-save of an already-closed child.
	const parent = plan.enteringClosed ? await handleLastChildClosed(ctx, orm, existing) : undefined;

	return {
		ok: true,
		...(tags ? { tags } : {}),
		...(userCommentId ? { commentId: userCommentId } : {}),
		...(followUp ?? {}),
		...(parent ?? {}),
	};
}

// PROJ-962: when the last open child of an epic is done/cancelled, either close the epic
// (project.epicAutoClose) or tell the caller it is ready: `parentReadyToClose:{ref}` is the
// default so a human/agent still decides; `parentClosed:{ref}` reports an automatic close.
async function handleLastChildClosed(
	ctx: ServiceCtx,
	orm: ReturnType<typeof drizzle>,
	existing: ExistingIssue & { projectId: string }
): Promise<
	{ parentReadyToClose: { ref: string } } | { parentClosed: { ref: string } } | undefined
> {
	if (!existing.parentId) return undefined;
	const openRead = startedEarly(
		orm.$count(
			schema.issues,
			and(
				eq(schema.issues.parentId, existing.parentId),
				eq(schema.issues.workspaceId, ctx.workspaceId),
				notInArray(schema.issues.statusCategory, ["done", "cancelled"]),
				notInArray(schema.issues.status, ["done", "cancelled"])
			)
		)
	);
	const parent = await orm
		.select({
			id: schema.issues.id,
			number: schema.issues.number,
			status: schema.issues.status,
			statusCategory: schema.issues.statusCategory,
			typeKey: schema.taskTypes.key,
			projectKey: schema.projects.key,
			epicAutoClose: schema.projects.epicAutoClose,
			projectId: schema.issues.projectId,
		})
		.from(schema.issues)
		.innerJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
		.leftJoin(
			schema.taskTypes,
			and(
				eq(schema.taskTypes.id, schema.issues.typeId),
				eq(schema.taskTypes.workspaceId, ctx.workspaceId)
			)
		)
		.where(
			and(eq(schema.issues.id, existing.parentId), eq(schema.issues.workspaceId, ctx.workspaceId))
		)
		.get();
	if (parent?.typeKey !== "epic") return undefined;
	// The response must not reveal an epic (key + number) in a project the caller can't see,
	// and an automatic close needs write access there like any other close would.
	let canWrite = isWorkspaceAdmin(ctx.role);
	if (!canWrite) {
		const role = await effectiveProjectRole(ctx, parent.projectId);
		if (role === null) return undefined;
		canWrite = canWriteProject(role);
	}
	if (isDoneState(parent.statusCategory, parent.status)) return undefined;
	if (isCancelledState(parent.statusCategory, parent.status)) return undefined;

	// Open = neither done nor cancelled, by category or by legacy key (see isDoneState).
	if ((await openRead) > 0) return undefined;

	const ref = `${parent.projectKey}-${parent.number}`;
	if (!parent.epicAutoClose || !canWrite) return { parentReadyToClose: { ref } };
	try {
		await updateIssue(ctx, parent.id, { status: "done" });
	} catch {
		// The child's close is already saved; a gate on the epic (e.g. a completion report
		// required for an agent-worked issue) must not turn that into an error. Fall back to
		// the hint so the caller can close the epic with its own report.
		return { parentReadyToClose: { ref } };
	}
	return { parentClosed: { ref } };
}
