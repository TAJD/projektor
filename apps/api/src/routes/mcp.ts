import type { HonoEnv, MCPTool } from "@projektor/types";
import { type Context, Hono } from "hono";
import { insufficientScopeChallenge } from "../auth/challenge";
import { isPublicCaller } from "../auth/public-viewer";
import { type Capability, capabilityForMcpTool, tokenAllows } from "../auth/scopes";
import { byteLength, emitCallEvent, type McpCallEvent, toolErrorCode } from "../lib/usage";
import { agentMessagesTools } from "../mcp/agent-messages";
import { agentsTools } from "../mcp/agents";
import { normalizeToolArgs } from "../mcp/aliases";
import { TOOL_DOMAIN_SLUGS, toolNamesForDomains } from "../mcp/catalog";
import { codeHeatmapTools } from "../mcp/code-heatmap";
import { commentsTools } from "../mcp/comments";
import { customFieldsTools } from "../mcp/custom-fields";
import { toMcpError, toToolError } from "../mcp/error-adapter";
import { feedbackTools } from "../mcp/feedback";
import { fileClaimsTools } from "../mcp/file-claims";
import { filesTools } from "../mcp/files";
import { flowMetricsTools } from "../mcp/flow-metrics";
import { groupsTools } from "../mcp/groups";
import { issueLeasesTools } from "../mcp/issue-leases";
import { issueLinksTools } from "../mcp/issue-links";
import { issuesTools } from "../mcp/issues";
import { linkPreviewsTools } from "../mcp/link-previews";
import {
	isModernRequest,
	MODERN_PROTOCOL_VERSION,
	modernErrorBody,
	modernResult,
	validateModernRequest,
} from "../mcp/modern";
import { playbooksTools } from "../mcp/playbooks";
import { projectActivityTools } from "../mcp/project-activity";
import { projectTagsTools } from "../mcp/project-tags";
import { projectsTools } from "../mcp/projects";
import { getPrompt, listPrompts } from "../mcp/prompts";
import { resourceLimitsTools } from "../mcp/resource-limits";
import { listResources, readResource, resourceTemplates } from "../mcp/resources";
import { sprintsTools } from "../mcp/sprints";
import { createListenResponse } from "../mcp/subscriptions";
import { taskStatusesTools } from "../mcp/task-statuses";
import { taskTypesTools } from "../mcp/task-types";
import { toolUsageTools } from "../mcp/tool-usage";
import { validateToolArgs } from "../mcp/validate-args";
import { wikiTools } from "../mcp/wiki";
import { workflowTools } from "../mcp/workflow";
import { workspacesTools } from "../mcp/workspaces";
import { pluginRegistry } from "../plugins/registry";
import { NotFoundError, ValidationError } from "../services/errors";
import { ctxFromHono, type ServiceCtx } from "../services/types";
import { getWorkflow } from "../services/workflow";

// __PROJEKTOR_VERSION__ is injected by esbuild --define at release-build time
// (scripts/build-release.sh); it's absent in local `wrangler dev` and tests.
// The dogfood deploy (local wrangler-OAuth post-commit hook, outside this repo) also
// skips build-release.sh, so dogfood intentionally reports "dev" here - only versioned
// release tarballs carry a real version string.
const SERVER_VERSION = typeof __PROJEKTOR_VERSION__ === "string" ? __PROJEKTOR_VERSION__ : "dev";

// PROJ-454: tools/list cache hint (2026-07-28 spec's cacheable-list-responses
// addition, SEP-2549). The plugin registry has no change hook to invalidate
// on, so this is a conservative TTL rather than an exact bound.
const TOOLS_LIST_TTL_MS = 60_000;

// "private" (HTTP Cache-Control semantics, not a projektor-specific value):
// only the requesting client may cache this response, not a shared
// intermediary. tools/list is filtered by `?domains=` (PROJ-716), so the
// cache key must be the full request URL including the query string, not
// the path alone (documented in the docs site's agents/mcp-connection.md). This is an advisory hint; no server-side
// cache backs it (PROJ-717).
const TOOLS_LIST_CACHE_SCOPE = "private";

