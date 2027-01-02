import type { z } from "zod";
import { AddCommentSchema } from "../schemas/comments";
import type { UpdateIssueSchema } from "../schemas/issues";
import { ValidationError } from "./errors";
import { isExternallyVerifiableEvidence } from "./evidence-classification";
import type { AgentWorkFlags } from "./issue-leases";
import { type ExistingIssue, now, type SetValues } from "./issue-writes";
import { resolveStatus } from "./task-statuses";
import type { ServiceCtx } from "./types";

export type UpdateIssueData = z.infer<typeof UpdateIssueSchema>;

// PROJ-212: stamp completed_at when an issue first enters a done-category
// status, clear it when it leaves. We keep the original completion time if
// the issue was already done and is merely re-saved. Done is detected from
// either the configured status category or the legacy `status` enum, so it
// works whether or not the workspace uses custom task statuses.
export function buildCompletedAtTransition(
	existing: ExistingIssue,
	resolvedStatusKey: string,
	newStatusCategory: string | undefined
): SetValues {
	const wasDone = existing.statusCategory === "done" || existing.status === "done";
	const isDone = newStatusCategory === "done" || resolvedStatusKey === "done";
	if (isDone && !wasDone) return { completedAt: now() };
	if (!isDone && wasDone) return { completedAt: null };
	return {};
}

// PROJ-252 flow metrics: stamp ready_at/claimed_at/done_at the first time an issue
// enters the corresponding state, using the same category-or-legacy-key detection as
// applyCompletedAtTransition. Unlike completed_at these are write-once — never cleared
// on re-entry — so lead/cycle time still reflects rework after a reopen. "Ready" isn't
// its own status_category (backlog and todo share category 'todo'), so it's detected
// from the legacy `status` key instead: any status other than 'backlog'.
function isClaimedState(
	category: string | null | undefined,
	key: string | null | undefined,
	isReviewStep: boolean
): boolean {
	return category === "in_progress" || key === "in_progress" || isReviewStep;
}

export function isDoneState(
	category: string | null | undefined,
	key: string | null | undefined
): boolean {
	return category === "done" || key === "done";
}

export function isCancelledState(
	category: string | null | undefined,
	key: string | null | undefined
): boolean {
	return category === "cancelled" || key === "cancelled";
}

// PROJ-921: an issue becomes "ready" when it leaves backlog for an open status —
// todo/ready, or straight into in_progress (PROJ-252: a fast-tracked issue was ready the
// moment it was picked up, so its lead time equals its cycle time). Going straight from
// backlog to done or cancelled in one update is NOT a ready transition: that issue never
// waited to be worked, and used to get ready_at = done_at, a 0s lead time that dragged
// the median to zero. Issues created in an open non-backlog status are ready from creation.
export function isOpenPastBacklog(key: string, category: string | null | undefined): boolean {
	if (key === "backlog" || key === "cancelled" || category === "cancelled") return false;
	return !isDoneState(category, key);
}

export function buildFlowTimestampTransitions(
	existing: ExistingIssue,
	resolvedStatusKey: string,
	newStatusCategory: string | undefined,
	newIsReviewStep: boolean
): SetValues {
	const setValues: SetValues = {};

	if (existing.readyAt == null && isOpenPastBacklog(resolvedStatusKey, newStatusCategory)) {
		setValues.readyAt = now();
	}

	const wasClaimed = isClaimedState(
		existing.statusCategory,
		existing.status,
		existing.statusIsReviewStep
	);
	const isClaimed = isClaimedState(newStatusCategory, resolvedStatusKey, newIsReviewStep);
	if (isClaimed && !wasClaimed && existing.claimedAt == null) setValues.claimedAt = now();

	const wasDone = isDoneState(existing.statusCategory, existing.status);
	const isDone = isDoneState(newStatusCategory, resolvedStatusKey);
	if (isDone && !wasDone && existing.doneAt == null) setValues.doneAt = now();

	return setValues;
}

