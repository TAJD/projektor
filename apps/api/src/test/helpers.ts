import { env } from "cloudflare:workers";
import { ranksBetween } from "@projektor/types";

export type JsonRpcResult<T = unknown> = { jsonrpc: "2.0"; id: unknown; result: T };
export type JsonRpcError = {
	jsonrpc: "2.0";
	id: unknown;
	error: { code: number; message: string; data?: unknown };
};

export async function hashToken(token: string): Promise<string> {
	const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
	return Array.from(new Uint8Array(buf))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

export async function seedWorkspace(slug = `test-ws-${crypto.randomUUID().slice(0, 8)}`) {
	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);
	await env.DB.prepare("INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)")
		.bind(id, "Test Workspace", slug, now)
		.run();
	return { id, slug };
}

export async function seedUser(email = "user@example.com") {
	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);
	await env.DB.prepare("INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)")
		.bind(id, email, "Test User", now)
		.run();
	return { id, email };
}

export async function seedMember(workspaceId: string, userId: string, role = "member") {
	const now = Math.floor(Date.now() / 1000);
	await env.DB.prepare(
		"INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)"
	)
		.bind(workspaceId, userId, role, now)
		.run();
}

export async function seedToken(
	workspaceId: string,
	userId: string,
	opts?: Readonly<{ scopes?: string[]; expiresAt?: number }>
): Promise<string> {
	const raw = `tok_${crypto.randomUUID().replace(/-/g, "")}`;
	const hash = await hashToken(raw);
	const now = Math.floor(Date.now() / 1000);
	await env.DB.prepare(
		`INSERT INTO api_tokens (id, workspace_id, user_id, name, token_hash, scopes, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
	)
		.bind(
			crypto.randomUUID(),
			workspaceId,
			userId,
			"test-token",
			hash,
			JSON.stringify(opts?.scopes ?? ["*"]),
			opts?.expiresAt ?? null,
			now
		)
		.run();
	return raw;
}

/** Seed a user-scoped token (NULL workspace_id — valid across all the user's workspaces). */
export async function seedUserToken(
	userId: string,
	opts?: Readonly<{ scopes?: string[]; expiresAt?: number }>
): Promise<string> {
	const raw = `tok_${crypto.randomUUID().replace(/-/g, "")}`;
	const hash = await hashToken(raw);
	const now = Math.floor(Date.now() / 1000);
	await env.DB.prepare(
		`INSERT INTO api_tokens (id, workspace_id, user_id, name, token_hash, scopes, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
	)
		.bind(
			crypto.randomUUID(),
			null,
			userId,
			"test-user-token",
			hash,
			JSON.stringify(opts?.scopes ?? ["*"]),
			opts?.expiresAt ?? null,
			now
		)
		.run();
	return raw;
}

export async function seedProject(workspaceId: string, key = "PROJ") {
	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);
	await env.DB.prepare(
		"INSERT INTO projects (id, workspace_id, name, key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
	)
		.bind(id, workspaceId, "Test Project", key, now, now)
		.run();
	return { id, key };
}

/**
 * PROJ-311: grant a user access to a project by putting them in a fresh group that
 * holds a (project, role) grant. Mirrors what an admin does through the groups UI;
 * used to give non-admin fixtures visibility now that access is default-deny.
 */
export async function seedGroupGrant(
	workspaceId: string,
	userId: string,
	projectId: string,
	role = "member"
): Promise<{ groupId: string }> {
	const now = Math.floor(Date.now() / 1000);
	const groupId = crypto.randomUUID();
	await env.DB.prepare(
		"INSERT INTO user_groups (id, workspace_id, name, description, created_at) VALUES (?, ?, ?, NULL, ?)"
	)
		.bind(groupId, workspaceId, `grp-${groupId.slice(0, 8)}`, now)
		.run();
	await env.DB.prepare(
		"INSERT INTO user_group_members (group_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?)"
	)
		.bind(groupId, userId, userId, now)
		.run();
	await env.DB.prepare(
		"INSERT INTO group_project_grants (group_id, project_id, role) VALUES (?, ?, ?)"
	)
		.bind(groupId, projectId, role)
		.run();
	return { groupId };
}