// Surfaced to every MCP client at `initialize` (the MCP spec's optional
// `instructions` field). Clients like Claude Code inject this into the model's
// context. Deliberately a one-paragraph pointer, not a restatement of the rules —
// the workflow spec (definition of ready, state machine, human gates, WIP limits,
// fleet coordination) has exactly one home: call `get_workflow` (or see
// apps/docs/src/content/docs/agents/workflow-spec.md).
// PROJ-933: takes the current workflow-spec version so agents know they can pass it
// back as `get_workflow`'s `ifVersion` to skip re-reading an unchanged spec.
// A null version (hash failed) drops the hint rather than failing the handshake.
function buildServerInstructions(workflowVersion: string | null): string {
	const versionHint = workflowVersion
		? `Its current version is "${workflowVersion}" — pass that as get_workflow's \`ifVersion\` to skip re-reading an unchanged spec. `
		: "";
	return (
		"Projektor is internet-scale task management for AI agents and humans: an MCP-native issue tracker + wiki. " +
		"Every project-management action a browser user can do " +
		'is available here as a tool. Handy entry points: get_issue accepts a ref like "PROJ-42"; ' +
		'get_prioritized_issues answers "what should I work on next?"; search_issues / search_wiki ground you in ' +
		"existing context. Call get_workflow before claiming work — it returns the definition of ready, the state " +
		"machine, human review gates, completion-report and audit rules, and WIP limits. " +
		versionHint +
		"Working an epic end-to-end? Call " +
		'get_playbook("epic-goal") (or compose_playbook to have it filled in with the epic\'s live data).'
	);
}

const router = new Hono<HonoEnv>();

function isPlainObject(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

// MCP endpoint: POST /mcp/{workspaceId}
// Implements JSON-RPC 2.0 over HTTP (MCP Streamable HTTP transport) for both
// protocol eras the 2026-07-28 spec defines:
//  - legacy 2025-11-25: the initialize handshake, tools/prompts, and plain
//    resources/list|templates/list|read. Deliberately stateless (no session
//    store, no Mcp-Session-Id, no requirement that initialize precede other
//    calls; every request carries everything it needs from URL/auth headers).
//  - modern 2026-07-28: per-request `_meta` plus mirrored HTTP headers,
//    server/discover, resources, and `subscriptions/listen` (an SSE response
//    stream). `mcp/modern.ts` validates the metadata and headers; the legacy
//    initialize response stays on 2025-11-25 rather than claiming this era.
// The subscription stream itself carries all of its state in the request, so
// the endpoint remains stateless (PROJ-452). See the "Design records archive
// (July 2026)" wiki page (PROJ project) for the legacy-era decision.
interface JsonRpcRequestBody {
	jsonrpc: "2.0";
	id: unknown;
	method: string;
	params?: unknown;
}

router.post("/:workspaceId", async (c) => {
	const workspace = c.get("workspace") as { id: string };
	// PROJ-877: malformed JSON is a JSON-RPC parse error (-32700), and a body that
	// isn't a request object is an invalid request (-32600) — neither is a 500.
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return c.json(jsonRpcError(null, -32700, "Parse error"), 400);
	}
	if (!isPlainObject(raw) || typeof raw.method !== "string") {
		const id = isPlainObject(raw) ? (raw.id ?? null) : null;
		return c.json(jsonRpcError(id, -32600, "Invalid Request"), 400);
	}
	const body = raw as unknown as JsonRpcRequestBody;

	if (body.jsonrpc !== "2.0") {
		return c.json(jsonRpcError(body.id, -32600, "Invalid Request"), 400);
	}

	// PROJ-889: the same full ServiceCtx as REST (waitUntil, realtime hub, auth method +
	// credential), so MCP mutations broadcast and nothing needs an `as ServiceCtx` cast.
	const ctx = ctxFromHono(c);

	if (isModernRequest(body, c.req.header("MCP-Protocol-Version"))) {
		return handleModernRequest(c, body, workspace.id, ctx);
	}

	// A legacy JSON-RPC notification has no id and expects no response body.
	if (body.id === undefined && body.method.startsWith("notifications/")) {
		return new Response(null, { status: 202 });
	}

	switch (body.method) {
		case "initialize":
			// "2025-11-25" is the latest *legacy* (initialize-handshake) protocol
			// version, not "2026-07-28" — that string denotes the modern per-request
			// `_meta` era, which has no `initialize` method at all. Claiming it here
			// while still running the legacy handshake would be spec-incoherent.
			return c.json(
				jsonRpcResult(body.id, {
					protocolVersion: "2025-11-25",
					// Resources are readable over the legacy path; subscriptions are
					// stateless and use the 2026-07-28 `subscriptions/listen` request, so
					// the legacy `subscribe` capability stays off here.
					capabilities: { tools: {}, prompts: {}, resources: {} },
					serverInfo: { name: "projektor", version: SERVER_VERSION },
					instructions: buildServerInstructions(
						await getWorkflow().then(
							(w) => w.version,
							() => null
						)
					),
				})
			);

		case "tools/list":
			return toolsListResponse(c, body, workspace.id, false);

		case "tools/call":
			return toolsCallResponse(c, body, workspace.id, ctx, false);

		case "prompts/list":
			return promptsListResponse(c, body, false);

		case "prompts/get":
			return promptsGetResponse(c, body, workspace.id, ctx, false);

		case "resources/list":
			return resourcesListResponse(c, body, ctx, false);

		case "resources/templates/list":
			return resourcesTemplatesResponse(c, body, ctx, false);

		case "resources/read":
			return resourcesReadResponse(c, body, ctx, false);

		default:
			return c.json(jsonRpcError(body.id, -32601, "Method not found"));
	}
});