// PROJ-328 (collaboration-shape metrics): stamp in_review_at the first time an issue
// enters a review status (write-once, same rule as applyFlowTimestampTransitions), and
// count a bounce every time it leaves review back to non-review, non-done — the "a human
// sent it back for more work" signal for the human-interventions metric. "Entering
// review" is detected the same way the review gate (PROJ-292) detects it: isReviewStatusKey,
// not status_category (there is no dedicated in_review category).
//
// PROJ-334: also reports whether this specific transition is a "gate rejection" —
// in_review -> in_progress, narrower than reviewBounceCount above (which also counts
// review -> cancelled as a bounce). The factory-health tile wants the literal rework
// signal the ticket names ("in_review -> in_progress bounces"), not "left review for any
// reason", so review -> cancelled (the issue was killed, not sent back for more work)
// must not count here even though it still increments the aggregate.
export function buildReviewTransitions(
	existing: ExistingIssue,
	transition: Readonly<{
		resolvedStatusKey: string;
		newStatusCategory: string | undefined;
		newIsReviewStep: boolean;
		enteringInReview: boolean;
		enteringDone: boolean;
	}>
): { setValues: SetValues; isGateRejection: boolean } {
	const { resolvedStatusKey, newStatusCategory, newIsReviewStep, enteringInReview, enteringDone } =
		transition;
	const setValues: SetValues = {};
	if (enteringInReview && existing.inReviewAt == null) setValues.inReviewAt = now();

	const wasInReview = existing.statusIsReviewStep;
	const leavingReviewNotDone = wasInReview && !newIsReviewStep && !enteringDone;
	if (leavingReviewNotDone) setValues.reviewBounceCount = existing.reviewBounceCount + 1;

	const isGateRejection =
		leavingReviewNotDone &&
		(newStatusCategory === "in_progress" || resolvedStatusKey === "in_progress");
	return { setValues, isGateRejection };
}

function assertCompletionReportPresent(data: UpdateIssueData): void {
	if (!data.completionReport) {
		throw new ValidationError({
			formErrors: [],
			fieldErrors: {
				completionReport: [
					"completionReport.summary and completionReport.verification are required for an agent to enter review (PROJ-254)",
				],
			},
		});
	}
}

// Pure classification of what this status change is entering, shared by the gate
// (what to enforce) and the completion-report stamp (PROJ-293 — stamp/post only on a
// real transition, not on any update that happens to carry a completionReport).
//
// PROJ-749 (supersedes PROJ-292's /review/i key match): a review step is the status's
// explicit task_statuses.is_review_step flag. Matching the key let any status merely
// *named* like a review ("contract_review", "legal_review") acquire the completion-report
// gate and pollute review flow metrics. Migration 0061 backfilled the flag from the old
// rule, so existing custom review statuses ("code_review", "peer_review") keep the gate.
function classifyStatusTransition(
	existing: ExistingIssue,
	resolvedStatusKey: string,
	newStatusCategory: string | undefined,
	newIsReviewStep: boolean
): { enteringInReview: boolean; enteringDone: boolean } {
	const wasInReview = existing.statusIsReviewStep;
	const enteringInReview = newIsReviewStep && !wasInReview;

	const wasDone = existing.statusCategory === "done" || existing.status === "done";
	const enteringDone = (newStatusCategory === "done" || resolvedStatusKey === "done") && !wasDone;
	return { enteringInReview, enteringDone };
}

// PROJ-254/287/289/292, relaxed by PROJ-375: entering review while an agent holds a
// live lease requires a completion report; the done-report requirement applies only
// to issues an agent has actually worked, so ordinary human closes (duplicates,
// won't-fix, chores) aren't blocked. PROJ-375 removed the old hard block on an agent
// (live lease) transitioning to done — agents can close freely now; see
// computeNeedsAudit below for the audit-after-the-fact replacement.
async function assertReviewGate(
	data: UpdateIssueData,
	existing: ExistingIssue,
	transition: Readonly<{ enteringInReview: boolean; enteringDone: boolean }>,
	reads: StatusReads
): Promise<void> {
	const { enteringInReview, enteringDone } = transition;
	if (!enteringInReview && !enteringDone) return;

	if (enteringInReview) {
		const hasLiveAgentLease = (await agentFlags(reads)).liveLease;
		if (hasLiveAgentLease) {
			assertCompletionReportPresent(data);
		}
	}

	if (enteringDone) {
		const everAgentWorked = (await agentFlags(reads)).everLeased;
		if (everAgentWorked && existing.completionReportAt == null && !data.completionReport) {
			throw new ValidationError({
				formErrors: [
					"A completion report is required before an agent-worked issue can be marked done (PROJ-254)",
				],
				fieldErrors: {},
			});
		}
	}
}

