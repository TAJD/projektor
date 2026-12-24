import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import {
	authHeaders,
	type JsonRpcError,
	type JsonRpcResult,
	seedIssueFixture,
	seedToken,
} from "./helpers";

// Rollback evidence: with the shared WORKSPACE_HUB binding absent, resource reads and
// the legacy MCP surface keep working, `subscriptions/listen` degrades to an empty
// acknowledgment plus a completion result (clients poll), and browser realtime is
// unavailable because it shares the same binding. There is no MCP-only kill switch.

const MODERN_VERSION = "2026-07-28";

function issueUri(projectId: string, issueId: string) {
	return `projektor://projects/${projectId}/issues/${issueId}`;
}

function commentsUri(projectId: string, issueId: string) {
	return `${issueUri(projectId, issueId)}/comments`;
}

function modernMeta() {
	return {
		"io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
		"io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
		"io.modelcontextprotocol/clientCapabilities": {},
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
	params: Record<string, unknown> = {}
): Promise<{ status: number; body: JsonRpcResult<Record<string, unknown>> | JsonRpcError }> {
	const name =
		method === "resources/read"
			? (params.uri as string | undefined)
			: method === "tools/call"
				? (params.name as string | undefined)
				: undefined;
	const res = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers: modernHeaders(token, slug, method, name),
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method,
			params: { ...params, _meta: modernMeta() },
		}),
	});
	return { status: res.status, body: (await res.json()) as never };
}

async function openListen(
	workspaceId: string,
	token: string,
	slug: string,
	uris: string[],
	id: number
): Promise<Response> {
	return SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
		method: "POST",
		headers: modernHeaders(token, slug, "subscriptions/listen"),
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method: "subscriptions/listen",
			params: {
				_meta: modernMeta(),
				notifications: { resourceSubscriptions: uris },
			},
		}),
	});
}

class SseReader {
	private reader: ReadableStreamDefaultReader<Uint8Array>;
	private buffer = "";
	private queue: Record<string, unknown>[] = [];
	private decoder = new TextDecoder();

	constructor(response: Response) {
		if (!response.body) throw new Error("SSE response has no body");
		this.reader = response.body.getReader();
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
			if (data.length > 0) this.queue.push(JSON.parse(data) as Record<string, unknown>);
			index = this.buffer.indexOf("\n\n");
		}
	}

	private readWithTimeout(timeoutMs: number): Promise<ReadableStreamReadResult<Uint8Array>> {
		return new Promise((resolve, reject) => {
			const timer = setTimeout(
				() => reject(new Error("timed out waiting for the SSE stream")),
				timeoutMs
			);
			this.reader.read().then(
				(result) => {
					clearTimeout(timer);
					resolve(result);
				},
				(err) => {
					clearTimeout(timer);
					reject(err);
				}
			);
		});
	}

	async next(timeoutMs = 4000): Promise<Record<string, unknown>> {
		this.drain();
		if (this.queue.length > 0) return this.queue.shift() as Record<string, unknown>;
		const deadline = Date.now() + timeoutMs;
		while (true) {
			const result = await this.readWithTimeout(Math.max(1, deadline - Date.now()));
			if (result.done) throw new Error("SSE stream ended before the expected message");
			this.buffer += this.decoder.decode(result.value, { stream: true });
			this.drain();
			if (this.queue.length > 0) return this.queue.shift() as Record<string, unknown>;
		}
	}

	async expectEnd(timeoutMs = 4000): Promise<void> {
		this.drain();
		if (this.queue.length > 0) {
			throw new Error(`unexpected SSE message before end: ${JSON.stringify(this.queue[0])}`);
		}
		const deadline = Date.now() + timeoutMs;
		while (true) {
			const result = await this.readWithTimeout(Math.max(1, deadline - Date.now()));
			if (result.done) return;
			this.buffer += this.decoder.decode(result.value, { stream: true });
			this.drain();
			if (this.queue.length > 0) {
				throw new Error(`unexpected SSE message before end: ${JSON.stringify(this.queue[0])}`);
			}
		}
	}
}