async function handleModernRequest(
	c: Context<HonoEnv>,
	body: JsonRpcRequestBody,
	workspaceId: string,
	ctx: ServiceCtx
): Promise<Response> {
	if (body.id === undefined) {
		// The modern core protocol defines no client notifications over Streamable HTTP,
		// but accepting a notification with no response body is the transport rule.
		if (body.method.startsWith("notifications/")) {
			return new Response(null, { status: 202 });
		}
		return c.json(
			modernErrorBody(null, {
				status: 400,
				code: -32600,
				message: "Invalid Request: missing id",
			}),
			400
		);
	}
	if (body.id === null || (typeof body.id !== "string" && typeof body.id !== "number")) {
		return c.json(
			modernErrorBody(null, {
				status: 400,
				code: -32600,
				message: "Invalid Request: id must be a string or number",
			}),
			400
		);
	}
	const validation = validateModernRequest(body, c.req.raw.headers);
	if (!validation.ok) {
		return c.json(modernErrorBody(body.id, validation.failure), validation.failure.status);
	}

	switch (body.method) {
		case "server/discover":
			return discoverResponse(c, body, ctx);
		case "tools/list":
			return toolsListResponse(c, body, workspaceId, true);
		case "tools/call":
			return toolsCallResponse(c, body, workspaceId, ctx, true);
		case "prompts/list":
			return promptsListResponse(c, body, true);
		case "prompts/get":
			return promptsGetResponse(c, body, workspaceId, ctx, true);
		case "resources/list":
			return resourcesListResponse(c, body, ctx, true);
		case "resources/templates/list":
			return resourcesTemplatesResponse(c, body, ctx, true);
		case "resources/read":
			return resourcesReadResponse(c, body, ctx, true);
		case "subscriptions/listen":
			if (typeof body.id !== "string" && typeof body.id !== "number") {
				return c.json(
					modernErrorBody(body.id, {
						status: 400,
						code: -32600,
						message: "Invalid Request",
					}),
					400
				);
			}
			{
				const denied = requireReadScope(c, workspaceId, body.id);
				if (denied) return denied;
			}
			return createListenResponse({
				ctx,
				subscriptionId: body.id,
				params: body.params,
				hub: subscriptionHub(c.env),
				serverVersion: SERVER_VERSION,
			});
		default:
			return c.json(
				modernErrorBody(body.id, {
					status: 404,
					code: -32601,
					message: "Method not found",
				}),
				404
			);
	}
}