/** Returns headers needed for every authenticated request */
export function authHeaders(token: string, slug: string) {
	return {
		Authorization: `Bearer ${token}`,
		"X-Workspace-Slug": slug,
		"Content-Type": "application/json",
	};
}

export async function seedComment(
	issueId: string,
	authorId: string,
	body = "Test comment",
	authorKind?: "human" | "agent"
) {
	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);
	await env.DB.prepare(
		"INSERT INTO issue_comments (id, issue_id, author_id, body, created_at, updated_at, " +
			"author_kind) VALUES (?, ?, ?, ?, ?, ?, ?)"
	)
		.bind(id, issueId, authorId, body, now, now, authorKind ?? null)
		.run();
	return { id, body };
}

export async function postAsHuman(
	path: string,
	email: string,
	slug: string,
	payload: unknown
): Promise<Response> {
	const { SELF } = await import("cloudflare:test");
	env.DEV_USER_EMAIL = email;
	try {
		return await SELF.fetch(`http://localhost${path}`, {
			method: "POST",
			headers: { "X-Workspace-Slug": slug, "Content-Type": "application/json" },
			body: JSON.stringify(payload),
		});
	} finally {
		env.DEV_USER_EMAIL = "";
	}
}

export async function seedTaskType(
	workspaceId: string,
	opts?: Readonly<{
		id?: string;
		key?: string;
		name?: string;
		isDefault?: boolean;
		position?: number;
	}>
) {
	const id = opts?.id ?? crypto.randomUUID();
	const key = opts?.key ?? `type-${id.slice(0, 8)}`;
	await env.DB.prepare(
		`INSERT INTO task_types (id, workspace_id, key, name, color, icon, position, is_default)
     VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)`
	)
		.bind(id, workspaceId, key, opts?.name ?? key, opts?.position ?? 0, opts?.isDefault ? 1 : 0)
		.run();
	return { id, key, name: opts?.name ?? key };
}

export async function seedTaskStatus(
	workspaceId: string,
	opts?: Readonly<{
		key?: string;
		name?: string;
		category?: string;
		isDefault?: boolean;
		position?: number;
		isReviewStep?: boolean;
		isBacklog?: boolean;
	}>
) {
	const id = crypto.randomUUID();
	const key = opts?.key ?? `status-${id.slice(0, 8)}`;
	await env.DB.prepare(
		`INSERT INTO task_statuses (id, workspace_id, key, name, category, color, position, is_default, is_review_step, is_backlog)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`
	)
		.bind(
			id,
			workspaceId,
			key,
			opts?.name ?? key,
			opts?.category ?? "todo",
			opts?.position ?? 0,
			opts?.isDefault ? 1 : 0,
			opts?.isReviewStep ? 1 : 0,
			opts?.isBacklog ? 1 : 0
		)
		.run();
	return { id, key, name: opts?.name ?? key };
}

// PROJ-1188: issues.rank is unique per workspace, so a raw seeded row takes a real key above
// the current top, as createIssue does. n keys, ascending.
export async function topRanks(workspaceId: string, n = 1): Promise<string[]> {
	const row = await env.DB.prepare(
		"SELECT MIN(rank) AS top FROM issues WHERE workspace_id = ? AND rank > ''"
	)
		.bind(workspaceId)
		.first<{ top: string | null }>();
	return ranksBetween(null, row?.top ?? null, n);
}