// PROJ-375: audit-after-the-fact replacement for the removed done-gate block. Only
// flags a call that's actually agent-initiated. Two things make it so:
//   - a live agent session: `sessionLive` checks the session is real and live, not just
//     a self-declared string; or
//   - an agent credential (a token or OAuth grant, never a browser login) that either
//     closes an issue an agent has worked or supplies a completion report. This is what
//     stops a caller dodging the flag by leaving agentSessionId out: the credential type
//     comes from the auth middleware, not from the caller.
// A browser (human) close is never flagged, and neither is an agent credential closing a
// never-leased issue with no report (duplicates, chores).
export function isAgentCredential(ctx: ServiceCtx): boolean {
	return ctx.authKind === "agent";
}

export async function computeNeedsAudit(
	ctx: ServiceCtx,
	data: UpdateIssueData,
	reads: StatusReads
): Promise<boolean> {
	const agentCredential = isAgentCredential(ctx);
	if (!data.agentSessionId && !agentCredential) return false;
	const flags = await agentFlags(reads);
	const agentInitiated =
		(Boolean(data.agentSessionId) && flags.sessionLive) ||
		(agentCredential && (flags.everLeased || Boolean(data.completionReport)));
	if (!agentInitiated) return false;
	if (!data.completionReport) return true;
	return !isExternallyVerifiableEvidence(data.completionReport.verification);
}

export type StatusReads = {
	status?: ReturnType<typeof resolveStatus>;
	flags?: Promise<AgentWorkFlags | undefined>;
};

async function agentFlags(reads: StatusReads): Promise<AgentWorkFlags> {
	const flags = await reads.flags;
	if (!flags) throw new Error("updateIssue: agent work flags were not read");
	return flags;
}

export async function applyStatusFields(
	ctx: ServiceCtx,
	data: UpdateIssueData,
	existing: ExistingIssue,
	reads: StatusReads
): Promise<{
	setValues: SetValues;
	reviewOrDoneTransition: boolean;
	enteringDone: boolean;
	// PROJ-962: closed (done/cancelled) now and not before — unlike `closing`, a re-save of an
	// already-closed issue doesn't count, so it can't re-trigger the parent-epic check.
	enteringClosed: boolean;
	gateRejectionStatement: D1PreparedStatement | null;
	// PROJ-928: resolved to done/cancelled by category OR legacy key — a workspace with
	// no custom task_statuses row backing this key has category === null (see
	// resolveStatus), so status_category alone would miss the legacy-key case.
	closing: boolean;
	// PROJ-1177: the status linked feedback moves to, or null when done/cancelled/open is unchanged.
	feedbackStatus: string | null;
}> {
	if (data.status === undefined && !("statusId" in data)) {
		return {
			setValues: {},
			reviewOrDoneTransition: false,
			enteringDone: false,
			enteringClosed: false,
			gateRejectionStatement: null,
			closing: false,
			feedbackStatus: null,
		};
	}

	// PROJ-870: resolveStatus returns the category from the same row lookup that resolves
	// the status id/key, replacing the separate fetchStatusCategory re-query of that id and
	// the COALESCE((SELECT category ...)) subquery that used to sit in the UPDATE.
	const resolved = await (reads.status ??
		resolveStatus(ctx, "statusId" in data ? data.statusId : undefined, data.status));
	const { id: resolvedStatusId, key: resolvedStatusKey } = resolved;
	const newStatusCategory = resolved.category ?? undefined;

	const newIsReviewStep = resolved.isReviewStep;
	const transition = classifyStatusTransition(
		existing,
		resolvedStatusKey,
		newStatusCategory,
		newIsReviewStep
	);
	await assertReviewGate(data, existing, transition, reads);

	const setValues: SetValues = {
		status: resolvedStatusKey,
		statusId: resolvedStatusId,
		statusCategory: resolved.category ?? "",
	};
	if (transition.enteringDone) {
		setValues.needsAudit = await computeNeedsAudit(ctx, data, reads);
	}

	Object.assign(
		setValues,
		buildCompletedAtTransition(existing, resolvedStatusKey, newStatusCategory)
	);
	Object.assign(
		setValues,
		buildFlowTimestampTransitions(existing, resolvedStatusKey, newStatusCategory, newIsReviewStep)
	);
	const { setValues: reviewSetValues, isGateRejection } = buildReviewTransitions(existing, {
		resolvedStatusKey,
		newStatusCategory,
		newIsReviewStep,
		enteringInReview: transition.enteringInReview,
		enteringDone: transition.enteringDone,
	});
	Object.assign(setValues, reviewSetValues);
	// PROJ-334/PROJ-870: recorded as its own event, built here but not executed — folded
	// into the caller's single ctx.db.batch() alongside the issue UPDATE. Batching it
	// (rather than the pre-PROJ-870 stray extra await) is strictly safer than before: the
	// batch is one atomic transaction, so the rejection row and the status change can no
	// longer disagree (either both land or neither does), whereas the old comment's "a
	// stray extra row on a later failure is harmless" was tolerating exactly the gap this
	// closes.
	const gateRejectionStatement = isGateRejection
		? ctx.db
				.prepare(
					"INSERT INTO issue_gate_rejections (id, workspace_id, issue_id, occurred_at) VALUES (?, ?, ?, ?)"
				)
				.bind(crypto.randomUUID(), ctx.workspaceId, existing.id, now())
		: null;

	return {
		setValues,
		reviewOrDoneTransition: transition.enteringInReview || transition.enteringDone,
		enteringDone: transition.enteringDone,
		enteringClosed:
			(isDoneState(newStatusCategory, resolvedStatusKey) ||
				isCancelledState(newStatusCategory, resolvedStatusKey)) &&
			!isDoneState(existing.statusCategory, existing.status) &&
			!isCancelledState(existing.statusCategory, existing.status),
		gateRejectionStatement,
		closing:
			isDoneState(newStatusCategory, resolvedStatusKey) ||
			isCancelledState(newStatusCategory, resolvedStatusKey),
		feedbackStatus: feedbackStatusForChange(
			closeState(existing.statusCategory, existing.status),
			closeState(newStatusCategory, resolvedStatusKey)
		),
	};
}

