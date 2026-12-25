import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authHeaders, type JsonRpcResult, seedIssueFixture, seedToken } from "./helpers";
import { resetRateLimits } from "./rate-limit-reset";

// MCP_SUBSCRIPTIONS_ENABLED is the MCP-only kill switch. It must stop new listen
// streams without touching resource reads, old MCP calls or the browser realtime route
// that shares the WORKSPACE_HUB binding.

const MODERN_VERSION = "2026-07-28";

function testHub(): DurableObjectNamespace {
	const hub = (env as unknown as { TEST_WORKSPACE_HUB?: DurableObjectNamespace })
		.TEST_WORKSPACE_HUB;
	if (!hub) throw new Error("TEST_WORKSPACE_HUB binding is not configured");
	return hub;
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

async function modernCall(
	workspaceId: string,
	token: string,
	slug: string,
	method: string,
	params: Record<string, unknown> = {}
): Promise<JsonRpcResult<Record<string, unknown>>> {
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
	expect(res.status).toBe(200);
	return (await res.json()) as JsonRpcResult<Record<string, unknown>>;
}

function sseMessages(text: string): Record<string, unknown>[] {
	return text
		.split("\n\n")
		.map((block) =>
			block
				.split("\n")
				.filter((line) => line.startsWith("data:"))
				.map((line) => line.slice("data:".length).trimStart())
				.join("\n")
		)
		.filter((data) => data.length > 0)
		.map((data) => JSON.parse(data) as Record<string, unknown>);
}

describe("MCP subscription operator switch", () => {
	const originalHub = env.WORKSPACE_HUB;
	const originalSwitch = env.MCP_SUBSCRIPTIONS_ENABLED;

	beforeEach(async () => {
		await resetRateLimits();
		env.WORKSPACE_HUB = testHub();
	});

	afterEach(() => {
		env.WORKSPACE_HUB = originalHub;
		env.MCP_SUBSCRIPTIONS_ENABLED = originalSwitch;
	});

	it("disables only MCP subscriptions while resources, tools and browser realtime keep working", async () => {
		env.MCP_SUBSCRIPTIONS_ENABLED = "false";
		const { token, slug, workspaceId, userId, projectId, issueId } = await seedIssueFixture({
			role: "member",
		});
		const issue = `projektor://projects/${projectId}/issues/${issueId}`;
		const comments = `${issue}/comments`;
		const resourceToken = await seedToken(workspaceId, userId);
		const browserToken = await seedToken(workspaceId, userId);

		const discover = await modernCall(workspaceId, token, slug, "server/discover");
		const capabilities = discover.result.capabilities as {
			resources?: { subscribe?: boolean };
		};
		expect(capabilities.resources?.subscribe).toBeUndefined();

		const read = await modernCall(workspaceId, resourceToken, slug, "resources/read", {
			uri: issue,
		});
		expect(read.result.resultType).toBe("complete");
		const payload = JSON.parse((read.result.contents as Array<{ text: string }>)[0].text) as {
			issue: { id: string };
		};
		expect(payload.issue.id).toBe(issueId);

		const legacy = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: authHeaders(token, slug),
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name: "get_issue", arguments: { id: issueId } },
			}),
		});
		expect(legacy.status).toBe(200);
		const tool = (await legacy.json()) as JsonRpcResult<{
			content: Array<{ text: string }>;
			isError?: boolean;
		}>;
		expect(tool.result.isError).toBeUndefined();
		expect(JSON.parse(tool.result.content[0].text).id).toBe(issueId);

		// Browser live updates share WORKSPACE_HUB, which this switch deliberately does not
		// gate. A websocket upgrade reaches the hub instead of the 501 "not enabled" path.
		const browser = await SELF.fetch(`http://localhost/api/workspaces/${slug}/realtime`, {
			headers: { ...authHeaders(browserToken, slug), Upgrade: "websocket" },
		});
		expect(browser.status).toBe(101);
		browser.webSocket?.accept();
		browser.webSocket?.close();

		const listen = await SELF.fetch(`http://localhost/mcp/${workspaceId}`, {
			method: "POST",
			headers: modernHeaders(token, slug, "subscriptions/listen"),
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 9,
				method: "subscriptions/listen",
				params: {
					_meta: modernMeta(),
					notifications: { resourceSubscriptions: [comments] },
				},
			}),
		});
		expect(listen.status).toBe(200);
		expect(listen.headers.get("content-type")).toContain("text/event-stream");
		const messages = sseMessages(await listen.text());
		expect(messages).toHaveLength(2);
		expect(messages[0]).toMatchObject({
			method: "notifications/subscriptions/acknowledged",
			params: { notifications: { resourceSubscriptions: [] } },
		});
		expect(messages[1]).toMatchObject({ id: 9, result: { resultType: "complete" } });
	});

	it("advertises subscriptions again when the switch is explicitly enabled", async () => {
		env.MCP_SUBSCRIPTIONS_ENABLED = "true";
		const { token, slug, workspaceId } = await seedIssueFixture({ role: "member" });
		const discover = await modernCall(workspaceId, token, slug, "server/discover");
		const capabilities = discover.result.capabilities as {
			resources?: { subscribe?: boolean };
		};
		expect(capabilities.resources?.subscribe).toBe(true);
	});

	it.each(["0", "no", "off"])("hides subscriptions for disabled switch value %s", async (value) => {
		env.MCP_SUBSCRIPTIONS_ENABLED = value;
		const { token, slug, workspaceId } = await seedIssueFixture({ role: "member" });
		const discover = await modernCall(workspaceId, token, slug, "server/discover");
		const capabilities = discover.result.capabilities as {
			resources?: { subscribe?: boolean };
		};
		expect(capabilities.resources?.subscribe).toBeUndefined();
	});
});