export async function seedIssue(
	workspaceId: string,
	projectId: string,
	createdById: string,
	opts?: Readonly<{
		title?: string;
		status?: string;
		statusId?: string;
		priority?: string;
		assigneeId?: string;
		parentId?: string;
		typeId?: string;
		createdAt?: number;
	}>
) {
	const id = crypto.randomUUID();
	const now = opts?.createdAt ?? Math.floor(Date.now() / 1000);
	// Seeds run concurrently in some tests: a lost race on the top key re-reads it. Every
	// round one of the racing seeds wins, so N concurrent seeds need at most N attempts.
	for (let attempt = 0; ; attempt++) {
		const [rank] = await topRanks(workspaceId);
		try {
			await insertSeededIssue(rank);
			break;
		} catch (err) {
			if (attempt >= 20 || !String(err).includes("issues.rank")) throw err;
		}
	}
	async function insertSeededIssue(rank: string) {
		await env.DB.prepare(
			`INSERT INTO issues (id, workspace_id, project_id, number, title, body, status, status_id, priority,
       assignee_id, parent_id, type_id, created_by_id, created_at, updated_at, rank)
     SELECT ?, ?, ?, COALESCE(MAX(number), 0) + 1, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     FROM issues WHERE project_id = ?`
		)
			.bind(
				id,
				workspaceId,
				projectId,
				opts?.title ?? "Seeded issue",
				opts?.status ?? "backlog",
				opts?.statusId ?? null,
				opts?.priority ?? "none",
				opts?.assigneeId ?? null,
				opts?.parentId ?? null,
				opts?.typeId ?? null,
				createdById,
				now,
				now,
				rank,
				projectId
			)
			.run();
	}
	await env.DB.prepare(
		`UPDATE issues SET status_category = COALESCE((SELECT category FROM task_statuses WHERE id = ?), '') WHERE id = ?`
	)
		.bind(opts?.statusId ?? null, id)
		.run();
	// Multiple assignees (Dec 2026): a seeded issue must carry the same join row
	// the service writes on create, or list/get reads (assignees array,
	// assignee=me filter) would disagree with the assignee_id on the row.
	if (opts?.assigneeId) {
		await env.DB.prepare(
			`INSERT INTO issue_assignees (issue_id, user_id, workspace_id, position, created_at)
			 VALUES (?, ?, ?, 0, ?)`
		)
			.bind(id, opts.assigneeId, workspaceId, now)
			.run();
	}
	const row = await env.DB.prepare("SELECT number FROM issues WHERE id = ?")
		.bind(id)
		.first<{ number: number }>();
	return { id, number: row!.number, createdAt: now };
}

export async function seedIssues(
	workspaceId: string,
	projectId: string,
	createdById: string,
	rows: ReadonlyArray<Readonly<{ title: string; createdAt: number }>>
): Promise<string[]> {
	const ids = rows.map(() => crypto.randomUUID());
	const ranks = await topRanks(workspaceId, rows.length);
	await env.DB.batch(
		rows.map((row, i) =>
			env.DB.prepare(
				`INSERT INTO issues (id, workspace_id, project_id, number, title, body, status, status_id, priority,
       assignee_id, parent_id, type_id, created_by_id, created_at, updated_at, status_category, rank)
     SELECT ?, ?, ?, COALESCE(MAX(number), 0) + 1, ?, '', 'backlog', NULL, 'none', NULL, NULL, NULL, ?, ?, ?, '', ?
     FROM issues WHERE project_id = ?`
			).bind(
				ids[i],
				workspaceId,
				projectId,
				row.title,
				createdById,
				row.createdAt,
				row.createdAt,
				ranks[rows.length - 1 - i],
				projectId
			)
		)
	);
	return ids;
}

