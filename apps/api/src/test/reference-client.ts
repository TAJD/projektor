// Test-local executable reference client for Projektor's MCP resources and
// subscriptions. It is deliberately a plain class plus one real HTTP transport, so a
// developer can follow it from the connection guide without adding a separate SDK.
//
// What it demonstrates:
//  - persisted state across process restart: the pending question, the comment IDs this
//    client sent for it, processed comment IDs, the last successful read/cursor, the
//    ownership facts (agent session + lease), accepted URIs and the last decision;
//  - filtering only comments this client sent and comments it already processed —
//    never `authorId === viewer`; authorKind and agentSessionId are context only;
//  - history paging through `list_comments`' own `next` values when the saved cursor is
//    missing from the 100-comment resource window, with total/first-page/resource-tail
//    consistency checks so a partial or shifting scan is never recorded as complete;
//  - reading current issue state (assignees/status) and live leases separately on every
//    reconciliation, never trusting a shared timestamp, and acquiring ownership only
//    with the atomic `start_work` call;
//  - reads and subscriptions never renew leases or session heartbeats;
//  - explicit `continue` / `wait` / `stop` decisions with evidence, full-jitter backoff
//    for transient failures, and a 60s polling/safety recheck when a subscription is
//    unavailable or silently drops a broadcast.
//
// A comment is never an approval. `continue` means "re-evaluate the current state"; it
// does not record any approval or transition an issue.

export const REFERENCE_CLIENT_STATE_VERSION = 1;
export const DEFAULT_POLL_INTERVAL_MS = 60_000;
export const DEFAULT_HISTORY_PAGE_SIZE = 50;
export const DEFAULT_MAX_RECONCILE_PASSES = 4;
export const DEFAULT_MAX_HISTORY_PAGES = 200;
export const DEFAULT_BACKOFF_POLICY = { baseMs: 1_000, maxMs: 60_000 } as const;

// One periodic recheck is three MCP calls (issue resource, comments resource, live
// leases). A history scan is conditional and adds one list_comments call per page plus
// two consistency reads (first page again and the comments resource tail).
export const REFERENCE_POLL_READ_COST = {
	issueResource: 1,
	commentsResource: 1,
	listIssueLeases: 1,
	totalMcpCallsWithoutScan: 3,
	historyScan:
		"conditional: ceil(total / 50) list_comments pages + 2 consistency reads when the saved cursor is missing from the 100-comment resource window",
} as const;

export interface ReferenceBackoffPolicy {
	baseMs: number;
	maxMs: number;
}

export interface ReferenceClientPolicy {
	/** Periodic recheck interval used as the polling fallback and silent-loss safety net. */
	pollIntervalMs: number;
	/** Maximum time a silently dropped broadcast can remain unnoticed under this policy. */
	maxSilentLossMs: number;
	backoff: ReferenceBackoffPolicy;
	historyPageSize: number;
	maxHistoryPages: number;
	maxReconcilePasses: number;
	agentName: string;
}

export interface ReferenceClientPolicyInput {
	pollIntervalMs?: number;
	maxSilentLossMs?: number;
	backoff?: Partial<ReferenceBackoffPolicy>;
	historyPageSize?: number;
	maxHistoryPages?: number;
	maxReconcilePasses?: number;
	agentName?: string;
}

export const DEFAULT_REFERENCE_POLICY: ReferenceClientPolicy = {
	pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
	maxSilentLossMs: DEFAULT_POLL_INTERVAL_MS,
	backoff: { ...DEFAULT_BACKOFF_POLICY },
	historyPageSize: DEFAULT_HISTORY_PAGE_SIZE,
	maxHistoryPages: DEFAULT_MAX_HISTORY_PAGES,
	maxReconcilePasses: DEFAULT_MAX_RECONCILE_PASSES,
	agentName: "reference-client",
};

export function resolveReferencePolicy(
	input: ReferenceClientPolicyInput | undefined
): ReferenceClientPolicy {
	const pollIntervalMs = input?.pollIntervalMs ?? DEFAULT_REFERENCE_POLICY.pollIntervalMs;
	return {
		pollIntervalMs,
		maxSilentLossMs: input?.maxSilentLossMs ?? pollIntervalMs,
		backoff: {
			...DEFAULT_REFERENCE_POLICY.backoff,
			...(input?.backoff ?? {}),
		},
		historyPageSize: input?.historyPageSize ?? DEFAULT_REFERENCE_POLICY.historyPageSize,
		maxHistoryPages: input?.maxHistoryPages ?? DEFAULT_REFERENCE_POLICY.maxHistoryPages,
		maxReconcilePasses: input?.maxReconcilePasses ?? DEFAULT_REFERENCE_POLICY.maxReconcilePasses,
		agentName: input?.agentName ?? DEFAULT_REFERENCE_POLICY.agentName,
	};
}

/** Full-jitter exponential backoff: uniform in [0, min(max, base * 2^(attempt-1))]. */
export function fullJitterBackoff(
	attempt: number,
	policy: ReferenceBackoffPolicy = DEFAULT_BACKOFF_POLICY,
	random: () => number = Math.random
): number {
	const exponent = Math.max(0, attempt - 1);
	const ceiling = Math.min(policy.maxMs, policy.baseMs * 2 ** exponent);
	const unit = Math.min(1, Math.max(0, random()));
	return Math.floor(unit * ceiling);
}

export type McpClientErrorKind =
	| "unauthorized"
	| "forbidden"
	| "not_found"
	| "conflict"
	| "rate_limited"
	| "transient"
	| "protocol"
	| "validation";

export class McpClientError extends Error {
	readonly kind: McpClientErrorKind;
	readonly status: number | null;
	readonly code: number | null;

	constructor(
		kind: McpClientErrorKind,
		message: string,
		opts: Readonly<{ status?: number | null; code?: number | null }> = {}
	) {
		super(message);
		this.name = "McpClientError";
		this.kind = kind;
		this.status = opts.status ?? null;
		this.code = opts.code ?? null;
	}
}

export interface ClassifiedError {
	kind: McpClientErrorKind;
	message: string;
	status: number | null;
	code: number | null;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function classifyError(error: unknown): ClassifiedError {
	if (error instanceof McpClientError) {
		return {
			kind: error.kind,
			message: error.message,
			status: error.status,
			code: error.code,
		};
	}
	return {
		kind: "transient",
		message: errorMessage(error),
		status: null,
		code: null,
	};
}

function isAuthorizationError(kind: McpClientErrorKind): boolean {
	return kind === "unauthorized" || kind === "forbidden";
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapToolErrorCode(code: unknown): McpClientErrorKind {
	switch (code) {
		case "forbidden":
			return "forbidden";
		case "not_found":
			return "not_found";
		case "conflict":
			return "conflict";
		case "rate_limited":
			return "rate_limited";
		case "validation":
			return "validation";
		default:
			return "protocol";
	}
}

function httpError(status: number, payload: unknown): McpClientError {
	const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
	const code = error && typeof error.code === "number" ? error.code : null;
	const message =
		error && typeof error.message === "string"
			? error.message
			: `MCP request failed with HTTP ${status}`;
	if (status === 401) return new McpClientError("unauthorized", message, { status, code });
	if (status === 403 || code === -32003) {
		return new McpClientError("forbidden", message, { status, code });
	}
	if (status === 404 || code === -32002) {
		return new McpClientError("not_found", message, { status, code });
	}
	if (status === 429) return new McpClientError("rate_limited", message, { status, code });
	if (status >= 500) return new McpClientError("transient", message, { status, code });
	return new McpClientError("protocol", message, { status, code });
}

function rpcError(error: Record<string, unknown>): McpClientError {
	const code = typeof error.code === "number" ? error.code : null;
	const message = typeof error.message === "string" ? error.message : "MCP error";
	if (code === -32003) return new McpClientError("forbidden", message, { code });
	if (code === -32002) return new McpClientError("not_found", message, { code });
	return new McpClientError("protocol", message, { code });
}

function parseJsonRecord(text: string, label: string): Record<string, unknown> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new McpClientError("protocol", `${label} is not valid JSON`);
	}
	if (!isRecord(parsed)) throw new McpClientError("protocol", `${label} is not a JSON object`);
	return parsed;
}

// ---------------------------------------------------------------------------
// Persisted state
// ---------------------------------------------------------------------------

export interface PendingQuestion {
	commentId: string;
	issueId: string;
	askedAt: number;
	/**
	 * Comment immediately before the question in server order (the boundary). Comments at
	 * or before it are pre-question context, never replies; the question itself is filtered
	 * by ownSentCommentIds.
	 */
	boundaryCommentId: string | null;
	/** "established" once the question's position in server order is known. */
	boundaryStatus: "established" | "ambiguous";
	ambiguousReason: string | null;
}

export interface WorkStartEvent {
	at: number;
	tool: "start_work";
	sessionId: string;
	leaseId: string;
	cause: "new_work" | "expired_session";
}

export interface ResumeEvent {
	at: number;
	sessionId: string;
	leaseId: string;
	kind: "restored_live_lease" | "reclaimed_after_ownership_lost";
}

export interface WorkReleaseEvent {
	at: number;
	tool: "finish_work" | "end_agent";
	sessionId: string;
	leaseId: string | null;
	reason: string;
	ok: boolean;
	error: ClassifiedError | null;
}

export interface PersistedWork {
	started: boolean;
	sessionId: string | null;
	leaseId: string | null;
	lastObservedLeaseLive: boolean | null;
	startEvents: WorkStartEvent[];
	resumeEvents: ResumeEvent[];
	releaseEvents: WorkReleaseEvent[];
}

export interface LastScanAttempt {
	at: number;
	status: "complete" | "incomplete" | "unstable";
	reason: string | null;
	pages: number;
	total: number | null;
}

export type SubscriptionMode = "unknown" | "subscription" | "polling";

export interface PersistedReferenceClientState {
	version: 1;
	workspaceId: string;
	workspaceSlug: string;
	projectId: string;
	issueId: string;
	viewerId: string | null;
	issueUri: string;
	commentsUri: string;
	pendingQuestion: PendingQuestion | null;
	/** Comment IDs this client created for the pending work; never derived from authorId. */
	ownSentCommentIds: string[];
	/** Comment IDs this client has successfully processed/seen. */
	processedCommentIds: string[];
	lastSuccessfulReadAt: number | null;
	/** Last processed comment ID (the client's comment cursor), never a list_comments offset. */
	lastSuccessfulCommentCursor: string | null;
	work: PersistedWork;
	acceptedUris: string[];
	subscriptionMode: SubscriptionMode;
	lastDecision: ReferenceDecision | null;
	consecutiveFailures: number;
	lastScanAttempt: LastScanAttempt | null;
}

function createInitialState(
	workspaceId: string,
	workspaceSlug: string,
	projectId: string,
	issueId: string
): PersistedReferenceClientState {
	const issueUri = `projektor://projects/${projectId}/issues/${issueId}`;
	return {
		version: REFERENCE_CLIENT_STATE_VERSION,
		workspaceId,
		workspaceSlug,
		projectId,
		issueId,
		viewerId: null,
		issueUri,
		commentsUri: `${issueUri}/comments`,
		pendingQuestion: null,
		ownSentCommentIds: [],
		processedCommentIds: [],
		lastSuccessfulReadAt: null,
		lastSuccessfulCommentCursor: null,
		work: {
			started: false,
			sessionId: null,
			leaseId: null,
			lastObservedLeaseLive: null,
			startEvents: [],
			resumeEvents: [],
			releaseEvents: [],
		},
		acceptedUris: [],
		subscriptionMode: "unknown",
		lastDecision: null,
		consecutiveFailures: 0,
		lastScanAttempt: null,
	};
}

