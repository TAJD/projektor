import { listComments } from "../services/comments";
import { NotFoundError } from "../services/errors";
import { getIssuesBatch, listIssues } from "../services/issues";
import type { ServiceCtx } from "../services/types";

// Read-only MCP resources for following one issue without polling its whole project.
// A resource URI is the stable handle a client subscribes to and re-reads after a
// notification; the payload is a JSON document with a `viewer` id and a `cursor` the
// client can save. Access checks use the same project-visibility rule as REST/MCP issue
// reads, so an inaccessible issue and a missing one are indistinguishable.

export type ResourceKind = "issue" | "comments";

export interface ResourceRef {
	uri: string;
	kind: ResourceKind;
	projectId: string;
	issueId: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESOURCE_URI_PATTERN = /^projektor:\/\/projects\/([^/]+)\/issues\/([^/]+)(\/comments)?$/;

const ISSUE_TEMPLATE = "projektor://projects/{projectId}/issues/{issueId}";
const COMMENTS_TEMPLATE = "projektor://projects/{projectId}/issues/{issueId}/comments";

// get_issues accepts at most 50 ids per call; a listen request can name at most 50 URIs, so
// one chunk is the normal case. The chunk keeps a caller that bypasses the limit correct.
const VISIBILITY_BATCH_SIZE = 50;

// A large thread is not returned whole: the resource gives the most recent comments and
// the existing list_comments tool remains the way to page the full history.
export const MAX_COMMENTS_IN_RESOURCE = 100;

export const resourceTemplates = [
	{
		uriTemplate: ISSUE_TEMPLATE,
		name: "Project issue",
		title: "Project issue",
		description:
			"Current state of an issue: status, assignees, priority and timestamps. Read after a " +
			"notifications/resources/updated event to reconcile the issue.",
		mimeType: "application/json",
	},
	{
		uriTemplate: COMMENTS_TEMPLATE,
		name: "Issue comments",
		title: "Issue comments",
		description:
			"The comment thread for an issue, oldest first. Each comment carries its author, " +
			"kind, body and timestamps; the read also returns the viewer's user id and a cursor.",
		mimeType: "application/json",
	},
];

export function issueResourceUri(projectId: string, issueId: string): string {
	return `projektor://projects/${projectId}/issues/${issueId}`;
}

export function commentsResourceUri(projectId: string, issueId: string): string {
	return `${issueResourceUri(projectId, issueId)}/comments`;
}

export function parseResourceUri(uri: string): ResourceRef | null {
	const match = uri.match(RESOURCE_URI_PATTERN);
	if (!match) return null;
	const [, projectId, issueId, comments] = match;
	if (!UUID_PATTERN.test(projectId) || !UUID_PATTERN.test(issueId)) return null;
	return {
		uri,
		kind: comments ? "comments" : "issue",
		projectId,
		issueId,
	};
}

interface ResourceListing {
	uri: string;
	name: string;
	title: string;
	description: string;
	mimeType: string;
}

/**
 * `resources/list` enumerates the issues the caller can see, page by page. Each issue
 * appears as its state resource and its comments resource; clients can also build
 * either URI from the templates without listing everything.
 */
export async function listResources(
	ctx: ServiceCtx,
	cursor: string | undefined
): Promise<{ resources: ResourceListing[]; nextCursor?: string }> {
	const page = await listIssues(ctx, { limit: 30, ...(cursor === undefined ? {} : { cursor }) });
	const items = page.items as Array<Record<string, unknown>>;
	const resources: ResourceListing[] = [];
	for (const item of items) {
		const projectId = item.project_id;
		const issueId = item.id;
		if (typeof projectId !== "string" || typeof issueId !== "string") continue;
		const ref = `${String(item.project_key ?? "")}-${String(item.number ?? "")}`;
		const title = typeof item.title === "string" ? item.title : ref;
		resources.push({
			uri: issueResourceUri(projectId, issueId),
			name: `${ref} issue`,
			title: `${ref}: ${title}`,
			description: "Current state of a project issue",
			mimeType: "application/json",
		});
		resources.push({
			uri: commentsResourceUri(projectId, issueId),
			name: `${ref} comments`,
			title: `${ref}: comments`,
			description: "Comment thread for a project issue, oldest first",
			mimeType: "application/json",
		});
	}
	return {
		resources,
		...(typeof page.nextCursor === "string" ? { nextCursor: page.nextCursor } : {}),
	};
}

function issueJson(issue: Record<string, unknown>) {
	return {
		id: issue.id,
		projectId: issue.project_id,
		ref: `${String(issue.project_key ?? "")}-${String(issue.number ?? "")}`,
		title: issue.title,
		status: issue.status,
		statusCategory: issue.status_category ?? null,
		closed: issue.closed === true,
		priority: issue.priority,
		assigneeId: issue.assignee_id ?? null,
		assignees: issue.assignees ?? [],
		createdAt: issue.created_at,
		updatedAt: issue.updated_at,
	};
}

function resourceNotFound(uri: string): NotFoundError {
	return new NotFoundError("Resource not found", { uri });
}

interface CommentRow {
	id: string;
	body: string;
	created_at: number;
	updated_at: number;
	author_id: string;
	author_kind: "human" | "agent" | null;
	agent_session_id?: string;
}

async function loadVisibleIssue(
	ctx: ServiceCtx,
	ref: Pick<ResourceRef, "projectId" | "issueId" | "uri">,
	opts: Readonly<{ includeAssignees?: boolean }> = {}
): Promise<Record<string, unknown>> {
	const { items } = await getIssuesBatch(
		ctx,
		{ ids: [ref.issueId] },
		{ resource: true, ...(opts.includeAssignees ? { includeAssignees: true } : {}) }
	);
	const issue = items.find((item) => item.id === ref.issueId);
	// The URI names the project; an issue from another project must not be readable
	// through a guessed URI.
	if (!issue || issue.project_id !== ref.projectId) throw resourceNotFound(ref.uri);
	return issue;
}

export async function readResource(
	ctx: ServiceCtx,
	uri: string
): Promise<{ contents: Array<{ uri: string; mimeType: string; text: string }> }> {
	const ref = parseResourceUri(uri);
	if (!ref) throw resourceNotFound(uri);
	const issue = await loadVisibleIssue(ctx, ref, { includeAssignees: ref.kind === "issue" });

	if (ref.kind === "issue") {
		const payload = {
			uri,
			viewer: ctx.userId,
			cursor: issue.updated_at ?? null,
			issue: issueJson(issue),
		};
		return {
			contents: [{ uri, mimeType: "application/json", text: JSON.stringify(payload) }],
		};
	}

	const rows = (await listComments(
		ctx,
		{ issueId: ref.issueId },
		{ tail: MAX_COMMENTS_IN_RESOURCE + 1 }
	)) as unknown as CommentRow[];
	const truncated = rows.length > MAX_COMMENTS_IN_RESOURCE;
	const visibleRows = truncated ? rows.slice(-MAX_COMMENTS_IN_RESOURCE) : rows;
	const comments = visibleRows.map((row) => ({
		id: row.id,
		authorId: row.author_id,
		authorKind: row.author_kind,
		body: row.body,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		...(row.agent_session_id ? { agentSessionId: row.agent_session_id } : {}),
	}));
	const last = comments[comments.length - 1];
	const payload = {
		uri,
		viewer: ctx.userId,
		cursor: last ? last.id : null,
		issue: {
			id: issue.id,
			projectId: issue.project_id,
			ref: `${String(issue.project_key ?? "")}-${String(issue.number ?? "")}`,
			updatedAt: issue.updated_at,
		},
		...(truncated ? { truncated: true } : {}),
		comments,
	};
	return {
		contents: [{ uri, mimeType: "application/json", text: JSON.stringify(payload) }],
	};
}

/**
 * Resolve a batch of URIs for subscription acknowledgement: malformed or unreadable URIs
 * are dropped, first-seen order is preserved, and duplicate URIs are collapsed. Each
 * distinct issue is validated once, in batches of up to 50 via the same service query a
 * single get_issue uses for visibility, so a 50-URI (25-issue) listen costs one D1 round
 * trip instead of two full issue reads per URI.
 */
export async function visibleResources(
	ctx: ServiceCtx,
	uris: readonly string[]
): Promise<ResourceRef[]> {
	const seen = new Set<string>();
	const refs: ResourceRef[] = [];
	for (const uri of uris) {
		if (seen.has(uri)) continue;
		seen.add(uri);
		const ref = parseResourceUri(uri);
		if (ref) refs.push(ref);
	}
	if (refs.length === 0) return [];

	const visibleProjectByIssue = new Map<string, string>();
	const issueIds = [...new Set(refs.map((ref) => ref.issueId))];
	for (let i = 0; i < issueIds.length; i += VISIBILITY_BATCH_SIZE) {
		const { items } = await getIssuesBatch(
			ctx,
			{ ids: issueIds.slice(i, i + VISIBILITY_BATCH_SIZE) },
			{ resource: true }
		);
		for (const item of items) {
			const id = item.id;
			const projectId = item.project_id;
			if (typeof id === "string" && typeof projectId === "string") {
				visibleProjectByIssue.set(id, projectId);
			}
		}
	}
	return refs.filter((ref) => visibleProjectByIssue.get(ref.issueId) === ref.projectId);
}

/**
 * Resolve a URI for subscription acknowledgement: null when it is malformed or its
 * issue is not readable by this caller. Used at stream open; each later read rechecks
 * access, so a stale acknowledgement cannot leak data.
 */
export async function visibleResource(ctx: ServiceCtx, uri: string): Promise<ResourceRef | null> {
	const [ref] = await visibleResources(ctx, [uri]);
	return ref ?? null;
}