export async function seedCustomFieldDef(
	workspaceId: string,
	opts: Readonly<{
		key: string;
		label?: string;
		type?: string;
		options?: string[];
		projectId?: string | null;
	}>
) {
	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);
	await env.DB.prepare(
		`INSERT INTO custom_field_definitions (id, workspace_id, project_id, key, label, type, options, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
	)
		.bind(
			id,
			workspaceId,
			opts.projectId ?? null,
			opts.key,
			opts.label ?? opts.key,
			opts.type ?? "text",
			opts.options ? JSON.stringify(opts.options) : null,
			now
		)
		.run();
	return { id, key: opts.key };
}

export async function seedCustomFieldValue(issueId: string, fieldId: string, value: string) {
	await env.DB.prepare(
		`INSERT INTO custom_field_values (issue_id, field_id, value) VALUES (?, ?, ?)
     ON CONFLICT(issue_id, field_id) DO UPDATE SET value = excluded.value`
	)
		.bind(issueId, fieldId, value)
		.run();
}

export async function seedIssueTags(
	workspaceId: string,
	projectId: string,
	issueId: string,
	names: readonly string[]
) {
	const now = Math.floor(Date.now() / 1000);
	for (const name of names) {
		await env.DB.prepare(
			`INSERT INTO project_tags (id, workspace_id, project_id, name, name_fold, color, created_at, updated_at)
			 VALUES (?, ?, ?, ?, lower(?), '#0090ff', ?, ?) ON CONFLICT (project_id, name_fold) DO NOTHING`
		)
			.bind(crypto.randomUUID(), workspaceId, projectId, name, name, now, now)
			.run();
		await env.DB.prepare(
			`INSERT OR IGNORE INTO issue_tags (issue_id, tag_id, workspace_id, project_id)
			 SELECT ?, id, workspace_id, project_id FROM project_tags WHERE project_id = ? AND name_fold = lower(?)`
		)
			.bind(issueId, projectId, name)
			.run();
	}
}

/**
 * Seed an agent (or human) session plus an active issue lease directly, bypassing the
 * claim flow. `live: true` (default) means an active session heartbeating within the
 * TTL (a live lease); `live: false` means an ended session with a stale heartbeat (the
 * issue was agent-worked but no lease is currently live).
 */
export async function seedAgentLease(
	workspaceId: string,
	issueId: string,
	opts?: Readonly<{ kind?: "agent" | "human"; live?: boolean; name?: string; userId?: string }>
): Promise<{ agentSessionId: string; leaseId: string }> {
	const now = Math.floor(Date.now() / 1000);
	const live = opts?.live ?? true;
	const agentSessionId = crypto.randomUUID();
	await env.DB.prepare(
		`INSERT INTO agent_sessions
       (id, workspace_id, issue_id, token_id, name, kind, status, started_at, last_heartbeat_at, ended_at, user_id)
     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`
	)
		.bind(
			agentSessionId,
			workspaceId,
			issueId,
			opts?.name ?? "seed-agent",
			opts?.kind ?? "agent",
			live ? "active" : "ended",
			now,
			live ? now : now - 1000,
			live ? null : now,
			opts?.userId ?? null
		)
		.run();
	const leaseId = crypto.randomUUID();
	await env.DB.prepare(
		`INSERT INTO issue_leases (id, workspace_id, issue_id, agent_session_id, claimed_at, released_at, release_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
	)
		.bind(
			leaseId,
			workspaceId,
			issueId,
			agentSessionId,
			now,
			live ? null : now,
			live ? null : "agent_ended"
		)
		.run();
	return { agentSessionId, leaseId };
}

/** Seed a complete workspace + user + member + token in one call */
export async function seedFixture(
	opts?: Readonly<{ slug?: string; email?: string; role?: string }>
) {
	const workspace = await seedWorkspace(opts?.slug ?? `ws-${crypto.randomUUID().slice(0, 8)}`);
	const user = await seedUser(opts?.email ?? `u-${crypto.randomUUID().slice(0, 8)}@example.com`);
	await seedMember(workspace.id, user.id, opts?.role ?? "member");
	const token = await seedToken(workspace.id, user.id);
	return { workspace, user, token };
}