function requireString(record: Record<string, unknown>, key: string): string {
	const value = record[key];
	if (typeof value !== "string" || value.length === 0) {
		throw new Error(`Invalid reference client state: ${key} must be a non-empty string`);
	}
	return value;
}

function requireStringArray(record: Record<string, unknown>, key: string): string[] {
	const value = record[key];
	if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
		throw new Error(`Invalid reference client state: ${key} must be an array of strings`);
	}
	return value as string[];
}

function validateReferenceClientState(raw: unknown): PersistedReferenceClientState {
	if (!isRecord(raw)) throw new Error("Invalid reference client state: expected a JSON object");
	if (raw.version !== REFERENCE_CLIENT_STATE_VERSION) {
		throw new Error(
			`Invalid reference client state: unsupported version ${String(raw.version)} (expected ${REFERENCE_CLIENT_STATE_VERSION})`
		);
	}
	for (const key of [
		"workspaceId",
		"workspaceSlug",
		"projectId",
		"issueId",
		"issueUri",
		"commentsUri",
	]) {
		requireString(raw, key);
	}
	for (const key of ["ownSentCommentIds", "processedCommentIds", "acceptedUris"]) {
		requireStringArray(raw, key);
	}
	if (raw.viewerId !== null && typeof raw.viewerId !== "string") {
		throw new Error("Invalid reference client state: viewerId must be a string or null");
	}
	if (raw.lastSuccessfulReadAt !== null && typeof raw.lastSuccessfulReadAt !== "number") {
		throw new Error(
			"Invalid reference client state: lastSuccessfulReadAt must be a number or null"
		);
	}
	if (
		raw.lastSuccessfulCommentCursor !== null &&
		typeof raw.lastSuccessfulCommentCursor !== "string"
	) {
		throw new Error(
			"Invalid reference client state: lastSuccessfulCommentCursor must be a string or null"
		);
	}
	if (raw.pendingQuestion !== null) {
		if (!isRecord(raw.pendingQuestion)) {
			throw new Error("Invalid reference client state: pendingQuestion must be an object or null");
		}
		requireString(raw.pendingQuestion, "commentId");
		requireString(raw.pendingQuestion, "issueId");
		if (typeof raw.pendingQuestion.askedAt !== "number") {
			throw new Error("Invalid reference client state: pendingQuestion.askedAt must be a number");
		}
		// Boundary fields were added after the first persisted format. A state without them
		// predates the pre-question boundary fix: its saved cursor was already established
		// before the question was posted, so treat it as an established boundary.
		if (raw.pendingQuestion.boundaryStatus === undefined) {
			raw.pendingQuestion.boundaryStatus = "established";
			raw.pendingQuestion.boundaryCommentId =
				typeof raw.lastSuccessfulCommentCursor === "string"
					? raw.lastSuccessfulCommentCursor
					: null;
			raw.pendingQuestion.ambiguousReason = null;
		}
		if (
			raw.pendingQuestion.boundaryStatus !== "established" &&
			raw.pendingQuestion.boundaryStatus !== "ambiguous"
		) {
			throw new Error(
				"Invalid reference client state: pendingQuestion.boundaryStatus is not recognised"
			);
		}
		if (
			raw.pendingQuestion.boundaryCommentId !== null &&
			typeof raw.pendingQuestion.boundaryCommentId !== "string"
		) {
			throw new Error(
				"Invalid reference client state: pendingQuestion.boundaryCommentId must be a string or null"
			);
		}
		if (
			raw.pendingQuestion.ambiguousReason !== null &&
			typeof raw.pendingQuestion.ambiguousReason !== "string"
		) {
			throw new Error(
				"Invalid reference client state: pendingQuestion.ambiguousReason must be a string or null"
			);
		}
	}
	const work = raw.work;
	if (!isRecord(work)) throw new Error("Invalid reference client state: work must be an object");
	if (typeof work.started !== "boolean") {
		throw new Error("Invalid reference client state: work.started must be a boolean");
	}
	if (work.sessionId !== null && typeof work.sessionId !== "string") {
		throw new Error("Invalid reference client state: work.sessionId must be a string or null");
	}
	if (work.leaseId !== null && typeof work.leaseId !== "string") {
		throw new Error("Invalid reference client state: work.leaseId must be a string or null");
	}
	if (work.lastObservedLeaseLive !== null && typeof work.lastObservedLeaseLive !== "boolean") {
		throw new Error(
			"Invalid reference client state: work.lastObservedLeaseLive must be a boolean or null"
		);
	}
	if (!Array.isArray(work.startEvents) || !Array.isArray(work.resumeEvents)) {
		throw new Error("Invalid reference client state: work events must be arrays");
	}
	if (work.releaseEvents === undefined) work.releaseEvents = [];
	if (!Array.isArray(work.releaseEvents)) {
		throw new Error("Invalid reference client state: work.releaseEvents must be an array");
	}
	if (!["unknown", "subscription", "polling"].includes(String(raw.subscriptionMode))) {
		throw new Error("Invalid reference client state: subscriptionMode is not recognised");
	}
	if (typeof raw.consecutiveFailures !== "number" || raw.consecutiveFailures < 0) {
		throw new Error(
			"Invalid reference client state: consecutiveFailures must be a non-negative number"
		);
	}
	if (raw.lastDecision !== null && !isRecord(raw.lastDecision)) {
		throw new Error("Invalid reference client state: lastDecision must be an object or null");
	}
	if (raw.lastScanAttempt !== null && !isRecord(raw.lastScanAttempt)) {
		throw new Error("Invalid reference client state: lastScanAttempt must be an object or null");
	}
	return raw as unknown as PersistedReferenceClientState;
}

export function serializeReferenceClientState(state: PersistedReferenceClientState): string {
	return JSON.stringify(state);
}

export function deserializeReferenceClientState(serialized: string): PersistedReferenceClientState {
	let parsed: unknown;
	try {
		parsed = JSON.parse(serialized);
	} catch {
		throw new Error("Invalid reference client state: not valid JSON");
	}
	return validateReferenceClientState(parsed);
}

// ---------------------------------------------------------------------------
// Decision output and evidence
// ---------------------------------------------------------------------------

export type DecisionKind = "continue" | "wait" | "stop";

export interface CommentEvidence {
	id: string;
	authorId: string | null;
	authorKind: string | null;
	agentSessionId: string | null;
	source: "resource" | "history_scan";
}

export interface ScanEvidence {
	required: boolean;
	status: "not_required" | "complete" | "incomplete" | "unstable";
	reason: string | null;
	pages: number;
	total: number | null;
	consistencyReads: number;
	detail: Record<string, unknown> | null;
	error: ClassifiedError | null;
}

export interface AssignmentEvidence {
	checked: boolean;
	viewerAssigned: boolean;
	assigneeIds: string[];
	status: string | null;
	statusCategory: string | null;
	/** Server-computed closure (status category or legacy key); the client never guesses. */
	closed: boolean | null;
	updatedAt: number | null;
}

export interface LiveLeaseEvidence {
	id: string;
	agentSessionId: string | null;
	live: boolean | null;
	issueRef: string | null;
	claimedAt: number | null;
}

export interface LeaseEvidence {
	checked: boolean;
	live: LiveLeaseEvidence[];
	mine: LiveLeaseEvidence | null;
	heldByAnother: boolean;
}

export interface OwnershipAttempt {
	tool: "start_work";
	ok: boolean;
	error: ClassifiedError | null;
}

export interface OwnershipRevalidation {
	checked: boolean;
	ok: boolean;
	reason: string | null;
	assignment: AssignmentEvidence;
	live: LiveLeaseEvidence[];
	expectedLeaseLive: boolean;
	error: ClassifiedError | null;
}

export interface CleanupAttempt {
	tool: "finish_work" | "end_agent";
	ok: boolean;
	error: ClassifiedError | null;
}

export interface CleanupEvidence {
	reason: string;
	attempts: CleanupAttempt[];
	released: boolean;
	sessionId: string | null;
	leaseId: string | null;
}

export interface OwnershipEvidence {
	workStartedBefore: boolean;
	workStartedAfter: boolean;
	existingLeaseUsed: boolean;
	attempt: OwnershipAttempt | null;
	/** Fresh issue + live-lease read performed after start_work, before continuing. */
	revalidation: OwnershipRevalidation | null;
	/** finish_work/end_agent release of an owned session on a stop or failed revalidation. */
	cleanup: CleanupEvidence | null;
}

export interface SubscriptionEvidence {
	mode: SubscriptionMode;
	acceptedUris: string[];
	freshReadAfterAck: boolean;
	listenError: ClassifiedError | null;
}

export interface RetryEvidence {
	attempt: number;
	retryAllowed: boolean;
	delayMs: number | null;
	fallback: string | null;
}

export interface PollingEvidence {
	intervalMs: number;
	maxSilentLossMs: number;
	readCost: typeof REFERENCE_POLL_READ_COST;
}

export interface ReadsEvidence {
	issueResource: number;
	commentsResource: number;
	leases: number;
	historyScanPages: number;
	historyScanConsistencyReads: number;
	ownershipCalls: number;
	cleanupCalls: number;
	totalMcpCalls: number;
}

export interface NotificationEvidence {
	queuedUris: string[];
	coalescedPasses: number;
	pendingAfter: number;
}

export interface DecisionEvidence {
	viewerId: string | null;
	pendingQuestion: PendingQuestion | null;
	newCommentIds: string[];
	newComments: CommentEvidence[];
	filtered: {
		ownSentIds: string[];
		alreadyProcessedIds: string[];
		pendingQuestionId: string | null;
	};
	scan: ScanEvidence;
	assignment: AssignmentEvidence;
	lease: LeaseEvidence;
	ownership: OwnershipEvidence;
	subscription: SubscriptionEvidence;
	retry: RetryEvidence;
	polling: PollingEvidence;
	nextCheckAt: number | null;
	reads: ReadsEvidence;
	reconcile: { trigger: string; pass: number; settled: boolean };
	notification: NotificationEvidence;
	error: ClassifiedError | null;
}

export interface ReferenceDecision {
	kind: DecisionKind;
	reason: string;
	at: number;
	evidence: DecisionEvidence;
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

export type ReferenceSubscriptionEvent = { type: "updated"; uri: string } | { type: "complete" };

export interface ReferenceSubscription {
	readonly acceptedUris: string[];
	nextNotification(): Promise<ReferenceSubscriptionEvent>;
	close(): Promise<void>;
}

export interface ReferenceMcpTransport {
	readResource(uri: string): Promise<Record<string, unknown>>;
	callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
	openSubscription(uris: string[]): Promise<ReferenceSubscription>;
}

export interface HttpMcpReferenceTransportOptions {
	origin: string;
	workspaceId: string;
	workspaceSlug: string;
	token: string;
	fetch?: (input: string, init?: RequestInit) => Promise<Response>;
	subscriptionId?: number;
}

const MODERN_PROTOCOL_VERSION = "2026-07-28";

function modernMeta(): Record<string, unknown> {
	return {
		"io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
		"io.modelcontextprotocol/clientInfo": { name: "projektor-reference-client", version: "1.0.0" },
		"io.modelcontextprotocol/clientCapabilities": {},
	};
}

class SseMessageReader {
	private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
	private readonly decoder = new TextDecoder();
	private buffer = "";
	private queue: unknown[] = [];

	constructor(body: ReadableStream<Uint8Array>) {
		this.reader = body.getReader();
	}

	private drain(): void {
		let index = this.buffer.indexOf("\n\n");
		while (index !== -1) {
			const block = this.buffer.slice(0, index);
			this.buffer = this.buffer.slice(index + 2);
			const data = block
				.split("\n")
				.filter((line) => line.startsWith("data:"))
				.map((line) => line.slice("data:".length).trimStart())
				.join("\n");
			if (data.length > 0) {
				let parsed: unknown;
				try {
					parsed = JSON.parse(data);
				} catch {
					throw new McpClientError("protocol", "SSE message is not valid JSON");
				}
				this.queue.push(parsed);
			}
			index = this.buffer.indexOf("\n\n");
		}
	}