function wrapResult(result: Record<string, unknown>, modern: boolean): Record<string, unknown> {
	return modern ? modernResult(result, SERVER_VERSION) : result;
}

// The MCP subscription path can be disabled without touching the shared realtime hub:
// resource reads, tools and browser live updates continue. Enabled when unset or set to
// anything other than an explicit false value.
function subscriptionHub(env: HonoEnv["Bindings"]): DurableObjectNamespace | undefined {
	const flag = env.MCP_SUBSCRIPTIONS_ENABLED?.trim().toLowerCase();
	if (flag === "false" || flag === "0" || flag === "no" || flag === "off") return undefined;
	return env.WORKSPACE_HUB;
}

// Resource reads and subscriptions are read-only; token-scoped credentials must still
// carry "read" (or "write"/"*") for them, matching the per-tool check on tools/call.
function requireReadScope(c: Context<HonoEnv>, workspaceId: string, id: unknown): Response | null {
	const scopes = c.get("tokenScopes");
	if (!scopes) return null;
	if (tokenAllows(scopes, "read")) return null;
	return insufficientScope(c, workspaceId, id, "read");
}

function toolsListResponse(
	c: Context<HonoEnv>,
	body: JsonRpcRequestBody,
	workspaceId: string,
	modern: boolean
): Response {
	const domainsParam = c.req.query("domains");
	let tools = getAllTools(workspaceId);
	if (domainsParam !== undefined) {
		const requested = dedupe(
			domainsParam
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean)
		);
		if (requested.length > 0) {
			const invalid = requested.filter((slug) => !TOOL_DOMAIN_SLUGS.includes(slug));
			if (invalid.length > 0) {
				return c.json(
					jsonRpcError(
						body.id,
						-32602,
						`Unknown domain slug(s): ${invalid.join(", ")}. Valid domains: ${TOOL_DOMAIN_SLUGS.join(", ")}`
					),
					400
				);
			}
			const allowed = toolNamesForDomains(requested);
			tools = tools.filter((t) => allowed.has(t.name));
		}
	}
	return c.json(
		jsonRpcResult(
			body.id,
			wrapResult(
				{
					tools: tools.map((t) => ({
						name: t.name,
						description: t.description,
						inputSchema: t.inputSchema,
						...(t.annotations ? { annotations: t.annotations } : {}),
					})),
					// PROJ-454: the tool list is workspace-scoped (core tools + the
					// plugin registry's tools for this workspace) and changes rarely,
					// so a short client-side cache is safe.
					ttlMs: TOOLS_LIST_TTL_MS,
					cacheScope: TOOLS_LIST_CACHE_SCOPE,
				},
				modern
			)
		)
	);
}