/** Seed a workspace fixture plus a project in it — the common `beforeEach` shape across API tests. */
export async function seedProjectFixture(opts?: Readonly<{ role?: string; email?: string }>) {
	const fixture = await seedFixture({ role: opts?.role, email: opts?.email });
	const project = await seedProject(fixture.workspace.id);
	// PROJ-311: access is default-deny, so a non-admin fixture would otherwise see
	// nothing. Grant the fixture user their workspace role on the project so the
	// pre-existing (pre-groups) behaviour is preserved for all these tests.
	const role = opts?.role ?? "member";
	if (role === "member" || role === "viewer") {
		await seedGroupGrant(fixture.workspace.id, fixture.user.id, project.id, role);
	}
	return {
		token: fixture.token,
		slug: fixture.workspace.slug,
		workspaceId: fixture.workspace.id,
		userId: fixture.user.id,
		projectId: project.id,
	};
}

/** Seed a project fixture plus an issue in it. */
export async function seedIssueFixture(opts?: Readonly<{ role?: string; issueTitle?: string }>) {
	const base = await seedProjectFixture({ role: opts?.role });
	const issue = await seedIssue(base.workspaceId, base.projectId, base.userId, {
		title: opts?.issueTitle ?? "Test Issue",
	});
	return { ...base, issueId: issue.id };
}

/**
 * Seed a single workspace with owner, member, and viewer principals — each with their own token.
 * Used by authorization tests that need to assert role-based 403s within the same workspace.
 *
 * Scaffolding note: when scopes are enforced at the middleware level, extend each seedToken call
 * here (or in individual tests) with the opts.scopes parameter to exercise restricted-scope paths.
 */
export async function seedWorkspaceRoles() {
	const workspace = await seedWorkspace(`ws-${crypto.randomUUID().slice(0, 8)}`);

	const ownerUser = await seedUser(`owner-${crypto.randomUUID().slice(0, 8)}@example.com`);
	await seedMember(workspace.id, ownerUser.id, "owner");
	const ownerToken = await seedToken(workspace.id, ownerUser.id);

	const memberUser = await seedUser(`member-${crypto.randomUUID().slice(0, 8)}@example.com`);
	await seedMember(workspace.id, memberUser.id, "member");
	const memberToken = await seedToken(workspace.id, memberUser.id);

	const viewerUser = await seedUser(`viewer-${crypto.randomUUID().slice(0, 8)}@example.com`);
	await seedMember(workspace.id, viewerUser.id, "viewer");
	const viewerToken = await seedToken(workspace.id, viewerUser.id);

	return {
		workspace,
		owner: { user: ownerUser, token: ownerToken },
		member: { user: memberUser, token: memberToken },
		viewer: { user: viewerUser, token: viewerToken },
	};
}

// PROJ-893: a failed tools/call is a *result* with `isError: true`, whose single text
// content item is `{"error": {code, message, fields?, hint?, details?}}` — not a JSON-RPC
// `error`. JSON-RPC errors remain only for protocol faults (parse error, invalid request,
// method not found, unknown tool) and unexpected internal failures.
export type ToolErrorBody = {
	code:
		| "not_found"
		| "forbidden"
		| "conflict"
		| "validation"
		| "payload_too_large"
		| "rate_limited";
	message: string;
	fields?: Record<string, string[]>;
	hint?: string;
	details?: Record<string, unknown>;
};

/**
 * The `{error}` body of a failed tools/call, given the parsed JSON-RPC response, or
 * `undefined` when the call succeeded or failed as a JSON-RPC protocol error (check
 * `.error` on the response for that).
 */
export function toolError(response: unknown): ToolErrorBody | undefined {
	const result = (
		response as { result?: { isError?: boolean; content?: Array<{ type: string; text: string }> } }
	)?.result;
	if (!result?.isError) return undefined;
	const text = result.content?.[0]?.text;
	if (typeof text !== "string") return undefined;
	return (JSON.parse(text) as { error: ToolErrorBody }).error;
}