	async next(): Promise<unknown | null> {
		while (true) {
			this.drain();
			if (this.queue.length > 0) return this.queue.shift();
			const result = await this.reader.read();
			if (result.done) {
				this.buffer += this.decoder.decode();
				this.drain();
				if (this.queue.length > 0) return this.queue.shift();
				return null;
			}
			this.buffer += this.decoder.decode(result.value, { stream: true });
		}
	}

	async cancel(): Promise<void> {
		try {
			await this.reader.cancel();
		} catch {
			// The stream may already be closed.
		}
	}
}

class HttpReferenceSubscription implements ReferenceSubscription {
	readonly acceptedUris: string[];
	private closed = false;

	constructor(
		private readonly reader: SseMessageReader,
		private readonly abort: AbortController,
		acceptedUris: string[]
	) {
		this.acceptedUris = acceptedUris;
	}

	async nextNotification(): Promise<ReferenceSubscriptionEvent> {
		if (this.closed) return { type: "complete" };
		while (true) {
			let message: unknown;
			try {
				message = await this.reader.next();
			} catch (error) {
				throw new McpClientError("transient", `subscription stream failed: ${errorMessage(error)}`);
			}
			if (message === null) {
				this.closed = true;
				return { type: "complete" };
			}
			if (!isRecord(message)) continue;
			if (message.method === "notifications/resources/updated") {
				const params = isRecord(message.params) ? message.params : {};
				if (typeof params.uri === "string") return { type: "updated", uri: params.uri };
				continue;
			}
			if (message.method === "notifications/subscriptions/acknowledged") continue;
			if (Object.hasOwn(message, "id") && Object.hasOwn(message, "result")) {
				this.closed = true;
				return { type: "complete" };
			}
		}
	}

	async close(): Promise<void> {
		if (this.closed) {
			await this.reader.cancel();
			return;
		}
		this.closed = true;
		try {
			this.abort.abort();
		} catch {
			// Already aborted.
		}
		await this.reader.cancel();
	}
}

/**
 * The real transport: MCP 2026-07-28 Streamable HTTP against `/mcp/{workspaceId}` with
 * the same auth and modern headers the connection guide documents. Tests wrap it to
 * inject notifications, disconnects and races, but never stub resources or tools.
 */
export class HttpMcpReferenceTransport implements ReferenceMcpTransport {
	private readonly origin: string;
	private readonly workspaceId: string;
	private readonly workspaceSlug: string;
	private readonly token: string;
	private readonly fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
	private nextRequestId = 1;
	private nextSubscriptionId: number;

	constructor(options: HttpMcpReferenceTransportOptions) {
		this.origin = options.origin.replace(/\/+$/, "");
		this.workspaceId = options.workspaceId;
		this.workspaceSlug = options.workspaceSlug;
		this.token = options.token;
		this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
		this.nextSubscriptionId = options.subscriptionId ?? 9;
	}

	private headers(method: string, name?: string): Headers {
		const headers = new Headers({
			Authorization: `Bearer ${this.token}`,
			"X-Workspace-Slug": this.workspaceSlug,
			"Content-Type": "application/json",
			"MCP-Protocol-Version": MODERN_PROTOCOL_VERSION,
			"Mcp-Method": method,
		});
		if (name !== undefined) headers.set("Mcp-Name", name);
		return headers;
	}

	private async post(
		method: string,
		params: Record<string, unknown>,
		name?: string
	): Promise<Record<string, unknown>> {
		const id = this.nextRequestId++;
		let response: Response;
		try {
			response = await this.fetchImpl(`${this.origin}/mcp/${this.workspaceId}`, {
				method: "POST",
				headers: this.headers(method, name),
				body: JSON.stringify({
					jsonrpc: "2.0",
					id,
					method,
					params: { ...params, _meta: modernMeta() },
				}),
			});
		} catch (error) {
			throw new McpClientError("transient", `MCP request failed: ${errorMessage(error)}`);
		}
		let payload: unknown = null;
		try {
			payload = await response.json();
		} catch {
			// Non-JSON error responses are reported through the HTTP status below.
		}
		if (!response.ok) throw httpError(response.status, payload);
		if (!isRecord(payload)) throw new McpClientError("protocol", "MCP response is not an object");
		if (isRecord(payload.error)) throw rpcError(payload.error);
		if (!isRecord(payload.result)) {
			throw new McpClientError("protocol", "MCP response has no result");
		}
		return payload.result;
	}

	async readResource(uri: string): Promise<Record<string, unknown>> {
		const result = await this.post("resources/read", { uri }, uri);
		const contents = result.contents;
		if (
			!Array.isArray(contents) ||
			!isRecord(contents[0]) ||
			typeof contents[0].text !== "string"
		) {
			throw new McpClientError("protocol", "resources/read returned no text content");
		}
		return parseJsonRecord(contents[0].text, "resources/read payload");
	}

	async callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
		const result = await this.post("tools/call", { name, arguments: args }, name);
		const content = result.content;
		if (!Array.isArray(content) || !isRecord(content[0]) || typeof content[0].text !== "string") {
			throw new McpClientError("protocol", `tools/call ${name} returned no text content`);
		}
		const parsed = parseJsonRecord(content[0].text, `tools/call ${name} result`);
		if (result.isError === true) {
			const toolError = isRecord(parsed.error) ? parsed.error : null;
			const code = toolError?.code;
			const message =
				typeof toolError?.message === "string" ? toolError.message : `tool ${name} failed`;
			throw new McpClientError(mapToolErrorCode(code), message, {
				code: typeof code === "number" ? code : null,
			});
		}
		return parsed;
	}

	async openSubscription(uris: string[]): Promise<ReferenceSubscription> {
		const id = this.nextSubscriptionId++;
		const abort = new AbortController();
		let response: Response;
		try {
			response = await this.fetchImpl(`${this.origin}/mcp/${this.workspaceId}`, {
				method: "POST",
				headers: this.headers("subscriptions/listen"),
				signal: abort.signal,
				body: JSON.stringify({
					jsonrpc: "2.0",
					id,
					method: "subscriptions/listen",
					params: { _meta: modernMeta(), notifications: { resourceSubscriptions: uris } },
				}),
			});
		} catch (error) {
			throw new McpClientError("transient", `subscription request failed: ${errorMessage(error)}`);
		}
		if (!response.ok) {
			let payload: unknown = null;
			try {
				payload = await response.json();
			} catch {
				// Reported through the status.
			}
			abort.abort();
			throw httpError(response.status, payload);
		}
		const contentType = response.headers.get("content-type") ?? "";
		if (!response.body || !contentType.includes("text/event-stream")) {
			abort.abort();
			throw new McpClientError("protocol", "subscriptions/listen returned no SSE stream");
		}
		const reader = new SseMessageReader(response.body);
		let first: unknown;
		try {
			first = await reader.next();
		} catch (error) {
			abort.abort();
			await reader.cancel();
			throw error instanceof McpClientError
				? error
				: new McpClientError("transient", `subscription stream failed: ${errorMessage(error)}`);
		}
		if (!isRecord(first) || first.method !== "notifications/subscriptions/acknowledged") {
			abort.abort();
			await reader.cancel();
			throw new McpClientError(
				first === null ? "transient" : "protocol",
				first === null
					? "subscription stream ended before acknowledgement"
					: "subscription stream did not start with acknowledgement"
			);
		}
		const params = isRecord(first.params) ? first.params : {};
		const notifications = isRecord(params.notifications) ? params.notifications : {};
		const acceptedRaw = notifications.resourceSubscriptions;
		const accepted = Array.isArray(acceptedRaw)
			? acceptedRaw.filter((uri): uri is string => typeof uri === "string")
			: [];
		return new HttpReferenceSubscription(reader, abort, accepted);
	}
}

export function createMcpReferenceTransport(
	options: HttpMcpReferenceTransportOptions
): HttpMcpReferenceTransport {
	return new HttpMcpReferenceTransport(options);
}

// ---------------------------------------------------------------------------
// Payload parsing
// ---------------------------------------------------------------------------

interface ResourceComment {
	id: string;
	authorId: string | null;
	authorKind: string | null;
	agentSessionId: string | null;
}

interface IssueResourcePayload {
	viewer: string;
	issue: {
		id: string;
		projectId: string | null;
		status: string | null;
		statusCategory: string | null;
		closed: boolean;
		assigneeIds: string[];
		updatedAt: number | null;
	};
}

interface CommentsResourcePayload {
	viewer: string;
	cursor: string | null;
	truncated: boolean;
	comments: ResourceComment[];
	issueId: string | null;
	projectId: string | null;
}

interface ListCommentsPage {
	items: Array<Record<string, unknown>>;
	next: string | null;
	total: number;
	truncated: boolean;
}

function parseIssueResource(raw: Record<string, unknown>): IssueResourcePayload {
	const viewer = typeof raw.viewer === "string" ? raw.viewer : null;
	const issueRaw = isRecord(raw.issue) ? raw.issue : null;
	if (!viewer || !issueRaw) {
		throw new McpClientError("protocol", "issue resource payload is missing viewer or issue");
	}
	const id = typeof issueRaw.id === "string" ? issueRaw.id : null;
	if (!id) throw new McpClientError("protocol", "issue resource has no issue id");
	const assigneeIds: string[] = [];
	if (Array.isArray(issueRaw.assignees)) {
		for (const entry of issueRaw.assignees) {
			if (typeof entry === "string") assigneeIds.push(entry);
			else if (isRecord(entry) && typeof entry.id === "string") assigneeIds.push(entry.id);
		}
	}
	if (assigneeIds.length === 0 && typeof issueRaw.assigneeId === "string") {
		assigneeIds.push(issueRaw.assigneeId);
	}
	const status = typeof issueRaw.status === "string" ? issueRaw.status : null;
	const statusCategory =
		typeof issueRaw.statusCategory === "string" ? issueRaw.statusCategory : null;
	if (issueRaw.closed !== undefined && typeof issueRaw.closed !== "boolean") {
		throw new McpClientError("protocol", "issue resource closed field is not a boolean");
	}
	// The resource computes `closed` from the status category or the legacy key with the
	// same service rule the issue service uses. Only a payload from an older server that
	// does not carry the field falls back to the two legacy keys.
	const closed =
		typeof issueRaw.closed === "boolean"
			? issueRaw.closed
			: status === "done" || status === "cancelled";
	return {
		viewer,
		issue: {
			id,
			projectId: typeof issueRaw.projectId === "string" ? issueRaw.projectId : null,
			status,
			statusCategory,
			closed,
			assigneeIds: [...new Set(assigneeIds)],
			updatedAt: typeof issueRaw.updatedAt === "number" ? issueRaw.updatedAt : null,
		},
	};
}