async function toolsCallResponse(
	c: Context<HonoEnv>,
	body: JsonRpcRequestBody,
	workspaceId: string,
	ctx: ServiceCtx,
	modern: boolean
): Promise<Response> {
	// PROJ-877: params must name a tool; missing `arguments` is treated as {} and
	// checked against the tool's declared required fields, so a handler never
	// destructures undefined into a 500.
	if (!isPlainObject(body.params) || typeof body.params.name !== "string") {
		return c.json(jsonRpcError(body.id, -32602, "Invalid params: `name` is required"));
	}
	const name = body.params.name;
	const rawArgs = body.params.arguments ?? {};
	if (!isPlainObject(rawArgs)) {
		return c.json(jsonRpcError(body.id, -32602, "Invalid params: `arguments` must be an object"));
	}
	const call = {
		workspaceId,
		method: "tools/call" as const,
		name: name.slice(0, 128),
		startedAt: Date.now(),
	};
	const tool = findTool(workspaceId, name);
	if (!tool) {
		recordUsage(c, call, rawArgs, undefined, "not_found");
		return c.json(
			jsonRpcError(
				body.id,
				modern ? -32602 : -32601,
				modern ? `Unknown tool: ${name}` : `Tool not found: ${name}`
			)
		);
	}
	// PROJ-877/920: required presence AND types/enums/lengths against the tool's
	// inputSchema, before the handler runs. PROJ-893: a bad argument is a tool
	// execution failure, so it comes back as an isError result naming each field
	// (the model can fix and retry), not as a JSON-RPC protocol error.
	const normalized = normalizeToolArgs(name, tool.inputSchema, rawArgs);
	const args = normalized.args;
	const argIssues = [
		...normalized.issues,
		...validateToolArgs(tool.inputSchema, args).map((i) => ({
			...i,
			path: normalized.sentPath(i.path),
		})),
	];
	if (argIssues.length > 0) {
		const fieldErrors: Record<string, string[]> = {};
		for (const i of argIssues) {
			fieldErrors[i.path] = [...(fieldErrors[i.path] ?? []), i.message];
		}
		const missing = argIssues.filter((i) => i.message === "is required").map((i) => i.path);
		const toolError = toToolError(
			new ValidationError({
				formErrors:
					missing.length === argIssues.length
						? [`Missing required argument(s): ${missing.join(", ")}`]
						: [],
				fieldErrors,
			})
		);
		recordUsage(c, call, rawArgs, toolError, "validation");
		return c.json(jsonRpcResult(body.id, wrapResult(toolError as Record<string, unknown>, modern)));
	}

	// PROJ-17: enforce token scope per-tool. tokenScopes is undefined when
	// auth came from Cloudflare Access / dev bypass — those are role-governed,
	// not scope-restricted, so the check is skipped for them.
	const scopes = c.get("tokenScopes");
	if (scopes) {
		const required = capabilityForMcpTool(name);
		if (!tokenAllows(scopes, required)) {
			recordUsage(c, call, args, undefined, "insufficient_scope");
			return insufficientScope(c, workspaceId, body.id, required);
		}
	}

	try {
		const result = await tool.handler(args, ctx);
		// PROJ-931: minified — pretty-printing roughly doubled token cost
		// for agents reading tool results. REST responses are unaffected.
		const text = JSON.stringify(result);
		recordUsage(c, call, args, text, "ok");
		return c.json(
			jsonRpcResult(body.id, wrapResult({ content: [{ type: "text", text }] }, modern))
		);
	} catch (err) {
		// PROJ-893: service errors (validation, not_found, forbidden, conflict, …) are
		// tool results the model can act on. Only an unexpected internal failure stays a
		// JSON-RPC error, carrying just a request id.
		const toolError = toToolError(err, { toolName: name, role: ctx.role });
		recordUsage(c, call, args, toolError ?? undefined, toolErrorCode(toolError));
		if (toolError) {
			return c.json(
				jsonRpcResult(body.id, wrapResult(toolError as Record<string, unknown>, modern))
			);
		}
		const { code, message, data } = toMcpError(err, crypto.randomUUID());
		return c.json(jsonRpcError(body.id, code, message, data));
	}
}

function promptsListResponse(
	c: Context<HonoEnv>,
	body: JsonRpcRequestBody,
	modern: boolean
): Response {
	return c.json(jsonRpcResult(body.id, wrapResult({ prompts: listPrompts() }, modern)));
}

