import { env, SELF } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_COMMENTS_IN_RESOURCE } from "../mcp/resources";
import {
	authHeaders,
	type JsonRpcError,
	type JsonRpcResult,
	seedComment,
	seedGroupGrant,
	seedIssue,
	seedIssueFixture,
	seedMember,
	seedProject,
	seedTaskStatus,
	seedToken,
	seedUser,
} from "./helpers";

const MODERN_VERSION = "2026-07-28";

function modernMeta(overrides: Record<string, unknown> = {}) {
	return {
		"io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
		"io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
		"io.modelcontextprotocol/clientCapabilities": {},
		...overrides,
	};
}

function modernHeaders(
	token: string,
	slug: string,
	method: string,
	name?: string
): Record<string, string> {
	return {
		...authHeaders(token, slug),
		"MCP-Protocol-Version": MODERN_VERSION,
		"Mcp-Method": method,
		...(name === undefined ? {} : { "Mcp-Name": name }),
	};
}

function issueUri(projectId: string, issueId: string) {
	return `projektor://projects/${projectId}/issues/${issueId}`;
}

function commentsUri(projectId: string, issueId: string) {
	return `${issueUri(projectId, issueId)}/comments`;
}

async function legacyCall(
	workspaceId: string,
	token: string,
	slug: string,
	method: string,
	params: unknown = {},
	id: number = 1
): Promise<{ status: number; body: JsonRpcResult<Record<string, unknown>> | JsonRpcError }> {
	const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers: authHeaders(token, slug),
		body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
	});
	return { status: res.status, body: (await res.json()) as never };
}

async function modernCall(
	workspaceId: string,
	token: string,
	slug: string,
	method: string,
	params: Record<string, unknown> = {},
	opts: Readonly<{ id?: number; hiddenMeta?: Record<string, unknown> }> = {}
): Promise<{
	status: number;
	headers: Headers;
	body: JsonRpcResult<Record<string, unknown>> | JsonRpcError;
}> {
	const name =
		method === "resources/read"
			? (params.uri as string | undefined)
			: method === "tools/call" || method === "prompts/get"
				? (params.name as string | undefined)
				: undefined;
	const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers: modernHeaders(token, slug, method, name),
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: opts.id ?? 1,
			method,
			params: { ...params, _meta: modernMeta(opts.hiddenMeta) },
		}),
	});
	return { status: res.status, headers: res.headers, body: (await res.json()) as never };
}