function parseCommentsResource(raw: Record<string, unknown>): CommentsResourcePayload {
	const viewer = typeof raw.viewer === "string" ? raw.viewer : null;
	if (!viewer) throw new McpClientError("protocol", "comments resource payload is missing viewer");
	if (raw.cursor !== null && raw.cursor !== undefined && typeof raw.cursor !== "string") {
		throw new McpClientError("protocol", "comments resource cursor is not a string or null");
	}
	const cursor = typeof raw.cursor === "string" ? raw.cursor : null;
	if (!Array.isArray(raw.comments)) {
		throw new McpClientError("protocol", "comments resource payload is missing comments");
	}
	const comments: ResourceComment[] = raw.comments.map((entry) => {
		if (!isRecord(entry) || typeof entry.id !== "string") {
			throw new McpClientError("protocol", "comments resource item has no id");
		}
		return {
			id: entry.id,
			authorId: typeof entry.authorId === "string" ? entry.authorId : null,
			authorKind: typeof entry.authorKind === "string" ? entry.authorKind : null,
			agentSessionId: typeof entry.agentSessionId === "string" ? entry.agentSessionId : null,
		};
	});
	const issueRaw = isRecord(raw.issue) ? raw.issue : null;
	return {
		viewer,
		cursor,
		truncated: raw.truncated === true,
		comments,
		issueId: issueRaw && typeof issueRaw.id === "string" ? issueRaw.id : null,
		projectId: issueRaw && typeof issueRaw.projectId === "string" ? issueRaw.projectId : null,
	};
}

function parseLiveLeases(raw: Record<string, unknown>): LiveLeaseEvidence[] {
	if (!Array.isArray(raw.items)) {
		throw new McpClientError("protocol", "list_issue_leases returned no items array");
	}
	const leases: LiveLeaseEvidence[] = [];
	for (const entry of raw.items) {
		if (!isRecord(entry) || typeof entry.id !== "string") {
			throw new McpClientError("protocol", "list_issue_leases item has no id");
		}
		const live = typeof entry.live === "boolean" ? entry.live : null;
		if (live === false) continue;
		leases.push({
			id: entry.id,
			agentSessionId: typeof entry.agentSessionId === "string" ? entry.agentSessionId : null,
			live,
			issueRef: typeof entry.issueRef === "string" ? entry.issueRef : null,
			claimedAt: typeof entry.claimedAt === "number" ? entry.claimedAt : null,
		});
	}
	return leases;
}

function parseListCommentsPage(raw: Record<string, unknown>): ListCommentsPage {
	if (!Array.isArray(raw.items)) {
		throw new McpClientError("protocol", "list_comments returned no items array");
	}
	const items: Array<Record<string, unknown>> = [];
	for (const item of raw.items) {
		if (!isRecord(item))
			throw new McpClientError("protocol", "list_comments item is not an object");
		items.push(item);
	}
	const next =
		typeof raw.next === "string"
			? raw.next
			: typeof raw.next === "number"
				? String(raw.next)
				: null;
	if (typeof raw.total !== "number") {
		throw new McpClientError("protocol", "list_comments returned no total");
	}
	return { items, next, total: raw.total, truncated: raw.truncated === true };
}

function resourceCommentEvidence(comment: ResourceComment): CommentEvidence {
	return {
		id: comment.id,
		authorId: comment.authorId,
		authorKind: comment.authorKind,
		agentSessionId: comment.agentSessionId,
		source: "resource",
	};
}

function scanItemEvidence(
	item: Record<string, unknown>,
	resourceById: Map<string, ResourceComment>
): CommentEvidence {
	if (typeof item.id !== "string") {
		throw new McpClientError("protocol", "list_comments item has no id");
	}
	const resource = resourceById.get(item.id);
	return {
		id: item.id,
		authorId: resource?.authorId ?? null,
		authorKind:
			resource?.authorKind ?? (typeof item.author_kind === "string" ? item.author_kind : null),
		agentSessionId:
			resource?.agentSessionId ??
			(typeof item.agentSessionId === "string" ? item.agentSessionId : null),
		source: "history_scan",
	};
}

type HistoryScanResult =
	| {
			status: "complete";
			comments: CommentEvidence[];
			pages: number;
			total: number;
			consistencyReads: number;
			detail: Record<string, unknown> | null;
			error: ClassifiedError | null;
	  }
	| {
			status: "incomplete" | "unstable";
			reason: string;
			pages: number;
			total: number | null;
			consistencyReads: number;
			detail: Record<string, unknown> | null;
			error: ClassifiedError | null;
	  };

function scanEvidenceFromResult(result: HistoryScanResult): ScanEvidence {
	return {
		required: true,
		status: result.status,
		reason: result.status === "complete" ? null : result.reason,
		pages: result.pages,
		total: result.total,
		consistencyReads: result.consistencyReads,
		detail: result.detail,
		error: result.error,
	};
}

interface PassCounters extends ReadsEvidence {}

function emptyPassCounters(): PassCounters {
	return {
		issueResource: 0,
		commentsResource: 0,
		leases: 0,
		historyScanPages: 0,
		historyScanConsistencyReads: 0,
		ownershipCalls: 0,
		cleanupCalls: 0,
		totalMcpCalls: 0,
	};
}

interface CommitResult {
	seenIds: string[];
	seenCursor: string | null;
	boundaryResolved: boolean;
	boundaryCommentId: string | null;
}

/**
 * A decided outcome plus the state mutation it is allowed to apply. Read-only outcomes
 * (waits for a lease, scan failure, pass limit) carry commit=false, so processed IDs and
 * the cursor only move together with the decision delivered to the caller.
 */
interface DecisionPlan {
	decision: ReferenceDecision;
	commit: boolean;
	commitResult: CommitResult | null;
	retryEffect: "clean" | "backoff" | "neutral";
	retryAttempt: number;
	advanceRead: boolean;
	settled: boolean;
}

interface PlanOptions {
	commit: boolean;
	commitResult: CommitResult | null;
	advanceRead: boolean;
	settled: boolean;
}

interface StopOptions extends PlanOptions {
	clean: boolean;
	error?: ClassifiedError | null;
	fallback?: string;
}

const STOP_NO_COMMIT: PlanOptions = {
	commit: false,
	commitResult: null,
	advanceRead: false,
	settled: false,
};
const STOP_NO_COMMIT_SETTLED: PlanOptions = {
	commit: false,
	commitResult: null,
	advanceRead: false,
	settled: true,
};

interface CompleteRead {
	at: number;
	evidence: DecisionEvidence;
	counters: PassCounters;
	assignment: AssignmentEvidence;
	newComments: CommentEvidence[];
	seenIds: string[];
	seenCursor: string | null;
	scanResult: HistoryScanResult | null;
	liveLeases: LiveLeaseEvidence[];
	mine: LiveLeaseEvidence | null;
	heldByAnother: boolean;
	classificationAllowed: boolean;
	boundaryAmbiguous: boolean;
	boundaryAmbiguousReason: string | null;
	boundaryResolved: boolean;
	boundaryCommentId: string | null;
}

type ReadOutcome = { ok: true; read: CompleteRead } | { ok: false; plan: DecisionPlan };

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface ReferenceClientCreateOptions {
	transport: ReferenceMcpTransport;
	workspaceId: string;
	workspaceSlug: string;
	projectId: string;
	issueId: string;
	policy?: ReferenceClientPolicyInput;
	now?: () => number;
	random?: () => number;
}

export interface ReferenceClientRestoreOptions {
	transport: ReferenceMcpTransport;
	state: string | PersistedReferenceClientState;
	policy?: ReferenceClientPolicyInput;
	now?: () => number;
	random?: () => number;
}

export interface SubscribeResult {
	acceptedUris: string[];
	session: ReferenceSubscription | null;
	decision: ReferenceDecision;
}

export class ReferenceClient {
	private readonly transport: ReferenceMcpTransport;
	private readonly policy: ReferenceClientPolicy;
	private readonly now: () => number;
	private readonly random: () => number;
	private readonly state: PersistedReferenceClientState;
	private readonly decisionHistory: ReferenceDecision[] = [];
	private readonly queuedUris = new Set<string>();
	private currentSubscription: ReferenceSubscription | null = null;
	private pendingListenError: ClassifiedError | null = null;
	private canLogRestoredResume: boolean;

	private constructor(
		transport: ReferenceMcpTransport,
		state: PersistedReferenceClientState,
		policy: ReferenceClientPolicy,
		now: () => number,
		random: () => number,
		restoredFromState: boolean
	) {
		this.transport = transport;
		this.state = state;
		this.policy = policy;
		this.now = now;
		this.random = random;
		this.canLogRestoredResume = restoredFromState;
	}

	static create(options: ReferenceClientCreateOptions): ReferenceClient {
		const state = createInitialState(
			options.workspaceId,
			options.workspaceSlug,
			options.projectId,
			options.issueId
		);
		return new ReferenceClient(
			options.transport,
			state,
			resolveReferencePolicy(options.policy),
			options.now ?? (() => Date.now()),
			options.random ?? Math.random,
			false
		);
	}

	static restore(options: ReferenceClientRestoreOptions): ReferenceClient {
		const state =
			typeof options.state === "string"
				? deserializeReferenceClientState(options.state)
				: validateReferenceClientState(options.state);
		return new ReferenceClient(
			options.transport,
			state,
			resolveReferencePolicy(options.policy),
			options.now ?? (() => Date.now()),
			options.random ?? Math.random,
			true
		);
	}

	get workStarted(): boolean {
		return this.state.work.started;
	}

	get pendingQuestion(): PendingQuestion | null {
		return this.state.pendingQuestion ? { ...this.state.pendingQuestion } : null;
	}

	get decisionLog(): readonly ReferenceDecision[] {
		return this.decisionHistory;
	}

	/** URIs marked dirty by notifications that have not been consumed yet. */
	get pendingNotificationCount(): number {
		return this.queuedUris.size;
	}

	exportState(): PersistedReferenceClientState {
		return deserializeReferenceClientState(this.serialize());
	}

	serialize(): string {
		return serializeReferenceClientState(this.state);
	}

	pollingPolicy(): {
		intervalMs: number;
		maxSilentLossMs: number;
		readCost: typeof REFERENCE_POLL_READ_COST;
		nextCheckAt: number | null;
	} {
		return {
			intervalMs: this.policy.pollIntervalMs,
			maxSilentLossMs: this.policy.maxSilentLossMs,
			readCost: REFERENCE_POLL_READ_COST,
			nextCheckAt: this.state.lastDecision?.evidence.nextCheckAt ?? null,
		};
	}

	/**
	 * Ask the pending question as the authenticated user. A fresh comments read after
	 * add_comment locates the question in server order; every comment before it is
	 * pre-question context and never a reply. The question itself stays filtered by its
	 * own comment ID. If the question's position cannot be established (for example the
	 * resource window is truncated or the question is missing), the client records an
	 * ambiguous boundary and reconciliation waits instead of starting work.
	 */
	async askQuestion(body: string): Promise<{ commentId: string }> {
		await this.ensureBaseline();
		const result = await this.transport.callTool("add_comment", {
			issueId: this.state.issueId,
			body,
		});
		if (typeof result.id !== "string" || result.id.length === 0) {
			throw new McpClientError("protocol", "add_comment returned no comment id");
		}
		const commentId = result.id;
		this.state.pendingQuestion = {
			commentId,
			issueId: this.state.issueId,
			askedAt: this.now(),
			boundaryCommentId: null,
			boundaryStatus: "ambiguous",
			ambiguousReason: "question_boundary_not_established",
		};
		if (!this.state.ownSentCommentIds.includes(commentId)) {
			this.state.ownSentCommentIds.push(commentId);
		}
		await this.establishQuestionBoundary(commentId);
		return { commentId };
	}