function closeState(
	category: string | null | undefined,
	key: string | null | undefined
): "done" | "cancelled" | "open" {
	if (isDoneState(category, key)) return "done";
	return isCancelledState(category, key) ? "cancelled" : "open";
}

// PROJ-1177: not `enteringClosed`, which is false for done <-> cancelled.
function feedbackStatusForChange(
	from: ReturnType<typeof closeState>,
	to: ReturnType<typeof closeState>
): string | null {
	if (from === to) return null;
	if (to === "done") return "resolved";
	return to === "cancelled" ? "declined" : "actioned";
}

// The completion report is posted as a comment, so the formatted body has to satisfy the
// comment body limit. addComment used to enforce that (after the issue UPDATE had already
// been written); the batched insert doesn't re-validate, so check it here, before the
// batch, and fail the whole update with a 400 instead of storing an oversize comment.
export function completionReportCommentBody(
	report: Parameters<typeof formatCompletionReportComment>[0],
	revised = false
): string {
	const body = formatCompletionReportComment(report, revised);
	const max = AddCommentSchema.shape.body.maxLength;
	if (max !== null && body.length > max) {
		throw new ValidationError({
			formErrors: [],
			fieldErrors: {
				completionReport: [
					`Completion report is too long: it is posted as a comment, which is limited to ${max} characters (this one formats to ${body.length})`,
				],
			},
		});
	}
	return body;
}

function formatCompletionReportComment(
	report: Readonly<{
		summary: string;
		verification: string;
		prLink?: string;
		remainder?: string;
	}>,
	revised = false
): string {
	const lines = [
		revised ? "**Completion report (revised)**" : "**Completion report**",
		"",
		`**Summary:** ${report.summary}`,
		"",
		`**Verification:** ${report.verification}`,
	];
	if (report.prLink) lines.push("", `**PR:** ${report.prLink}`);
	if (report.remainder) lines.push("", `**Remainder (not done):** ${report.remainder}`);
	return lines.join("\n");
}