describe("MCP resources", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let userId: string;
	let projectId: string;
	let issueId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId, issueId } = await seedIssueFixture({
			role: "member",
		}));
	});

	const restoreHub = env.WORKSPACE_HUB;
	afterEach(() => {
		env.WORKSPACE_HUB = restoreHub;
	});

	it("keeps legacy initialize, tools/list and tools/call working", async () => {
		const init = await legacyCall(workspaceId, token, slug, "initialize");
		expect(init.status).toBe(200);
		const initResult = (init.body as JsonRpcResult<Record<string, unknown>>).result;
		expect(initResult.protocolVersion).toBe("2025-11-25");
		expect(initResult.capabilities).toHaveProperty("resources");
		expect(initResult.capabilities).toHaveProperty("tools");

		const tools = await legacyCall(workspaceId, token, slug, "tools/list");
		const toolList = (tools.body as JsonRpcResult<{ tools: Array<{ name: string }> }>).result.tools;
		expect(toolList.some((t) => t.name === "get_issue")).toBe(true);
	});

	it("lists visible issues as state and comments resources, plus templates", async () => {
		const list = await legacyCall(workspaceId, token, slug, "resources/list");
		const resources = (
			list.body as JsonRpcResult<{ resources: Array<{ uri: string; mimeType: string }> }>
		).result.resources;
		const uris = resources.map((r) => r.uri);
		expect(uris).toContain(issueUri(projectId, issueId));
		expect(uris).toContain(commentsUri(projectId, issueId));
		expect(resources.every((r) => r.mimeType === "application/json")).toBe(true);

		const templates = await legacyCall(workspaceId, token, slug, "resources/templates/list");
		const resourceTemplates = (
			templates.body as JsonRpcResult<{
				resourceTemplates: Array<{ uriTemplate: string }>;
			}>
		).result.resourceTemplates;
		const templateUris = resourceTemplates.map((t) => t.uriTemplate);
		expect(templateUris).toContain(issueUri("{projectId}", "{issueId}"));
		expect(templateUris).toContain(commentsUri("{projectId}", "{issueId}"));
	});

	it("reads issue state and the comment thread with viewer id and cursor", async () => {
		const issueRes = await legacyCall(workspaceId, token, slug, "resources/read", {
			uri: issueUri(projectId, issueId),
		});
		const issueContent = (
			issueRes.body as JsonRpcResult<{
				contents: Array<{ uri: string; mimeType: string; text: string }>;
			}>
		).result.contents[0];
		const issuePayload = JSON.parse(issueContent.text) as {
			viewer: string;
			cursor: number;
			issue: { id: string; ref: string; updatedAt: number };
		};
		expect(issueContent.uri).toBe(issueUri(projectId, issueId));
		expect(issuePayload.viewer).toBe(userId);
		expect(issuePayload.issue.id).toBe(issueId);
		expect(issuePayload.issue.ref).toMatch(/^PROJ-\d+$/);
		expect(typeof issuePayload.issue.updatedAt).toBe("number");

		const comment = await seedComment(issueId, userId, "First reply", "agent");
		const commentsRes = await legacyCall(workspaceId, token, slug, "resources/read", {
			uri: commentsUri(projectId, issueId),
		});
		const commentsContent = (
			commentsRes.body as JsonRpcResult<{
				contents: Array<{ text: string }>;
			}>
		).result.contents[0];
		const commentsPayload = JSON.parse(commentsContent.text) as {
			viewer: string;
			cursor: string;
			comments: Array<Record<string, unknown>>;
		};
		expect(commentsPayload.viewer).toBe(userId);
		expect(commentsPayload.comments).toHaveLength(1);
		expect(commentsPayload.comments[0]).toMatchObject({
			id: comment.id,
			authorId: userId,
			authorKind: "agent",
			body: "First reply",
		});
		expect(commentsPayload.cursor).toBe(comment.id);
	});

	it("exposes the status category and server-computed closed state for custom statuses", async () => {
		const readIssue = async (id: string) => {
			const res = await legacyCall(workspaceId, token, slug, "resources/read", {
				uri: issueUri(projectId, id),
			});
			const content = (
				res.body as JsonRpcResult<{
					contents: Array<{ text: string }>;
				}>
			).result.contents[0];
			return JSON.parse(content.text) as {
				issue: { statusCategory: string | null; closed: boolean };
			};
		};

		const shipped = await seedTaskStatus(workspaceId, {
			key: "shipped",
			name: "Shipped",
			category: "done",
			position: 10,
		});
		const withdrawn = await seedTaskStatus(workspaceId, {
			key: "withdrawn",
			name: "Withdrawn",
			category: "cancelled",
			position: 11,
		});
		const triaged = await seedTaskStatus(workspaceId, {
			key: "triaged",
			name: "Triaged",
			category: "todo",
			position: 12,
		});
		const shippedIssue = await seedIssue(workspaceId, projectId, userId, {
			title: "Shipped custom status",
			status: shipped.key,
			statusId: shipped.id,
		});
		const withdrawnIssue = await seedIssue(workspaceId, projectId, userId, {
			title: "Withdrawn custom status",
			status: withdrawn.key,
			statusId: withdrawn.id,
		});
		const triagedIssue = await seedIssue(workspaceId, projectId, userId, {
			title: "Open custom status",
			status: triaged.key,
			statusId: triaged.id,
		});
		const legacyDoneIssue = await seedIssue(workspaceId, projectId, userId, {
			title: "Legacy done key",
			status: "done",
		});

		expect(await readIssue(shippedIssue.id)).toMatchObject({
			issue: { statusCategory: "done", closed: true },
		});
		expect(await readIssue(withdrawnIssue.id)).toMatchObject({
			issue: { statusCategory: "cancelled", closed: true },
		});
		expect(await readIssue(triagedIssue.id)).toMatchObject({
			issue: { statusCategory: "todo", closed: false },
		});
		// Without a custom status row the service's legacy-key fallback still computes
		// the closed boolean; the client does not have to compare status keys itself.
		expect(await readIssue(legacyDoneIssue.id)).toMatchObject({
			issue: { closed: true },
		});
	});

	it("hides an unreadable resource and treats another project's URI as not found", async () => {
		const outsider = await seedUser(`outsider-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, outsider.id, "member");
		const outsiderToken = await seedToken(workspaceId, outsider.id);

		const list = await legacyCall(workspaceId, outsiderToken, slug, "resources/list");
		const resources = (list.body as JsonRpcResult<{ resources: Array<{ uri: string }> }>).result
			.resources;
		expect(resources).toEqual([]);

		const read = await legacyCall(workspaceId, outsiderToken, slug, "resources/read", {
			uri: issueUri(projectId, issueId),
		});
		expect((read.body as JsonRpcError).error.code).toBe(-32002);
		expect((read.body as JsonRpcError).error.message).toBe("Resource not found");

		const otherProject = await seedProject(workspaceId, "OTHER");
		const wrongProject = await legacyCall(workspaceId, token, slug, "resources/read", {
			uri: issueUri(otherProject.id, issueId),
		});
		expect((wrongProject.body as JsonRpcError).error.code).toBe(-32002);
	});

	it("modern server/discover advertises resources and subscriptions only with a realtime hub", async () => {
		const withoutHub = await modernCall(workspaceId, token, slug, "server/discover");
		expect(withoutHub.status).toBe(200);
		const result = (withoutHub.body as JsonRpcResult<Record<string, unknown>>).result;
		expect(result.resultType).toBe("complete");
		expect(result.supportedVersions).toEqual([MODERN_VERSION]);
		expect(result.capabilities).toHaveProperty("tools");
		expect(result.capabilities).toHaveProperty("prompts");
		expect(result.capabilities).toHaveProperty("resources");
		expect(
			(result.capabilities as { resources?: { subscribe?: boolean } }).resources?.subscribe
		).toBeUndefined();
		expect(
			(result._meta as Record<string, { name: string }>)["io.modelcontextprotocol/serverInfo"].name
		).toBe("projektor");

		env.WORKSPACE_HUB = {} as unknown as NonNullable<Env["WORKSPACE_HUB"]>;
		const withHub = await modernCall(workspaceId, token, slug, "server/discover");
		const hubResult = (withHub.body as JsonRpcResult<Record<string, unknown>>).result;
		expect(
			(hubResult.capabilities as { resources?: { subscribe?: boolean } }).resources?.subscribe
		).toBe(true);
	});

	it("reads a resource over Streamable HTTP with modern metadata and headers", async () => {
		const comment = await seedComment(issueId, userId, "Modern read", "human");
		const res = await modernCall(workspaceId, token, slug, "resources/read", {
			uri: commentsUri(projectId, issueId),
		});
		expect(res.status).toBe(200);
		const result = (res.body as JsonRpcResult<{ contents: Array<{ text: string }> }>).result;
		expect(result).toHaveProperty("resultType", "complete");
		const payload = JSON.parse(
			(res.body as JsonRpcResult<{ contents: Array<{ text: string }> }>).result.contents[0].text
		) as { comments: Array<{ id: string }>; viewer: string };
		expect(payload.viewer).toBe(userId);
		expect(payload.comments.map((c) => c.id)).toEqual([comment.id]);

		// Mcp-Name may be Base64-encoded when it is not plain ASCII; the server decodes it
		// before comparing it with the body value.
		const uri = commentsUri(projectId, issueId);
		const encodedName = `=?base64?${btoa(uri)}?=`;
		const encodedRes = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: {
				...authHeaders(token, slug),
				"MCP-Protocol-Version": MODERN_VERSION,
				"Mcp-Method": "resources/read",
				"Mcp-Name": encodedName,
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "resources/read",
				params: { uri, _meta: modernMeta() },
			}),
		});
		expect(encodedRes.status).toBe(200);
		expect(((await encodedRes.json()) as JsonRpcResult<unknown>).result).toBeDefined();

		const tools = await modernCall(workspaceId, token, slug, "tools/call", {
			name: "get_issue",
			arguments: { id: issueId },
		});
		expect(tools.status).toBe(200);
		const toolResult = (
			tools.body as JsonRpcResult<{
				resultType: string;
				content: Array<{ type: string; text: string }>;
			}>
		).result;
		expect(toolResult.resultType).toBe("complete");
		expect(JSON.parse(toolResult.content[0].text)).toMatchObject({ id: issueId });
	});

	it("rejects modern requests with missing/mismatched headers or unsupported versions", async () => {
		const bodyFor = (method: string, params: Record<string, unknown>) =>
			JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method,
				params: { ...params, _meta: modernMeta() },
			});

		const noVersionHeader = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: {
				...authHeaders(token, slug),
				"Mcp-Method": "resources/list",
			},
			body: bodyFor("resources/list", {}),
		});
		expect(noVersionHeader.status).toBe(400);
		expect(((await noVersionHeader.json()) as JsonRpcError).error.code).toBe(-32020);

		const twoHeaders = {
			...authHeaders(token, slug),
			"MCP-Protocol-Version": MODERN_VERSION,
			"Mcp-Method": "resources/list",
		};
		const methodMismatch = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: { ...twoHeaders, "Mcp-Method": "tools/list" },
			body: bodyFor("resources/list", {}),
		});
		expect(methodMismatch.status).toBe(400);
		expect(((await methodMismatch.json()) as JsonRpcError).error.code).toBe(-32020);

		const unsupportedHeader = { ...twoHeaders, "MCP-Protocol-Version": "1900-01-01" };
		const unsupported = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: unsupportedHeader,
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "resources/list",
				params: { _meta: modernMeta({ "io.modelcontextprotocol/protocolVersion": "1900-01-01" }) },
			}),
		});
		expect(unsupported.status).toBe(400);
		const unsupportedError = ((await unsupported.json()) as JsonRpcError).error;
		expect(unsupportedError.code).toBe(-32022);
		expect((unsupportedError.data as { supported: string[] }).supported).toEqual([MODERN_VERSION]);

		const missingCapabilities = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: twoHeaders,
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "resources/list",
				params: {
					_meta: { "io.modelcontextprotocol/protocolVersion": MODERN_VERSION },
				},
			}),
		});
		expect(missingCapabilities.status).toBe(400);
		expect(((await missingCapabilities.json()) as JsonRpcError).error.code).toBe(-32602);
	});

	it("returns 404 for an unknown modern method", async () => {
		const res = await modernCall(workspaceId, token, slug, "no/such-method");
		expect(res.status).toBe(404);
		expect((res.body as JsonRpcError).error.code).toBe(-32601);
	});

	it("bounds a large comment thread and flags the truncated payload", async () => {
		const now = Math.floor(Date.now() / 1000);
		const total = MAX_COMMENTS_IN_RESOURCE + 1;
		await env.DB.batch(
			Array.from({ length: total }, (_, i) =>
				env.DB.prepare(
					"INSERT INTO issue_comments (id, issue_id, author_id, body, created_at, updated_at, author_kind) VALUES (?, ?, ?, ?, ?, ?, ?)"
				).bind(crypto.randomUUID(), issueId, userId, `comment ${i}`, now, now, "agent")
			)
		);

		const commentsRes = await legacyCall(workspaceId, token, slug, "resources/read", {
			uri: commentsUri(projectId, issueId),
		});
		const content = (commentsRes.body as JsonRpcResult<{ contents: Array<{ text: string }> }>)
			.result.contents[0];
		const payload = JSON.parse(content.text) as {
			truncated?: boolean;
			comments: Array<{ body: string }>;
		};
		expect(payload.comments).toHaveLength(MAX_COMMENTS_IN_RESOURCE);
		expect(payload.truncated).toBe(true);
		expect(payload.comments[0].body).toBe("comment 1");
		expect(payload.comments[payload.comments.length - 1].body).toBe("comment 100");
	});

	it("requires the token read scope for resources and subscriptions", async () => {
		const restricted = await seedToken(workspaceId, userId, { scopes: [] });

		const list = await legacyCall(workspaceId, restricted, slug, "resources/list");
		expect(list.status).toBe(403);
		expect((list.body as JsonRpcError).error.code).toBe(-32003);

		const read = await legacyCall(workspaceId, restricted, slug, "resources/read", {
			uri: issueUri(projectId, issueId),
		});
		expect(read.status).toBe(403);
		expect((read.body as JsonRpcError).error.code).toBe(-32003);

		const listen = await modernCall(workspaceId, restricted, slug, "subscriptions/listen", {
			notifications: { resourceSubscriptions: [commentsUri(projectId, issueId)] },
		});
		expect(listen.status).toBe(403);
		expect((listen.body as JsonRpcError).error.code).toBe(-32003);
	});

	it("lets a project member be granted access through a group", async () => {
		const member = await seedUser(`member-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, member.id, "member");
		await seedGroupGrant(workspaceId, member.id, projectId, "viewer");
		const memberToken = await seedToken(workspaceId, member.id);
		const read = await legacyCall(workspaceId, memberToken, slug, "resources/read", {
			uri: issueUri(projectId, issueId),
		});
		expect(read.status).toBe(200);
		expect(read.body).toHaveProperty("result");
	});
});