	private async establishQuestionBoundary(commentId: string): Promise<void> {
		try {
			const payload = parseCommentsResource(
				await this.transport.readResource(this.state.commentsUri)
			);
			if (this.state.viewerId !== null && payload.viewer !== this.state.viewerId) {
				throw new McpClientError("protocol", "comments resource viewer changed");
			}
			if (payload.issueId !== null && payload.issueId !== this.state.issueId) {
				throw new McpClientError("protocol", "comments resource did not match the persisted issue");
			}
			if (payload.projectId !== null && payload.projectId !== this.state.projectId) {
				throw new McpClientError(
					"protocol",
					"comments resource did not match the persisted project"
				);
			}
			const index = payload.comments.findIndex((comment) => comment.id === commentId);
			if (index === -1) {
				this.state.pendingQuestion = {
					...(this.state.pendingQuestion as PendingQuestion),
					boundaryCommentId: null,
					boundaryStatus: "ambiguous",
					ambiguousReason: payload.truncated
						? "question_missing_from_truncated_comment_window"
						: "question_missing_from_comment_window",
				};
				return;
			}
			const boundaryCommentId = index > 0 ? payload.comments[index - 1].id : null;
			const processed = new Set(this.state.processedCommentIds);
			for (const comment of payload.comments.slice(0, index)) processed.add(comment.id);
			this.state.processedCommentIds = [...processed];
			this.state.lastSuccessfulCommentCursor = boundaryCommentId;
			this.state.lastSuccessfulReadAt = this.now();
			this.state.viewerId = payload.viewer;
			this.state.pendingQuestion = {
				...(this.state.pendingQuestion as PendingQuestion),
				boundaryCommentId,
				boundaryStatus: "established",
				ambiguousReason: null,
			};
		} catch (error) {
			const classified = classifyError(error);
			this.state.pendingQuestion = {
				...(this.state.pendingQuestion as PendingQuestion),
				boundaryCommentId: null,
				boundaryStatus: "ambiguous",
				ambiguousReason:
					classified.kind === "protocol"
						? "question_boundary_identity_or_protocol_error"
						: "question_boundary_read_failed",
			};
		}
	}

	async subscribe(uris?: string[]): Promise<SubscribeResult> {
		await this.closeSubscription();
		const desired = uris ?? [this.state.issueUri, this.state.commentsUri];
		let session: ReferenceSubscription | null = null;
		let listenError: ClassifiedError | null = null;
		try {
			session = await this.transport.openSubscription(desired);
			this.currentSubscription = session;
			this.state.acceptedUris = [...session.acceptedUris];
			this.state.subscriptionMode = session.acceptedUris.length > 0 ? "subscription" : "polling";
		} catch (error) {
			listenError = classifyError(error);
			this.state.acceptedUris = [];
			this.state.subscriptionMode = "polling";
		}
		if (session && session.acceptedUris.length === 0) {
			await this.closeSubscription();
		}
		this.pendingListenError = listenError;
		// A fresh read is required after every acknowledgement (and after every reconnect).
		const decision = await this.reconcile("subscribe_ack");
		const acceptedUris = [...this.state.acceptedUris];
		return {
			acceptedUris,
			session: acceptedUris.length > 0 ? this.currentSubscription : null,
			decision,
		};
	}

	async reconnect(uris?: string[]): Promise<SubscribeResult> {
		await this.closeSubscription();
		return this.subscribe(uris);
	}

	async closeSubscription(): Promise<void> {
		const session = this.currentSubscription;
		this.currentSubscription = null;
		if (!session) return;
		try {
			await session.close();
		} catch {
			// The stream may already have ended.
		}
	}

	/** Mark a notification dirty; duplicate notifications for a URI coalesce. */
	notify(uri: string): void {
		const desired = uri === this.state.issueUri || uri === this.state.commentsUri;
		if (!desired) return;
		if (this.state.acceptedUris.length > 0 && !this.state.acceptedUris.includes(uri)) return;
		this.queuedUris.add(uri);
	}

	async drainNotifications(trigger = "notification"): Promise<ReferenceDecision | null> {
		if (this.queuedUris.size === 0) return null;
		return this.reconcile(trigger);
	}

	async pollTick(): Promise<ReferenceDecision> {
		return this.reconcile("poll");
	}

	/** Read a real subscription to completion/end, reconciling each notification in turn. */
	async pumpSubscription(
		session: ReferenceSubscription,
		onDecision?: (decision: ReferenceDecision) => void
	): Promise<void> {
		while (true) {
			const event = await session.nextNotification();
			if (event.type === "complete") return;
			this.notify(event.uri);
			const decision = await this.drainNotifications("notification");
			if (decision) onDecision?.(decision);
		}
	}

	async reconcile(trigger = "manual"): Promise<ReferenceDecision> {
		const restoredResumePending = this.canLogRestoredResume;
		const accumulated = new Map<string, CommentEvidence>();
		let pass = 1;
		let nextTrigger = trigger;
		let queued = this.takeQueuedUris();
		while (true) {
			const outcome = await this.readState(nextTrigger, pass, queued);
			if (!outcome.ok) {
				this.applyAccumulatedEvidence(outcome.plan.decision.evidence, accumulated);
				const decision = this.finalizePlan(outcome.plan, pass);
				this.canLogRestoredResume = false;
				return decision;
			}
			const read = outcome.read;
			for (const comment of read.newComments) {
				if (!accumulated.has(comment.id)) accumulated.set(comment.id, comment);
			}
			if (this.queuedUris.size > 0) {
				if (pass >= this.policy.maxReconcilePasses) {
					this.applyAccumulatedEvidence(read.evidence, accumulated);
					const plan = this.planBackoff(
						"notification_pending",
						read.at,
						read.evidence,
						{ commit: false, commitResult: null, advanceRead: false, settled: false },
						null,
						"wait_for_settled_read"
					);
					const decision = this.finalizePlan(plan, pass);
					this.canLogRestoredResume = false;
					return decision;
				}
				// The read was invalidated by a notification that arrived while it was in
				// flight. Record it for diagnostics only: no work start, no processed ID or
				// cursor advance, no failure-counter change. Re-read before deciding.
				const provisional = this.buildProvisionalDecision(read.evidence, read.at);
				this.recordProvisional(provisional, pass);
				queued = this.takeQueuedUris();
				pass++;
				nextTrigger = "notification";
				continue;
			}
			const plan = await this.decide(read, accumulated, restoredResumePending);
			const decision = this.finalizePlan(plan, pass);
			this.canLogRestoredResume = false;
			return decision;
		}
	}

	private takeQueuedUris(): string[] {
		const queued = [...this.queuedUris];
		this.queuedUris.clear();
		return queued;
	}

	private applyAccumulatedEvidence(
		evidence: DecisionEvidence,
		accumulated: Map<string, CommentEvidence>
	): void {
		if (accumulated.size === 0) return;
		const comments = [...accumulated.values()];
		evidence.newComments = comments;
		evidence.newCommentIds = comments.map((comment) => comment.id);
	}

	private buildProvisionalDecision(evidence: DecisionEvidence, at: number): ReferenceDecision {
		evidence.retry = {
			attempt: this.state.consecutiveFailures,
			retryAllowed: true,
			delayMs: null,
			fallback: "wait_for_settled_read",
		};
		evidence.reconcile.settled = false;
		return this.buildDecision("wait", "notification_pending", at, evidence);
	}

	private recordProvisional(decision: ReferenceDecision, pass: number): void {
		decision.evidence.notification.coalescedPasses = pass - 1;
		decision.evidence.notification.pendingAfter = this.queuedUris.size;
		this.decisionHistory.push(decision);
	}

	private baseEvidence(
		trigger: string,
		pass: number,
		queuedUris: string[],
		counters: PassCounters
	): DecisionEvidence {
		const listenError = this.pendingListenError;
		this.pendingListenError = null;
		return {
			viewerId: this.state.viewerId,
			pendingQuestion: this.state.pendingQuestion ? { ...this.state.pendingQuestion } : null,
			newCommentIds: [],
			newComments: [],
			filtered: {
				ownSentIds: [],
				alreadyProcessedIds: [],
				pendingQuestionId: this.state.pendingQuestion?.commentId ?? null,
			},
			scan: {
				required: false,
				status: "not_required",
				reason: null,
				pages: 0,
				total: null,
				consistencyReads: 0,
				detail: null,
				error: null,
			},
			assignment: {
				checked: false,
				viewerAssigned: false,
				assigneeIds: [],
				status: null,
				statusCategory: null,
				closed: null,
				updatedAt: null,
			},
			lease: { checked: false, live: [], mine: null, heldByAnother: false },
			ownership: {
				workStartedBefore: this.state.work.started,
				workStartedAfter: this.state.work.started,
				existingLeaseUsed: false,
				attempt: null,
				revalidation: null,
				cleanup: null,
			},
			subscription: {
				mode: this.state.subscriptionMode,
				acceptedUris: [...this.state.acceptedUris],
				freshReadAfterAck: trigger === "subscribe_ack",
				listenError,
			},
			retry: {
				attempt: this.state.consecutiveFailures,
				retryAllowed: true,
				delayMs: null,
				fallback: null,
			},
			polling: {
				intervalMs: this.policy.pollIntervalMs,
				maxSilentLossMs: this.policy.maxSilentLossMs,
				readCost: REFERENCE_POLL_READ_COST,
			},
			nextCheckAt: null,
			reads: counters,
			reconcile: { trigger, pass, settled: true },
			notification: { queuedUris: [...queuedUris], coalescedPasses: 0, pendingAfter: 0 },
			error: null,
		};
	}

	private buildDecision(
		kind: DecisionKind,
		reason: string,
		at: number,
		evidence: DecisionEvidence
	): ReferenceDecision {
		if (kind !== "stop" && evidence.nextCheckAt === null) {
			evidence.nextCheckAt = at + (evidence.retry.delayMs ?? this.policy.pollIntervalMs);
		}
		return { kind, reason, at, evidence };
	}

	private planClean(
		kind: DecisionKind,
		reason: string,
		at: number,
		evidence: DecisionEvidence,
		opts: PlanOptions
	): DecisionPlan {
		evidence.retry = { attempt: 0, retryAllowed: true, delayMs: null, fallback: null };
		return {
			decision: this.buildDecision(kind, reason, at, evidence),
			commit: opts.commit,
			commitResult: opts.commitResult,
			retryEffect: "clean",
			retryAttempt: 0,
			advanceRead: opts.advanceRead,
			settled: opts.settled,
		};
	}

	private planCleanWait(
		reason: string,
		at: number,
		evidence: DecisionEvidence,
		opts: PlanOptions,
		fallback: string | null
	): DecisionPlan {
		evidence.retry = { attempt: 0, retryAllowed: true, delayMs: null, fallback };
		return {
			decision: this.buildDecision("wait", reason, at, evidence),
			commit: opts.commit,
			commitResult: opts.commitResult,
			retryEffect: "clean",
			retryAttempt: 0,
			advanceRead: opts.advanceRead,
			settled: opts.settled,
		};
	}

	private planBackoff(
		reason: string,
		at: number,
		evidence: DecisionEvidence,
		opts: PlanOptions,
		error: ClassifiedError | null,
		fallback: string | null
	): DecisionPlan {
		if (error) evidence.error = error;
		const attempt = this.state.consecutiveFailures + 1;
		const delayMs = fullJitterBackoff(attempt, this.policy.backoff, this.random);
		evidence.retry = { attempt, retryAllowed: true, delayMs, fallback };
		return {
			decision: this.buildDecision("wait", reason, at, evidence),
			commit: false,
			commitResult: null,
			retryEffect: "backoff",
			retryAttempt: attempt,
			advanceRead: opts.advanceRead,
			settled: opts.settled,
		};
	}

	private planNeutralWait(
		reason: string,
		at: number,
		evidence: DecisionEvidence,
		opts: PlanOptions,
		error: ClassifiedError | null,
		fallback: string | null
	): DecisionPlan {
		if (error) evidence.error = error;
		const attempt = this.state.consecutiveFailures;
		evidence.retry = { attempt, retryAllowed: true, delayMs: null, fallback };
		return {
			decision: this.buildDecision("wait", reason, at, evidence),
			commit: false,
			commitResult: null,
			retryEffect: "neutral",
			retryAttempt: attempt,
			advanceRead: opts.advanceRead,
			settled: opts.settled,
		};
	}