async function promptsGetResponse(
	c: Context<HonoEnv>,
	body: JsonRpcRequestBody,
	workspaceId: string,
	ctx: ServiceCtx,
	modern: boolean
): Promise<Response> {
	const { name, arguments: promptArgs } = (body.params ?? {}) as {
		name: string;
		arguments?: Record<string, string>;
	};

	// PROJ-600: prompts/get delegates to compose_playbook under the hood, so it's
	// gated by the same scope as calling that tool directly.
	const promptCall = {
		workspaceId,
		method: "prompts/get" as const,
		name: typeof name === "string" ? name.slice(0, 128) : "",
		startedAt: Date.now(),
	};
	const scopes = c.get("tokenScopes");
	if (scopes) {
		const required = capabilityForMcpTool("compose_playbook");
		if (!tokenAllows(scopes, required)) {
			recordUsage(c, promptCall, promptArgs, undefined, "insufficient_scope");
			return insufficientScope(c, workspaceId, body.id, required);
		}
	}

	try {
		const result = await getPrompt(ctx, name, promptArgs ?? {});
		recordUsage(c, promptCall, promptArgs, result, "ok");
		return c.json(jsonRpcResult(body.id, wrapResult(result as Record<string, unknown>, modern)));
	} catch (err) {
		recordUsage(c, promptCall, promptArgs, undefined, toolErrorCode(toToolError(err)));
		const { code, message, data } = toMcpError(err, crypto.randomUUID());
		// The modern era maps an unknown prompt or missing argument to Invalid params.
		const protocolError =
			modern && (err instanceof NotFoundError || err instanceof ValidationError);
		return c.json(jsonRpcError(body.id, protocolError ? -32602 : code, message, data));
	}
}

async function discoverResponse(
	c: Context<HonoEnv>,
	body: JsonRpcRequestBody,
	ctx: ServiceCtx
): Promise<Response> {
	const instructions = buildServerInstructions(
		await getWorkflow().then(
			(w) => w.version,
			() => null
		)
	);
	const capabilities: Record<string, unknown> = {
		tools: {},
		prompts: {},
		// Subscriptions need the opt-in WorkspaceHub that delivers their notifications.
		resources: subscriptionHub(c.env) && !isPublicCaller(ctx) ? { subscribe: true } : {},
	};
	return c.json(
		jsonRpcResult(
			body.id,
			modernResult(
				{
					supportedVersions: [MODERN_PROTOCOL_VERSION],
					capabilities,
					instructions,
					ttlMs: 3_600_000,
					cacheScope: "private",
				},
				SERVER_VERSION
			)
		)
	);
}

async function resourcesListResponse(
	c: Context<HonoEnv>,
	body: JsonRpcRequestBody,
	ctx: ServiceCtx,
	modern: boolean
): Promise<Response> {
	const denied = requireReadScope(c, ctx.workspaceId, body.id);
	if (denied) return denied;
	const params = isPlainObject(body.params) ? body.params : {};
	if (params.cursor !== undefined && typeof params.cursor !== "string") {
		return c.json(jsonRpcError(body.id, -32602, "Invalid params: `cursor` must be a string"));
	}
	try {
		const result = await listResources(ctx, params.cursor);
		return c.json(jsonRpcResult(body.id, wrapResult(result as Record<string, unknown>, modern)));
	} catch (err) {
		const { code, message, data } = toMcpError(err, crypto.randomUUID());
		return c.json(jsonRpcError(body.id, code, message, data));
	}
}

function resourcesTemplatesResponse(
	c: Context<HonoEnv>,
	body: JsonRpcRequestBody,
	ctx: ServiceCtx,
	modern: boolean
): Response {
	const denied = requireReadScope(c, ctx.workspaceId, body.id);
	if (denied) return denied;
	return c.json(
		jsonRpcResult(body.id, wrapResult({ resourceTemplates: resourceTemplates }, modern))
	);
}

async function resourcesReadResponse(
	c: Context<HonoEnv>,
	body: JsonRpcRequestBody,
	ctx: ServiceCtx,
	modern: boolean
): Promise<Response> {
	const denied = requireReadScope(c, ctx.workspaceId, body.id);
	if (denied) return denied;
	const params = isPlainObject(body.params) ? body.params : {};
	const uri = params.uri;
	if (typeof uri !== "string") {
		return c.json(jsonRpcError(body.id, -32602, "Invalid params: `uri` is required"));
	}
	try {
		const result = await readResource(ctx, uri);
		return c.json(jsonRpcResult(body.id, wrapResult(result, modern)));
	} catch (err) {
		if (err instanceof NotFoundError) {
			// Legacy uses -32002 for a missing resource; the modern era uses -32602.
			return c.json(jsonRpcError(body.id, modern ? -32602 : -32002, "Resource not found", { uri }));
		}
		const { code, message, data } = toMcpError(err, crypto.randomUUID());
		return c.json(jsonRpcError(body.id, code, message, data));
	}
}