describe("MCP subscription rollback (WORKSPACE_HUB absent)", () => {
	const originalHub = env.WORKSPACE_HUB;
	afterEach(() => {
		env.WORKSPACE_HUB = originalHub;
	});

	it("keeps reads and legacy MCP working, ends listen empty, and leaves browser realtime off", async () => {
		env.WORKSPACE_HUB = undefined;
		const fixture = await seedIssueFixture({ role: "member" });
		const { token, slug, workspaceId, userId, projectId, issueId } = fixture;
		// Separate tokens keep each bucket under the low test rate limit.
		const resourceToken = await seedToken(workspaceId, userId);
		const modernToken = await seedToken(workspaceId, userId);
		const issue = issueUri(projectId, issueId);
		const comments = commentsUri(projectId, issueId);

		// The 2025-11-25 surface never depended on the hub.
		const init = await legacyCall(workspaceId, token, slug, "initialize");
		expect(init.status).toBe(200);
		const initResult = (init.body as JsonRpcResult<Record<string, unknown>>).result;
		expect(initResult.protocolVersion).toBe("2025-11-25");
		expect(initResult.capabilities).toHaveProperty("tools");
		expect(initResult.capabilities).toHaveProperty("resources");

		const tools = await legacyCall(workspaceId, token, slug, "tools/list");
		const toolNames = (
			tools.body as JsonRpcResult<{ tools: Array<{ name: string }> }>
		).result.tools.map((t) => t.name);
		expect(toolNames).toContain("get_issue");

		const getIssue = await legacyCall(workspaceId, token, slug, "tools/call", {
			name: "get_issue",
			arguments: { id: issueId },
		});
		expect(getIssue.status).toBe(200);
		const getIssueResult = (
			getIssue.body as JsonRpcResult<{ content: Array<{ text: string }>; isError?: boolean }>
		).result;
		expect(getIssueResult.isError).toBeUndefined();
		expect(JSON.parse(getIssueResult.content[0].text)).toMatchObject({ id: issueId });

		// A write still succeeds; its realtime broadcast is a silent no-op without the hub.
		const added = await legacyCall(workspaceId, token, slug, "tools/call", {
			name: "add_comment",
			arguments: { issueId, body: "rollback evidence" },
		});
		expect(added.status).toBe(200);
		const addedResult = (added.body as JsonRpcResult<{ content: Array<{ text: string }> }>).result;
		const addedComment = JSON.parse(addedResult.content[0].text) as { id: string };
		expect(typeof addedComment.id).toBe("string");

		// Resource reads are independent of the hub: listing, templates and reading all work.
		const list = await legacyCall(workspaceId, resourceToken, slug, "resources/list");
		const resources = (list.body as JsonRpcResult<{ resources: Array<{ uri: string }> }>).result
			.resources;
		expect(resources.map((r) => r.uri)).toEqual(expect.arrayContaining([issue, comments]));

		const templates = await legacyCall(
			workspaceId,
			resourceToken,
			slug,
			"resources/templates/list"
		);
		const templateUris = (
			templates.body as JsonRpcResult<{
				resourceTemplates: Array<{ uriTemplate: string }>;
			}>
		).result.resourceTemplates.map((t) => t.uriTemplate);
		expect(templateUris).toEqual(
			expect.arrayContaining([
				issueUri("{projectId}", "{issueId}"),
				commentsUri("{projectId}", "{issueId}"),
			])
		);

		const read = await legacyCall(workspaceId, resourceToken, slug, "resources/read", {
			uri: comments,
		});
		const readContent = (read.body as JsonRpcResult<{ contents: Array<{ text: string }> }>).result
			.contents[0];
		const commentsPayload = JSON.parse(readContent.text) as {
			viewer: string;
			comments: Array<{ id: string }>;
		};
		expect(commentsPayload.viewer).toBe(userId);
		expect(commentsPayload.comments.map((c) => c.id)).toContain(addedComment.id);

		// Browser live updates use the same WORKSPACE_HUB binding, so they are off too.
		const browser = await SELF.fetch(`http://localhost/api/workspaces/${slug}/realtime`, {
			headers: { ...authHeaders(resourceToken, slug), Upgrade: "websocket" },
		});
		expect(browser.status).toBe(501);
		expect(((await browser.json()) as { error: string }).error).toContain(
			"Realtime WebSockets are not enabled"
		);

		// Modern discovery stops advertising subscriptions; modern reads still work.
		const discover = await modernCall(workspaceId, modernToken, slug, "server/discover");
		expect(discover.status).toBe(200);
		const discoverResult = (discover.body as JsonRpcResult<Record<string, unknown>>).result;
		expect(
			(discoverResult.capabilities as { resources?: { subscribe?: boolean } }).resources?.subscribe
		).toBeUndefined();

		const modernRead = await modernCall(workspaceId, modernToken, slug, "resources/read", {
			uri: issue,
		});
		expect(modernRead.status).toBe(200);
		expect((modernRead.body as JsonRpcResult<{ resultType: string }>).result.resultType).toBe(
			"complete"
		);

		// Listen acknowledges nothing and completes immediately; clients fall back to polling.
		const listen = await openListen(workspaceId, modernToken, slug, [comments], 21);
		expect(listen.status).toBe(200);
		expect(listen.headers.get("content-type")).toContain("text/event-stream");
		const sse = new SseReader(listen);
		const ack = await sse.next();
		expect(ack.method).toBe("notifications/subscriptions/acknowledged");
		expect(
			(ack.params as { notifications: { resourceSubscriptions: string[] } }).notifications
				.resourceSubscriptions
		).toEqual([]);
		const completion = await sse.next();
		expect(completion.id).toBe(21);
		expect((completion.result as { resultType: string }).resultType).toBe("complete");
		await sse.expectEnd();
	});
});