	private planStop(
		reason: string,
		at: number,
		evidence: DecisionEvidence,
		opts: PlanOptions,
		error: ClassifiedError | null,
		fallback: string,
		clean: boolean
	): DecisionPlan {
		if (error) evidence.error = error;
		const attempt = this.state.consecutiveFailures;
		evidence.retry = {
			attempt,
			retryAllowed: false,
			delayMs: null,
			fallback,
		};
		return {
			decision: this.buildDecision("stop", reason, at, evidence),
			commit: opts.commit,
			commitResult: opts.commitResult,
			retryEffect: clean ? "clean" : "neutral",
			retryAttempt: attempt,
			advanceRead: opts.advanceRead,
			settled: opts.settled,
		};
	}

	private finalizePlan(plan: DecisionPlan, pass: number): ReferenceDecision {
		const decision = plan.decision;
		decision.evidence.reconcile.settled = plan.settled;
		decision.evidence.notification.coalescedPasses = pass - 1;
		decision.evidence.notification.pendingAfter = this.queuedUris.size;
		if (plan.commit && plan.commitResult) this.commitRead(plan.commitResult, decision);
		if (plan.advanceRead) this.state.lastSuccessfulReadAt = decision.at;
		if (plan.retryEffect === "clean") this.state.consecutiveFailures = 0;
		else if (plan.retryEffect === "backoff") this.state.consecutiveFailures = plan.retryAttempt;
		this.decisionHistory.push(decision);
		this.state.lastDecision = decision;
		return decision;
	}

	private commitRead(result: CommitResult, decision: ReferenceDecision): void {
		const processed = new Set(this.state.processedCommentIds);
		for (const id of result.seenIds) processed.add(id);
		this.state.processedCommentIds = [...processed];
		this.state.lastSuccessfulCommentCursor = result.seenCursor;
		if (result.boundaryResolved && this.state.pendingQuestion) {
			this.state.pendingQuestion = {
				...this.state.pendingQuestion,
				boundaryCommentId: result.boundaryCommentId,
				boundaryStatus: "established",
				ambiguousReason: null,
			};
			decision.evidence.pendingQuestion = { ...this.state.pendingQuestion };
		}
	}

	private logResume(at: number, lease: LiveLeaseEvidence, kind: ResumeEvent["kind"]): void {
		const sessionId = lease.agentSessionId ?? this.state.work.sessionId;
		if (!sessionId) return;
		this.state.work.resumeEvents.push({ at, sessionId, leaseId: lease.id, kind });
	}

	private async ensureBaseline(): Promise<void> {
		if (this.state.lastSuccessfulCommentCursor !== null) return;
		const at = this.now();
		const counters = emptyPassCounters();
		try {
			counters.commentsResource++;
			counters.totalMcpCalls++;
			const raw = await this.transport.readResource(this.state.commentsUri);
			const payload = parseCommentsResource(raw);
			if (this.state.viewerId !== null && payload.viewer !== this.state.viewerId) {
				throw new McpClientError("protocol", "resource viewer changed");
			}
			if (payload.issueId !== null && payload.issueId !== this.state.issueId) {
				throw new McpClientError("protocol", "comments resource did not match the persisted issue");
			}
			if (payload.projectId !== null && payload.projectId !== this.state.projectId) {
				throw new McpClientError(
					"protocol",
					"comments resource did not match the persisted project"
				);
			}
			let seenIds: string[];
			let cursor: string | null;
			if (payload.truncated) {
				const scan = await this.scanHistory(
					counters,
					new Map(payload.comments.map((comment) => [comment.id, comment]))
				);
				this.state.lastScanAttempt = {
					at,
					status: scan.status,
					reason: scan.status === "complete" ? null : scan.reason,
					pages: scan.pages,
					total: scan.total,
				};
				if (scan.status !== "complete") {
					throw new McpClientError(
						"transient",
						`cannot establish comment baseline: ${scan.reason}`
					);
				}
				seenIds = scan.comments.map((comment) => comment.id);
				cursor = seenIds.length > 0 ? seenIds[seenIds.length - 1] : null;
			} else {
				seenIds = payload.comments.map((comment) => comment.id);
				cursor = payload.cursor;
			}
			this.state.viewerId = payload.viewer;
			const processed = new Set(this.state.processedCommentIds);
			for (const id of seenIds) processed.add(id);
			this.state.processedCommentIds = [...processed];
			this.state.lastSuccessfulCommentCursor = cursor;
			this.state.lastSuccessfulReadAt = at;
		} catch (error) {
			if (error instanceof McpClientError) throw error;
			throw new McpClientError(
				"transient",
				`cannot establish comment baseline: ${errorMessage(error)}`
			);
		}
	}

	private async listCommentsPage(
		cursor: string | undefined,
		counters: PassCounters,
		counter: "historyScanPages" | "historyScanConsistencyReads"
	): Promise<ListCommentsPage> {
		counters[counter]++;
		counters.totalMcpCalls++;
		const args: Record<string, unknown> = {
			issueId: this.state.issueId,
			limit: this.policy.historyPageSize,
			bodyChars: 1,
		};
		if (cursor !== undefined) args.cursor = cursor;
		const raw = await this.transport.callTool("list_comments", args);
		return parseListCommentsPage(raw);
	}

	/**
	 * Page the comment history with the tool's own `next` values. The scan is accepted
	 * only when:
	 *  - every page reports the same `total`;
	 *  - no page is capped with `truncated: true` and no `next`;
	 *  - no ID repeats across pages and the collected count equals `total`;
	 *  - a fresh first page has the same IDs and total; and
	 *  - the comments resource's final cursor and recent window are contained in the scan.
	 * Anything else comes back as `incomplete`/`unstable`, never complete.
	 */
	private async scanHistory(
		counters: PassCounters,
		resourceById: Map<string, ResourceComment>
	): Promise<HistoryScanResult> {
		let pages = 0;
		let consistencyReads = 0;
		try {
			const first = await this.listCommentsPage(undefined, counters, "historyScanPages");
			pages++;
			if (first.truncated && first.next === null) {
				return {
					status: "incomplete",
					reason: "truncated_page_without_next",
					pages,
					total: first.total,
					consistencyReads,
					detail: { page: pages },
					error: null,
				};
			}
			const initialTotal = first.total;
			const firstIdsKey = first.items.map((item) => String(item.id)).join("|");
			const collected: CommentEvidence[] = [];
			const seen = new Set<string>();
			for (const item of first.items) {
				const evidence = scanItemEvidence(item, resourceById);
				if (seen.has(evidence.id)) {
					return {
						status: "unstable",
						reason: "duplicate_comment_on_page",
						pages,
						total: initialTotal,
						consistencyReads,
						detail: { duplicateId: evidence.id },
						error: null,
					};
				}
				seen.add(evidence.id);
				collected.push(evidence);
			}
			let next = first.next;
			while (next !== null) {
				if (pages >= this.policy.maxHistoryPages) {
					return {
						status: "incomplete",
						reason: "page_limit_exceeded",
						pages,
						total: initialTotal,
						consistencyReads,
						detail: { maxHistoryPages: this.policy.maxHistoryPages },
						error: null,
					};
				}
				const page = await this.listCommentsPage(next, counters, "historyScanPages");
				pages++;
				if (page.total !== initialTotal) {
					return {
						status: "unstable",
						reason: "total_changed",
						pages,
						total: initialTotal,
						consistencyReads,
						detail: { expectedTotal: initialTotal, observedTotal: page.total, cursor: next },
						error: null,
					};
				}
				if (page.truncated && page.next === null) {
					return {
						status: "incomplete",
						reason: "truncated_page_without_next",
						pages,
						total: initialTotal,
						consistencyReads,
						detail: { page: pages },
						error: null,
					};
				}
				if (page.items.length === 0) {
					return {
						status: "incomplete",
						reason: "empty_page_before_next",
						pages,
						total: initialTotal,
						consistencyReads,
						detail: { cursor: next },
						error: null,
					};
				}
				for (const item of page.items) {
					const evidence = scanItemEvidence(item, resourceById);
					if (seen.has(evidence.id)) {
						return {
							status: "unstable",
							reason: "duplicate_comment_across_pages",
							pages,
							total: initialTotal,
							consistencyReads,
							detail: { duplicateId: evidence.id },
							error: null,
						};
					}
					seen.add(evidence.id);
					collected.push(evidence);
				}
				next = page.next;
			}

			// Final consistency check 1: re-read the first page with the same paging.
			consistencyReads++;
			const finalFirst = await this.listCommentsPage(
				undefined,
				counters,
				"historyScanConsistencyReads"
			);
			if (finalFirst.total !== initialTotal) {
				return {
					status: "unstable",
					reason: "total_changed_final_check",
					pages,
					total: initialTotal,
					consistencyReads,
					detail: { expectedTotal: initialTotal, observedTotal: finalFirst.total },
					error: null,
				};
			}
			if (finalFirst.items.map((item) => String(item.id)).join("|") !== firstIdsKey) {
				return {
					status: "unstable",
					reason: "first_page_changed",
					pages,
					total: initialTotal,
					consistencyReads,
					detail: null,
					error: null,
				};
			}

			// Final consistency check 2: re-read the comments resource tail.
			counters.historyScanConsistencyReads++;
			counters.totalMcpCalls++;
			consistencyReads++;
			const finalResource = parseCommentsResource(
				await this.transport.readResource(this.state.commentsUri)
			);
			if (this.state.viewerId !== null && finalResource.viewer !== this.state.viewerId) {
				return {
					status: "unstable",
					reason: "viewer_changed_during_scan",
					pages,
					total: initialTotal,
					consistencyReads,
					detail: null,
					error: null,
				};
			}
			const scannedCursor = collected.length > 0 ? collected[collected.length - 1].id : null;
			if ((finalResource.cursor ?? null) !== scannedCursor) {
				return {
					status: "unstable",
					reason: "resource_cursor_changed",
					pages,
					total: initialTotal,
					consistencyReads,
					detail: { resourceCursor: finalResource.cursor, scannedCursor },
					error: null,
				};
			}
			for (const comment of finalResource.comments) {
				if (!seen.has(comment.id)) {
					return {
						status: "unstable",
						reason: "resource_window_not_in_scan",
						pages,
						total: initialTotal,
						consistencyReads,
						detail: { missingId: comment.id },
						error: null,
					};
				}
			}
			if (collected.length !== initialTotal) {
				return {
					status: "unstable",
					reason: "count_mismatch",
					pages,
					total: initialTotal,
					consistencyReads,
					detail: { scannedCount: collected.length, expectedTotal: initialTotal },
					error: null,
				};
			}
			return {
				status: "complete",
				comments: collected,
				pages,
				total: initialTotal,
				consistencyReads,
				detail: null,
				error: null,
			};
		} catch (error) {
			return {
				status: "incomplete",
				reason: "scan_request_failed",
				pages,
				total: null,
				consistencyReads,
				detail: null,
				error: classifyError(error),
			};
		}
	}

