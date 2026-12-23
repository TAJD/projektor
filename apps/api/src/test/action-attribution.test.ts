import { createExecutionContext, env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { app, purgeExpiredRetentionData } from "../index";
import {
	authHeaders,
	type JsonRpcError,
	type JsonRpcResult,
	postAsHuman,
	seedComment,
	seedFixture,
	seedGroupGrant,
	seedIssue,
	seedMember,
	seedProject,
	seedProjectFixture,
	seedToken,
	seedUser,
} from "./helpers";

type McpContent = { content: Array<{ text: string }> };
type Row = Record<string, unknown>;

async function asHuman<T>(email: string, fn: () => Promise<T>): Promise<T> {
	const prev = env.DEV_USER_EMAIL;
	env.DEV_USER_EMAIL = email;
	try {
		return await fn();
	} finally {
		env.DEV_USER_EMAIL = prev;
	}
}

function parseMcpTool(body: JsonRpcResult<McpContent> | JsonRpcError): Row {
	if ("error" in body && body.error) throw new Error(`MCP error: ${body.error.message}`);
	return JSON.parse((body as JsonRpcResult<McpContent>).result.content[0].text) as Row;
}

async function oauthMcpCall(
	opts: Readonly<{
		workspaceId: string;
		userId: string;
		email: string;
		name: string;
		grantId: string;
		toolName: string;
		args: Row;
	}>
): Promise<Row> {
	const execCtx = Object.assign(createExecutionContext(), {
		props: {
			userId: opts.userId,
			email: opts.email,
			name: opts.name,
			workspaceId: opts.workspaceId,
			scopes: ["projektor:read", "projektor:write"],
			clientId: "https://client.example.com/oauth.json",
		},
	});
	const res = await app.request(
		`http://localhost/mcp/${opts.workspaceId}`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${opts.userId}:${opts.grantId}:secret`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: opts.toolName, arguments: opts.args },
			}),
		},
		env,
		execCtx
	);
	return parseMcpTool((await res.json()) as JsonRpcResult<McpContent> | JsonRpcError);
}

async function bearerMcpCall(
	workspaceId: string,
	token: string,
	slug: string,
	toolName: string,
	args: Row
): Promise<Row> {
	const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers: authHeaders(token, slug),
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: toolName, arguments: args },
		}),
	});
	return parseMcpTool((await res.json()) as JsonRpcResult<McpContent> | JsonRpcError);
}

describe("Action attribution for comments and activity", () => {
	let workspaceId: string;
	let slug: string;
	let projectId: string;
	let userId: string;
	let email: string;
	let ownerToken: string;
	let issueId: string;

	const restComments = async (id = issueId) =>
		(await (
			await SELF.fetch(`http://localhost/api/issues/${id}/comments`, {
				headers: authHeaders(ownerToken, slug),
			})
		).json()) as Row[];

	const restActivity = async (pid = projectId) =>
		(await (
			await SELF.fetch(`http://localhost/api/projects/${pid}/activity`, {
				headers: authHeaders(ownerToken, slug),
			})
		).json()) as Row[];

	const mintWorkspaceToken = async (body: Row) => {
		const res = await asHuman(email, () =>
			SELF.fetch(`http://localhost/api/workspaces/${slug}/tokens`, {
				method: "POST",
				headers: { "X-Workspace-Slug": slug, "Content-Type": "application/json" },
				body: JSON.stringify(body),
			})
		);
		expect(res.status).toBe(201);
		return (await res.json()) as { id: string; token: string; displayName: string | null };
	};

	beforeEach(async () => {
		email = `alex-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const f = await seedProjectFixture({ role: "owner", email });
		({ workspaceId, slug, projectId, userId, token: ownerToken } = f);
		await env.DB.prepare("UPDATE users SET name = ? WHERE id = ?")
			.bind("Alex Rivera", userId)
			.run();
		issueId = (await seedIssue(workspaceId, projectId, userId, { title: "Attribution target" })).id;
	});

	it("keeps human comments plain and preserves historical comments without guessing", async () => {
		await seedComment(issueId, userId, "historical comment");
		const res = await postAsHuman(`/api/issues/${issueId}/comments`, email, slug, {
			body: "human comment",
		});
		expect(res.status).toBe(201);

		const comments = await restComments();
		expect(comments).toMatchObject([
			{ body: "historical comment", author_name: "Alex Rivera", author_kind: null },
			{ body: "human comment", author_name: "Alex Rivera", author_kind: "human" },
		]);
		expect(comments[0].agent_name).toBeUndefined();
		expect(comments[1].agent_name).toBeUndefined();
	});

	it("distinguishes two OAuth sessions across create_issue, add_comment, update_issue, and project activity", async () => {
		const grantA = `grant-a-${crypto.randomUUID().slice(0, 6)}`;
		const grantB = `grant-b-${crypto.randomUUID().slice(0, 6)}`;
		const baseOAuth = { workspaceId, userId, email, name: "Alex Rivera" };

		const sessionAId = (
			await oauthMcpCall({
				...baseOAuth,
				grantId: grantA,
				toolName: "register_agent",
				args: { name: "Release reviewer", issueId },
			})
		).id as string;
		const sessionBId = (
			await oauthMcpCall({
				...baseOAuth,
				grantId: grantB,
				toolName: "register_agent",
				args: { name: "Triage assistant", issueId },
			})
		).id as string;

		// issue_created under grant A
		await oauthMcpCall({
			...baseOAuth,
			grantId: grantA,
			toolName: "create_issue",
			args: { projectId, title: "Created by reviewer", agentSessionId: sessionAId },
		});

		// Direct comments: explicit session on grant A, lone live session auto-resolved on grant B
		await oauthMcpCall({
			...baseOAuth,
			grantId: grantA,
			toolName: "add_comment",
			args: { issueId, body: "Reviewed release notes", agentSessionId: sessionAId },
		});
		await oauthMcpCall({
			...baseOAuth,
			grantId: grantB,
			toolName: "add_comment",
			args: { issueId, body: "Triaged priority" },
		});

		// update_issue with comment + status transition under grant A
		await oauthMcpCall({
			...baseOAuth,
			grantId: grantA,
			toolName: "update_issue",
			args: {
				id: issueId,
				status: "in_progress",
				comment: "Moving to in progress",
				agentSessionId: sessionAId,
			},
		});

		const expected = [
			["Reviewed release notes", "Release reviewer", sessionAId],
			["Triaged priority", "Triage assistant", sessionBId],
			["Moving to in progress", "Release reviewer", sessionAId],
		];

		expect(
			(await restComments()).map((c) => [c.body, c.agent_name, c.agent_session_id, c.author_name])
		).toEqual(expected.map(([body, name, sid]) => [body, name, sid, "Alex Rivera"]));

		const mcpComments = (
			await bearerMcpCall(workspaceId, ownerToken, slug, "list_comments", { issueId })
		).items as Row[];
		expect(mcpComments.map((c) => [c.body, c.agentName, c.agentSessionId, c.author])).toEqual(
			expected.map(([body, name, sid]) => [body, name, sid, "Alex Rivera"])
		);

		// REST and MCP project activity parity across issue_created, issue_commented, issue_status_changed
		for (const events of [
			await restActivity(),
			(await bearerMcpCall(workspaceId, ownerToken, slug, "list_project_activity", { projectId }))
				.items as Row[],
		]) {
			const created = events.find(
				(e) => e.type === "issue_created" && e.summary === "Created by reviewer"
			);
			expect(created).toMatchObject({
				actor: userId,
				actor_name: "Alex Rivera",
				author_kind: "agent",
				agent_name: "Release reviewer",
			});

			const statusEvt = events.find((e) => e.type === "issue_status_changed");
			expect(statusEvt).toMatchObject({
				actor: userId,
				actor_name: "Alex Rivera",
				author_kind: "agent",
				agent_name: "Release reviewer",
			});

			const commentEvents = events.filter((e) => e.type === "issue_commented");
			expect(commentEvents.map((e) => e.agent_name).sort()).toEqual([
				"Release reviewer",
				"Release reviewer",
				"Triage assistant",
			]);
			expect(commentEvents.every((e) => e.actor_name === "Alex Rivera")).toBe(true);
		}
	});

	it("never attributes to lease holders, spoofed sessions, legacy unowned sessions, or ambiguous multi-session credentials", async () => {
		const grantHolder = `grant-h-${crypto.randomUUID().slice(0, 6)}`;
		const grantOther = `grant-o-${crypto.randomUUID().slice(0, 6)}`;
		const grantShared = `grant-s-${crypto.randomUUID().slice(0, 6)}`;
		const baseOAuth = { workspaceId, userId, email, name: "Alex Rivera" };

		// Lease holder on grantHolder
		const leaseSessId = (
			await oauthMcpCall({
				...baseOAuth,
				grantId: grantHolder,
				toolName: "register_agent",
				args: { name: "Current lease holder", issueId },
			})
		).id as string;
		await oauthMcpCall({
			...baseOAuth,
			grantId: grantHolder,
			toolName: "claim_issue",
			args: { issueId, agentId: leaseSessId },
		});

		// 1. Sessionless OAuth grant must not inherit lease holder
		await oauthMcpCall({
			...baseOAuth,
			grantId: grantOther,
			toolName: "add_comment",
			args: { issueId, body: "no session" },
		});
		// 2. Cross-grant spoof of another grant's session
		await oauthMcpCall({
			...baseOAuth,
			grantId: grantOther,
			toolName: "add_comment",
			args: { issueId, body: "cross-grant spoof", agentSessionId: leaseSessId },
		});
		// 3. Cross-user spoof of Alex's session
		const bob = await seedUser(`bob-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, bob.id, "member");
		await seedGroupGrant(workspaceId, bob.id, projectId, "member");
		const bobToken = await seedToken(workspaceId, bob.id);
		await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			method: "POST",
			headers: authHeaders(bobToken, slug),
			body: JSON.stringify({ body: "cross-user spoof", agentSessionId: leaseSessId }),
		});
		// 4. Legacy session without user_id or credential_id — rejected even for workspace owner;
		//    falls back to generic agent (no displayName) or the token's own authorized displayName
		const legacySessionId = crypto.randomUUID();
		const now = Math.floor(Date.now() / 1000);
		await env.DB.prepare(
			`INSERT INTO agent_sessions
			   (id, workspace_id, issue_id, token_id, name, kind, status, started_at, last_heartbeat_at, ended_at, user_id, credential_id)
			 VALUES (?, ?, ?, NULL, ?, 'agent', 'active', ?, ?, NULL, NULL, NULL)`
		)
			.bind(legacySessionId, workspaceId, issueId, "Unverified legacy session", now, now)
			.run();
		await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			method: "POST",
			headers: authHeaders(ownerToken, slug),
			body: JSON.stringify({ body: "legacy session generic", agentSessionId: legacySessionId }),
		});
		const namedTok = await mintWorkspaceToken({
			name: "internal-tok",
			displayName: "Nightly checks",
			scopes: ["read", "write"],
		});
		await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			method: "POST",
			headers: authHeaders(namedTok.token, slug),
			body: JSON.stringify({
				body: "legacy session token fallback",
				agentSessionId: legacySessionId,
			}),
		});
		// 5. Two live sessions on one shared credential: omitted agentSessionId is not guessed, explicit works
		await oauthMcpCall({
			...baseOAuth,
			grantId: grantShared,
			toolName: "register_agent",
			args: { name: "Worker 1", issueId },
		});
		const worker2Id = (
			await oauthMcpCall({
				...baseOAuth,
				grantId: grantShared,
				toolName: "register_agent",
				args: { name: "Worker 2", issueId },
			})
		).id as string;
		await oauthMcpCall({
			...baseOAuth,
			grantId: grantShared,
			toolName: "add_comment",
			args: { issueId, body: "ambiguous shared credential" },
		});
		await oauthMcpCall({
			...baseOAuth,
			grantId: grantShared,
			toolName: "add_comment",
			args: { issueId, body: "explicit worker 2", agentSessionId: worker2Id },
		});

		const comments = await restComments();
		expect(
			comments.map((c) => ({
				body: c.body,
				author_kind: c.author_kind,
				agent_name: c.agent_name,
				agent_session_id: c.agent_session_id,
			}))
		).toEqual([
			{
				body: "no session",
				author_kind: "agent",
				agent_name: undefined,
				agent_session_id: undefined,
			},
			{
				body: "cross-grant spoof",
				author_kind: "agent",
				agent_name: undefined,
				agent_session_id: undefined,
			},
			{
				body: "cross-user spoof",
				author_kind: "agent",
				agent_name: undefined,
				agent_session_id: undefined,
			},
			{
				body: "legacy session generic",
				author_kind: "agent",
				agent_name: undefined,
				agent_session_id: undefined,
			},
			{
				body: "legacy session token fallback",
				author_kind: "agent",
				agent_name: "Nightly checks",
				agent_session_id: undefined,
			},
			{
				body: "ambiguous shared credential",
				author_kind: "agent",
				agent_name: undefined,
				agent_session_id: undefined,
			},
			{
				body: "explicit worker 2",
				author_kind: "agent",
				agent_name: "Worker 2",
				agent_session_id: worker2Id,
			},
		]);
	});

	it("uses only opt-in token displayName and never exposes private names, secrets, hashes, or ids", async () => {
		const privateTok = await mintWorkspaceToken({
			name: "private-ops-laptop-key",
			scopes: ["read", "write"],
		});
		expect(privateTok.displayName).toBeNull();

		const sharedTok = await mintWorkspaceToken({
			name: "internal-ci-secret-name",
			displayName: "Nightly checks",
			scopes: ["read", "write"],
		});
		expect(sharedTok.displayName).toBe("Nightly checks");

		await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			method: "POST",
			headers: authHeaders(privateTok.token, slug),
			body: JSON.stringify({ body: "from private token" }),
		});
		await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			method: "POST",
			headers: authHeaders(sharedTok.token, slug),
			body: JSON.stringify({ body: "from shared token" }),
		});

		const raw = await (
			await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
				headers: authHeaders(ownerToken, slug),
			})
		).text();
		for (const forbidden of [
			"private-ops-laptop-key",
			"internal-ci-secret-name",
			privateTok.id,
			sharedTok.id,
			privateTok.token,
			sharedTok.token,
		]) {
			expect(raw).not.toContain(forbidden);
		}

		const comments = JSON.parse(raw) as Row[];
		expect(comments[0]).toMatchObject({ body: "from private token", author_kind: "agent" });
		expect(comments[0].agent_name).toBeUndefined();
		expect(comments[1]).toMatchObject({
			body: "from shared token",
			author_kind: "agent",
			agent_name: "Nightly checks",
		});
	});

	it("preserves historical attribution across 90-day session retention cleanup and token rename/revocation", async () => {
		// 1. Workspace token rename + revocation
		const tok = await mintWorkspaceToken({
			name: "ci-internal",
			displayName: "CI Runner v1",
			scopes: ["read", "write"],
		});
		await SELF.fetch(`http://localhost/api/issues/${issueId}`, {
			method: "PATCH",
			headers: authHeaders(tok.token, slug),
			body: JSON.stringify({ status: "in_progress", comment: "v1 check passed" }),
		});

		// Bearer token cannot update its own displayName
		expect(
			(
				await SELF.fetch(`http://localhost/api/workspaces/${slug}/tokens/${tok.id}`, {
					method: "PATCH",
					headers: authHeaders(tok.token, slug),
					body: JSON.stringify({ displayName: "Hijacked" }),
				})
			).status
		).toBe(403);

		// Human renames displayName -> affects only future writes
		expect(
			(
				await asHuman(email, () =>
					SELF.fetch(`http://localhost/api/workspaces/${slug}/tokens/${tok.id}`, {
						method: "PATCH",
						headers: { "X-Workspace-Slug": slug, "Content-Type": "application/json" },
						body: JSON.stringify({ displayName: "CI Runner v2" }),
					})
				)
			).status
		).toBe(200);
		await SELF.fetch(`http://localhost/api/issues/${issueId}/comments`, {
			method: "POST",
			headers: authHeaders(tok.token, slug),
			body: JSON.stringify({ body: "v2 check passed" }),
		});

		// Revoke token completely
		expect(
			(
				await asHuman(email, () =>
					SELF.fetch(`http://localhost/api/workspaces/${slug}/tokens/${tok.id}`, {
						method: "DELETE",
						headers: { "X-Workspace-Slug": slug },
					})
				)
			).status
		).toBe(200);

		// 2. Lease-less OAuth session that ends and is purged by 90-day retention cleanup
		const grantId = `grant-ret-${crypto.randomUUID().slice(0, 6)}`;
		const baseOAuth = { workspaceId, userId, email, name: "Alex Rivera", grantId };
		const sessId = (
			await oauthMcpCall({
				...baseOAuth,
				toolName: "register_agent",
				args: { name: "Release reviewer", issueId },
			})
		).id as string;
		await oauthMcpCall({
			...baseOAuth,
			toolName: "create_issue",
			args: { projectId, title: "Retention issue", agentSessionId: sessId },
		});
		await oauthMcpCall({
			...baseOAuth,
			toolName: "add_comment",
			args: { issueId, body: "Reviewed before cleanup", agentSessionId: sessId },
		});
		await oauthMcpCall({ ...baseOAuth, toolName: "end_agent", args: { id: sessId } });

		// Age ended_at beyond 90 days and run the real retention cron
		const expiredTs = Math.floor(Date.now() / 1000) - 91 * 86400;
		await env.DB.prepare("UPDATE agent_sessions SET ended_at = ? WHERE id = ?")
			.bind(expiredTs, sessId)
			.run();
		await purgeExpiredRetentionData(env);

		// Prove the session row itself was genuinely deleted by retention cleanup
		expect(
			await env.DB.prepare("SELECT id FROM agent_sessions WHERE id = ?").bind(sessId).first()
		).toBeNull();

		// Past comments and activity still retain their immutable attribution
		expect((await restComments()).map((c) => [c.body, c.agent_name])).toEqual([
			["v1 check passed", "CI Runner v1"],
			["v2 check passed", "CI Runner v2"],
			["Reviewed before cleanup", "Release reviewer"],
		]);

		const events = await restActivity();
		expect(events.find((e) => e.type === "issue_status_changed")).toMatchObject({
			actor_name: "Alex Rivera",
			author_kind: "agent",
			agent_name: "CI Runner v1",
		});
		expect(
			events.find((e) => e.type === "issue_created" && e.summary === "Retention issue")
		).toMatchObject({
			actor_name: "Alex Rivera",
			author_kind: "agent",
			agent_name: "Release reviewer",
		});
		expect(
			events.find((e) => e.type === "issue_commented" && e.agent_name === "Release reviewer")
		).toMatchObject({
			actor_name: "Alex Rivera",
			author_kind: "agent",
			agent_name: "Release reviewer",
		});
	});

	it("supports opt-in displayName on personal access tokens (/auth/tokens) and rejects agent edits", async () => {
		const patEmail = `pat-owner-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const f = await seedFixture({ role: "owner", email: patEmail });
		const proj = await seedProject(f.workspace.id, "PAT");
		const iss = await seedIssue(f.workspace.id, proj.id, f.user.id);

		const mintRes = await asHuman(patEmail, () =>
			SELF.fetch("http://localhost/auth/tokens", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: "my-private-pat",
					displayName: "Release CLI",
					scopes: ["read", "write"],
				}),
			})
		);
		expect(mintRes.status).toBe(201);
		const { token: pat } = (await mintRes.json()) as { token: string };

		await SELF.fetch(`http://localhost/api/issues/${iss.id}/comments`, {
			method: "POST",
			headers: authHeaders(pat, f.workspace.slug),
			body: JSON.stringify({ body: "posted via PAT" }),
		});

		const row = await env.DB.prepare("SELECT id FROM api_tokens WHERE name = ? AND user_id = ?")
			.bind("my-private-pat", f.user.id)
			.first<{ id: string }>();
		expect(row).not.toBeNull();

		// PAT cannot edit its own displayName
		expect(
			(
				await SELF.fetch(`http://localhost/auth/tokens/${row!.id}`, {
					method: "PATCH",
					headers: authHeaders(pat, f.workspace.slug),
					body: JSON.stringify({ displayName: "Should fail" }),
				})
			).status
		).toBe(403);

		// Human clears displayName -> future write drops agent_name, past write stays intact
		expect(
			(
				await asHuman(patEmail, () =>
					SELF.fetch(`http://localhost/auth/tokens/${row!.id}`, {
						method: "PATCH",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ displayName: null }),
					})
				)
			).status
		).toBe(200);

		await SELF.fetch(`http://localhost/api/issues/${iss.id}/comments`, {
			method: "POST",
			headers: authHeaders(pat, f.workspace.slug),
			body: JSON.stringify({ body: "after clearing displayName" }),
		});

		const comments = (await (
			await SELF.fetch(`http://localhost/api/issues/${iss.id}/comments`, {
				headers: authHeaders(f.token, f.workspace.slug),
			})
		).json()) as Row[];
		expect(comments[0]).toMatchObject({ body: "posted via PAT", agent_name: "Release CLI" });
		expect(comments[1]).toMatchObject({ body: "after clearing displayName", author_kind: "agent" });
		expect(comments[1].agent_name).toBeUndefined();
	});
});