// PROJ-651: insufficient scope is an HTTP 403 with an RFC 9728 challenge, not a
// JSON-RPC error inside a 200. A 200 is invisible to a client's step-up flow —
// Claude hands the error text to the model as a tool result and moves on, so the
// user reads "please sign in" prose in the chat instead of being offered a Connect
// button. The JSON-RPC body is kept alongside the status so non-OAuth callers
// (the existing `pk_` token fleet) still get the same structured -32003 they did
// before; only the transport-level status and the header are new.
function insufficientScope(
	c: Context<HonoEnv>,
	workspaceId: string,
	id: unknown,
	required: Capability
) {
	c.header("WWW-Authenticate", insufficientScopeChallenge(c.req.url, workspaceId));
	return c.json(jsonRpcError(id, -32003, `Token lacks '${required}' scope`), 403);
}

function recordUsage(
	c: Context<HonoEnv>,
	call: { workspaceId: string; method: McpCallEvent["method"]; name: string; startedAt: number },
	args: unknown,
	payload: unknown,
	outcome: string
): void {
	emitCallEvent(c, {
		workspaceId: call.workspaceId,
		method: call.method,
		name: call.name,
		outcome,
		isError: outcome !== "ok",
		latencyMs: Date.now() - call.startedAt,
		responseBytes: byteLength(payload),
		argBytes: byteLength(args),
		version: SERVER_VERSION,
	});
}

function dedupe(values: string[]): string[] {
	return [...new Set(values)];
}

let coreToolsByName: Map<string, MCPTool> | undefined;

function findTool(workspaceId: string, name: string): MCPTool | undefined {
	if (!coreToolsByName) {
		coreToolsByName = new Map();
		for (const t of coreMCPTools) if (!coreToolsByName.has(t.name)) coreToolsByName.set(t.name, t);
	}
	return (
		coreToolsByName.get(name) ??
		pluginRegistry.getToolsForWorkspace(workspaceId).find((t) => t.name === name)
	);
}

function getAllTools(workspaceId: string): MCPTool[] {
	return [...coreMCPTools, ...pluginRegistry.getToolsForWorkspace(workspaceId)];
}

// Exported for the parity test (src/test/mcp-parity.node.test.ts), which asserts this
// array agrees with mcp/catalog.ts on both membership and order. Not part of the
// runtime surface — nothing else should import it.
export const coreMCPTools: MCPTool[] = [
	...workspacesTools,
	...groupsTools,
	...projectsTools,
	...projectActivityTools,
	...projectTagsTools,
	...issuesTools,
	...issueLinksTools,
	...commentsTools,
	...wikiTools,
	...filesTools,
	...linkPreviewsTools,
	...taskTypesTools,
	...taskStatusesTools,
	...customFieldsTools,
	...sprintsTools,
	...feedbackTools,
	...agentsTools,
	...fileClaimsTools,
	...issueLeasesTools,
	...agentMessagesTools,
	...workflowTools,
	...playbooksTools,
	...flowMetricsTools,
	...codeHeatmapTools,
	...toolUsageTools,
	...resourceLimitsTools,
];

function jsonRpcResult(id: unknown, result: unknown) {
	return { jsonrpc: "2.0", id, result };
}

function jsonRpcError(id: unknown, code: number, message: string, data?: unknown) {
	// `data` is the JSON-RPC 2.0 spec's optional error.data member — omitted entirely
	// (not sent as `null`/`undefined`) when the error has no structured payload.
	return {
		jsonrpc: "2.0",
		id,
		error: data === undefined ? { code, message } : { code, message, data },
	};
}

export { router as mcpRouter };