	private async readState(
		trigger: string,
		pass: number,
		queuedUris: string[]
	): Promise<ReadOutcome> {
		const at = this.now();
		const counters = emptyPassCounters();
		const evidence = this.baseEvidence(trigger, pass, queuedUris, counters);

		try {
			// 1. Current issue state (assignees/status/closed), always read fresh.
			counters.issueResource++;
			counters.totalMcpCalls++;
			const issuePayload = parseIssueResource(
				await this.transport.readResource(this.state.issueUri)
			);
			if (this.state.viewerId !== null && issuePayload.viewer !== this.state.viewerId) {
				return this.identityStop(
					evidence,
					"viewer_changed",
					"issue resource viewer changed",
					at,
					counters
				);
			}
			if (
				issuePayload.issue.id !== this.state.issueId ||
				(issuePayload.issue.projectId !== null &&
					issuePayload.issue.projectId !== this.state.projectId)
			) {
				return this.identityStop(
					evidence,
					"issue_identity_mismatch",
					"issue resource did not match the persisted issue",
					at,
					counters
				);
			}
			this.state.viewerId = issuePayload.viewer;
			evidence.viewerId = issuePayload.viewer;
			const assigneeIds = issuePayload.issue.assigneeIds;
			const assignment: AssignmentEvidence = {
				checked: true,
				viewerAssigned: assigneeIds.includes(issuePayload.viewer),
				assigneeIds,
				status: issuePayload.issue.status,
				statusCategory: issuePayload.issue.statusCategory,
				closed: issuePayload.issue.closed,
				updatedAt: issuePayload.issue.updatedAt,
			};
			evidence.assignment = assignment;

			// 2. Comment thread resource (latest 100 comments, oldest first).
			counters.commentsResource++;
			counters.totalMcpCalls++;
			const commentsPayload = parseCommentsResource(
				await this.transport.readResource(this.state.commentsUri)
			);
			if (commentsPayload.viewer !== issuePayload.viewer) {
				return this.identityStop(
					evidence,
					"viewer_changed",
					"issue and comments resources reported different viewers",
					at,
					counters
				);
			}
			if (commentsPayload.issueId !== null && commentsPayload.issueId !== this.state.issueId) {
				return this.identityStop(
					evidence,
					"issue_identity_mismatch",
					"comments resource did not match the persisted issue",
					at,
					counters
				);
			}
			if (
				commentsPayload.projectId !== null &&
				commentsPayload.projectId !== this.state.projectId
			) {
				return this.identityStop(
					evidence,
					"issue_identity_mismatch",
					"comments resource did not match the persisted project",
					at,
					counters
				);
			}

			const windowById = new Map(commentsPayload.comments.map((comment) => [comment.id, comment]));
			const windowIds = commentsPayload.comments.map((comment) => comment.id);
			const pending = this.state.pendingQuestion;
			let effectiveCursor = this.state.lastSuccessfulCommentCursor;
			let boundaryResolved = false;
			let boundaryCommentId = pending?.boundaryCommentId ?? null;
			let boundaryAmbiguous = pending !== null && pending.boundaryStatus === "ambiguous";
			let boundaryAmbiguousReason: string | null = boundaryAmbiguous
				? (pending?.ambiguousReason ?? "question_boundary_not_established")
				: null;

			if (boundaryAmbiguous && pending) {
				const index = windowIds.indexOf(pending.commentId);
				if (index === -1) {
					boundaryAmbiguousReason = commentsPayload.truncated
						? "question_missing_from_truncated_comment_window"
						: "question_missing_from_comment_window";
				} else {
					boundaryCommentId = index > 0 ? commentsPayload.comments[index - 1].id : null;
					boundaryResolved = true;
					boundaryAmbiguous = false;
					boundaryAmbiguousReason = null;
					effectiveCursor = boundaryCommentId;
				}
			}
			evidence.pendingQuestion = pending
				? {
						...pending,
						boundaryCommentId,
						boundaryStatus: boundaryAmbiguous ? "ambiguous" : "established",
						ambiguousReason: boundaryAmbiguousReason,
					}
				: null;

			let scanResult: HistoryScanResult | null = null;
			let candidates: CommentEvidence[] = [];
			let seenIds: string[] = [];
			let seenCursor: string | null = null;
			let classificationAllowed = !boundaryAmbiguous;

			if (!boundaryAmbiguous) {
				const mustScan =
					effectiveCursor === null
						? pending === null && commentsPayload.truncated
						: !windowIds.includes(effectiveCursor);
				if (mustScan) {
					scanResult = await this.scanHistory(counters, windowById);
					evidence.scan = scanEvidenceFromResult(scanResult);
					this.state.lastScanAttempt = {
						at,
						status: scanResult.status,
						reason: scanResult.status === "complete" ? null : scanResult.reason,
						pages: scanResult.pages,
						total: scanResult.total,
					};
					if (scanResult.status === "complete") {
						seenIds = scanResult.comments.map((comment) => comment.id);
						seenCursor = seenIds.length > 0 ? seenIds[seenIds.length - 1] : null;
						if (boundaryResolved && boundaryCommentId !== null) {
							const boundaryIndex = scanResult.comments.findIndex(
								(comment) => comment.id === boundaryCommentId
							);
							if (boundaryIndex === -1) {
								classificationAllowed = false;
								boundaryAmbiguous = true;
								boundaryAmbiguousReason = "question_boundary_missing_from_scan";
								candidates = [];
							} else {
								candidates = scanResult.comments.slice(boundaryIndex + 1);
							}
						} else {
							candidates = scanResult.comments;
						}
					} else {
						classificationAllowed = false;
					}
				} else {
					const start = effectiveCursor === null ? 0 : windowIds.indexOf(effectiveCursor) + 1;
					if (effectiveCursor !== null && start === 0) {
						classificationAllowed = false;
						boundaryAmbiguous = true;
						boundaryAmbiguousReason = "question_boundary_missing_from_comment_window";
					} else {
						candidates = commentsPayload.comments.slice(start).map(resourceCommentEvidence);
						seenIds = windowIds;
						seenCursor = commentsPayload.cursor;
					}
				}
			}
			if (boundaryAmbiguous) {
				classificationAllowed = false;
				evidence.pendingQuestion = pending
					? {
							...pending,
							boundaryCommentId,
							boundaryStatus: "ambiguous",
							ambiguousReason: boundaryAmbiguousReason,
						}
					: null;
			}

			const newComments: CommentEvidence[] = [];
			if (classificationAllowed) {
				const own = new Set(this.state.ownSentCommentIds);
				const processed = new Set(this.state.processedCommentIds);
				const ownFiltered: string[] = [];
				const processedFiltered: string[] = [];
				for (const comment of candidates) {
					if (own.has(comment.id)) ownFiltered.push(comment.id);
					else if (processed.has(comment.id)) processedFiltered.push(comment.id);
					else newComments.push(comment);
				}
				evidence.filtered = {
					ownSentIds: ownFiltered,
					alreadyProcessedIds: processedFiltered,
					pendingQuestionId: pending?.commentId ?? null,
				};
				evidence.newComments = newComments;
				evidence.newCommentIds = newComments.map((comment) => comment.id);
			} else {
				evidence.filtered = {
					ownSentIds: [],
					alreadyProcessedIds: [],
					pendingQuestionId: pending?.commentId ?? null,
				};
				evidence.newComments = [];
				evidence.newCommentIds = [];
			}

			// 3. Live leases, read separately from issue state and from any updated_at cursor.
			counters.leases++;
			counters.totalMcpCalls++;
			const liveLeases = parseLiveLeases(
				await this.transport.callTool("list_issue_leases", { issueId: this.state.issueId })
			);
			evidence.lease.checked = true;
			evidence.lease.live = liveLeases;
			const mine = this.state.work.sessionId
				? (liveLeases.find((lease) => lease.agentSessionId === this.state.work.sessionId) ?? null)
				: null;
			const heldByAnother = liveLeases.some(
				(lease) => lease.agentSessionId !== this.state.work.sessionId
			);
			evidence.lease.mine = mine;
			evidence.lease.heldByAnother = heldByAnother;
			evidence.ownership.existingLeaseUsed = mine !== null;
			evidence.ownership.workStartedAfter = this.state.work.started;
			this.state.work.lastObservedLeaseLive = mine !== null;

			return {
				ok: true,
				read: {
					at,
					evidence,
					counters,
					assignment,
					newComments,
					seenIds,
					seenCursor,
					scanResult,
					liveLeases,
					mine,
					heldByAnother,
					classificationAllowed,
					boundaryAmbiguous,
					boundaryAmbiguousReason,
					boundaryResolved,
					boundaryCommentId,
				},
			};
		} catch (error) {
			return {
				ok: false,
				plan: await this.resourceFailedPlan(evidence, classifyError(error), at, counters),
			};
		}
	}

	private async identityStop(
		evidence: DecisionEvidence,
		reason: "viewer_changed" | "issue_identity_mismatch",
		message: string,
		at: number,
		counters: PassCounters
	): Promise<ReadOutcome> {
		return {
			ok: false,
			plan: await this.stopWithCleanup(evidence, reason, at, counters, {
				...STOP_NO_COMMIT_SETTLED,
				clean: false,
				error: classifyError(new McpClientError("protocol", message)),
			}),
		};
	}

	private async resourceFailedPlan(
		evidence: DecisionEvidence,
		classified: ClassifiedError,
		at: number,
		counters: PassCounters
	): Promise<DecisionPlan> {
		if (isAuthorizationError(classified.kind)) {
			return this.stopWithCleanup(evidence, "authorization_denied", at, counters, {
				...STOP_NO_COMMIT,
				clean: false,
				error: classified,
				fallback: "reauthenticate_then_stop",
			});
		}
		if (classified.kind === "not_found") {
			return this.stopWithCleanup(evidence, "resource_unavailable", at, counters, {
				...STOP_NO_COMMIT,
				clean: false,
				error: classified,
				fallback: "stop",
			});
		}
		if (classified.kind === "transient" || classified.kind === "rate_limited") {
			return this.planBackoff("transient_failure", at, evidence, STOP_NO_COMMIT, classified, null);
		}
		return this.stopWithCleanup(evidence, "protocol_error", at, counters, {
			...STOP_NO_COMMIT,
			clean: false,
			error: classified,
			fallback: "stop",
		});
	}

	private async decide(
		read: CompleteRead,
		accumulated: Map<string, CommentEvidence>,
		restoredResumePending: boolean
	): Promise<DecisionPlan> {
		const { evidence, at, counters } = read;
		this.applyAccumulatedEvidence(evidence, accumulated);
		const commitAllowed = read.classificationAllowed;
		const commitResult: CommitResult | null = commitAllowed
			? {
					seenIds: read.seenIds,
					seenCursor: read.seenCursor,
					boundaryResolved: read.boundaryResolved,
					boundaryCommentId: read.boundaryCommentId,
				}
			: null;

		if (!read.assignment.viewerAssigned) {
			return this.stopWithCleanup(evidence, "not_assigned", at, counters, {
				clean: true,
				commit: commitAllowed,
				commitResult,
				advanceRead: true,
				settled: true,
			});
		}
		if (read.assignment.closed) {
			return this.stopWithCleanup(evidence, "issue_closed", at, counters, {
				clean: true,
				commit: commitAllowed,
				commitResult,
				advanceRead: true,
				settled: true,
			});
		}
		if (read.scanResult !== null && read.scanResult.status !== "complete") {
			const scanError = read.scanResult.error;
			if (scanError) evidence.error = scanError;
			if (scanError && (isAuthorizationError(scanError.kind) || scanError.kind === "not_found")) {
				return this.stopWithCleanup(
					evidence,
					scanError.kind === "not_found" ? "resource_unavailable" : "authorization_denied",
					at,
					counters,
					{
						clean: false,
						commit: false,
						commitResult: null,
						advanceRead: false,
						settled: false,
						error: scanError,
						fallback: scanError.kind === "not_found" ? "stop" : "reauthenticate_then_stop",
					}
				);
			}
			if (read.scanResult.status === "unstable") {
				return this.planBackoff(
					"history_scan_unstable",
					at,
					evidence,
					{ commit: false, commitResult: null, advanceRead: false, settled: false },
					null,
					null
				);
			}
			return this.planBackoff(
				"history_scan_incomplete",
				at,
				evidence,
				{ commit: false, commitResult: null, advanceRead: false, settled: false },
				scanError,
				null
			);
		}
		if (read.boundaryAmbiguous) {
			evidence.pendingQuestion = this.state.pendingQuestion
				? {
						...this.state.pendingQuestion,
						boundaryStatus: "ambiguous",
						ambiguousReason: read.boundaryAmbiguousReason,
					}
				: null;
			return this.planNeutralWait(
				"question_boundary_ambiguous",
				at,
				evidence,
				{ commit: false, commitResult: null, advanceRead: true, settled: false },
				null,
				"wait_for_question_boundary"
			);
		}
		if (read.newComments.length === 0) {
			if (restoredResumePending && read.mine) {
				this.logResume(at, read.mine, "restored_live_lease");
			}
			evidence.ownership.workStartedAfter = this.state.work.started;
			return this.planCleanWait(
				"awaiting_reply",
				at,
				evidence,
				{ commit: commitAllowed, commitResult, advanceRead: true, settled: true },
				null
			);
		}
		if (read.mine) {
			if (restoredResumePending) {
				this.logResume(at, read.mine, "restored_live_lease");
			}
			evidence.ownership.workStartedAfter = this.state.work.started;
			return this.planClean("continue", "new_comments_re_evaluate", at, evidence, {
				commit: commitAllowed,
				commitResult,
				advanceRead: true,
				settled: true,
			});
		}
		if (read.heldByAnother) {
			evidence.ownership.workStartedAfter = this.state.work.started;
			return this.planCleanWait(
				"lease_held_by_another",
				at,
				evidence,
				{ commit: false, commitResult: null, advanceRead: true, settled: true },
				"wait_for_lease"
			);
		}
		return this.attemptOwnership(read, commitResult);
	}

	private async stopWithCleanup(
		evidence: DecisionEvidence,
		reason: string,
		at: number,
		counters: PassCounters,
		opts: StopOptions
	): Promise<DecisionPlan> {
		evidence.ownership.workStartedAfter = this.state.work.started;
		if (this.state.work.started && this.state.work.sessionId) {
			evidence.ownership.cleanup = await this.releaseOwnedWork(reason, at, counters);
			evidence.ownership.workStartedAfter = this.state.work.started;
		}
		return this.planStop(
			reason,
			at,
			evidence,
			{
				commit: opts.commit,
				commitResult: opts.commitResult,
				advanceRead: opts.advanceRead,
				settled: opts.settled,
			},
			opts.error ?? null,
			opts.fallback ?? "stop",
			opts.clean
		);
	}

	private async attemptOwnership(
		read: CompleteRead,
		commitResult: CommitResult | null
	): Promise<DecisionPlan> {
		const { evidence, at, counters } = read;
		const commitAllowed = read.classificationAllowed;
		const workStartedBefore = this.state.work.started;
		evidence.ownership.workStartedBefore = workStartedBefore;
		const cause: WorkStartEvent["cause"] = workStartedBefore ? "expired_session" : "new_work";
		counters.ownershipCalls++;
		counters.totalMcpCalls++;
		evidence.ownership.attempt = { tool: "start_work", ok: false, error: null };
		try {
			const started = await this.transport.callTool("start_work", {
				issue: this.state.issueId,
				name: this.policy.agentName,
			});
			const sessionId = typeof started.sessionId === "string" ? started.sessionId : null;
			const leaseId = typeof started.leaseId === "string" ? started.leaseId : null;
			if (!sessionId || !leaseId) {
				throw new McpClientError("protocol", "start_work returned no sessionId or leaseId");
			}
			this.state.work.started = true;
			this.state.work.sessionId = sessionId;
			this.state.work.leaseId = leaseId;
			this.state.work.lastObservedLeaseLive = true;
			this.state.work.startEvents.push({ at, tool: "start_work", sessionId, leaseId, cause });
			if (workStartedBefore) {
				this.state.work.resumeEvents.push({
					at,
					sessionId,
					leaseId,
					kind: "reclaimed_after_ownership_lost",
				});
			}
			evidence.ownership.attempt = { tool: "start_work", ok: true, error: null };

			// start_work does not check the assignee or the open state. A fresh issue and
			// live-lease read immediately afterwards decides whether the ownership can be
			// used; if not, the session/lease this call just created is released before the
			// client returns a stop/wait decision. (The start message start_work posts exists
			// for this short window — see the local report.)
			const revalidation = await this.revalidateOwnership(sessionId, leaseId, counters);
			evidence.ownership.revalidation = revalidation;
			if (revalidation.ok) {
				evidence.ownership.workStartedAfter = true;
				evidence.ownership.existingLeaseUsed = false;
				return this.planClean(
					"continue",
					workStartedBefore ? "ownership_reclaimed_re_evaluate" : "work_started_re_evaluate",
					at,
					evidence,
					{ commit: commitAllowed, commitResult, advanceRead: true, settled: true }
				);
			}

			const cleanupReason = revalidation.reason ?? "ownership_not_confirmed";
			evidence.ownership.cleanup = await this.releaseOwnedWork(cleanupReason, at, counters);
			evidence.ownership.workStartedAfter = this.state.work.started;
			if (revalidation.reason === "not_assigned" || revalidation.reason === "issue_closed") {
				return this.planStop(
					revalidation.reason,
					at,
					evidence,
					{ commit: commitAllowed, commitResult, advanceRead: true, settled: true },
					revalidation.error,
					"stop",
					true
				);
			}
			if (
				revalidation.reason === "viewer_changed" ||
				revalidation.reason === "issue_identity_mismatch"
			) {
				return this.planStop(
					revalidation.reason,
					at,
					evidence,
					{ commit: false, commitResult: null, advanceRead: false, settled: true },
					revalidation.error,
					"stop",
					false
				);
			}
			const revalidationError = revalidation.error;
			if (revalidationError) {
				if (isAuthorizationError(revalidationError.kind)) {
					return this.planStop(
						"authorization_denied",
						at,
						evidence,
						{ commit: false, commitResult: null, advanceRead: false, settled: false },
						revalidationError,
						"reauthenticate_then_stop",
						false
					);
				}
				if (revalidationError.kind === "not_found") {
					return this.planStop(
						"resource_unavailable",
						at,
						evidence,
						{ commit: false, commitResult: null, advanceRead: false, settled: false },
						revalidationError,
						"stop",
						false
					);
				}
				if (revalidationError.kind === "transient" || revalidationError.kind === "rate_limited") {
					return this.planBackoff(
						"transient_failure",
						at,
						evidence,
						{ commit: false, commitResult: null, advanceRead: false, settled: false },
						revalidationError,
						null
					);
				}
				return this.planStop(
					"protocol_error",
					at,
					evidence,
					{ commit: false, commitResult: null, advanceRead: false, settled: false },
					revalidationError,
					"stop",
					false
				);
			}
			return this.planNeutralWait(
				"ownership_not_confirmed",
				at,
				evidence,
				{ commit: false, commitResult: null, advanceRead: true, settled: false },
				null,
				"wait_for_lease"
			);
		} catch (error) {
			const classified = classifyError(error);
			evidence.ownership.attempt = { tool: "start_work", ok: false, error: classified };
			evidence.ownership.workStartedAfter = this.state.work.started;
			if (classified.kind === "conflict") {
				evidence.error = classified;
				return this.planCleanWait(
					"ownership_rejected",
					at,
					evidence,
					{ commit: false, commitResult: null, advanceRead: true, settled: true },
					"wait_for_lease"
				);
			}
			return this.resourceFailedPlan(evidence, classified, at, counters);
		}
	}

	private async revalidateOwnership(
		sessionId: string,
		leaseId: string,
		counters: PassCounters
	): Promise<OwnershipRevalidation> {
		const result: OwnershipRevalidation = {
			checked: true,
			ok: false,
			reason: null,
			assignment: {
				checked: false,
				viewerAssigned: false,
				assigneeIds: [],
				status: null,
				statusCategory: null,
				closed: null,
				updatedAt: null,
			},
			live: [],
			expectedLeaseLive: false,
			error: null,
		};
		try {
			counters.issueResource++;
			counters.totalMcpCalls++;
			const issuePayload = parseIssueResource(
				await this.transport.readResource(this.state.issueUri)
			);
			if (this.state.viewerId !== null && issuePayload.viewer !== this.state.viewerId) {
				result.reason = "viewer_changed";
				result.error = classifyError(
					new McpClientError("protocol", "issue resource viewer changed after start_work")
				);
				return result;
			}
			if (
				issuePayload.issue.id !== this.state.issueId ||
				(issuePayload.issue.projectId !== null &&
					issuePayload.issue.projectId !== this.state.projectId)
			) {
				result.reason = "issue_identity_mismatch";
				result.error = classifyError(
					new McpClientError(
						"protocol",
						"issue resource did not match the persisted issue after start_work"
					)
				);
				return result;
			}
			const assigneeIds = issuePayload.issue.assigneeIds;
			result.assignment = {
				checked: true,
				viewerAssigned: assigneeIds.includes(issuePayload.viewer),
				assigneeIds,
				status: issuePayload.issue.status,
				statusCategory: issuePayload.issue.statusCategory,
				closed: issuePayload.issue.closed,
				updatedAt: issuePayload.issue.updatedAt,
			};
			counters.leases++;
			counters.totalMcpCalls++;
			const liveLeases = parseLiveLeases(
				await this.transport.callTool("list_issue_leases", { issueId: this.state.issueId })
			);
			result.live = liveLeases;
			result.expectedLeaseLive =
				liveLeases.find((lease) => lease.id === leaseId && lease.agentSessionId === sessionId) !==
				undefined;
			if (!result.assignment.viewerAssigned) {
				result.reason = "not_assigned";
				return result;
			}
			if (result.assignment.closed) {
				result.reason = "issue_closed";
				return result;
			}
			if (!result.expectedLeaseLive) {
				result.reason = "lease_not_live";
				return result;
			}
			result.ok = true;
			return result;
		} catch (error) {
			result.error = classifyError(error);
			result.reason = "revalidation_read_failed";
			return result;
		}
	}

	private async releaseOwnedWork(
		reason: string,
		at: number,
		counters: PassCounters
	): Promise<CleanupEvidence> {
		const sessionId = this.state.work.sessionId;
		const leaseId = this.state.work.leaseId;
		const attempts: CleanupAttempt[] = [];
		const cleanup: CleanupEvidence = {
			reason,
			attempts,
			released: false,
			sessionId,
			leaseId,
		};
		if (!sessionId) return cleanup;
		counters.cleanupCalls++;
		counters.totalMcpCalls++;
		try {
			await this.transport.callTool("finish_work", { sessionId, issue: this.state.issueId });
			attempts.push({ tool: "finish_work", ok: true, error: null });
		} catch (error) {
			const classified = classifyError(error);
			attempts.push({ tool: "finish_work", ok: false, error: classified });
			counters.cleanupCalls++;
			counters.totalMcpCalls++;
			try {
				await this.transport.callTool("end_agent", { id: sessionId });
				attempts.push({ tool: "end_agent", ok: true, error: null });
			} catch (fallbackError) {
				attempts.push({
					tool: "end_agent",
					ok: false,
					error: classifyError(fallbackError),
				});
			}
		}
		const succeeded = attempts.find((attempt) => attempt.ok) ?? null;
		cleanup.released = succeeded !== null;
		if (succeeded) {
			this.state.work.releaseEvents.push({
				at,
				tool: succeeded.tool,
				sessionId,
				leaseId,
				reason,
				ok: true,
				error: null,
			});
			this.state.work.started = false;
			this.state.work.sessionId = null;
			this.state.work.leaseId = null;
			this.state.work.lastObservedLeaseLive = false;
		} else {
			const last = attempts[attempts.length - 1];
			this.state.work.releaseEvents.push({
				at,
				tool: last.tool,
				sessionId,
				leaseId,
				reason,
				ok: false,
				error: last.error,
			});
		}
		return cleanup;
	}
}
