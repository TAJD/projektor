import { useEffect, useState } from "preact/hooks";
import { apiFetch } from "../utils/api-client";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { CopyButton } from "./ui/CopyButton";
import { FormError } from "./ui/FormError";

interface Props {
	workspaceSlug?: string;
}

interface McpInfo {
	mcpUrl: string;
}

type ClientId = "chatgpt" | "codex" | "claude-app" | "claude-code" | "antigravity" | "other";
type AuthMethod = "oauth" | "token";

interface ClientDefinition {
	name: string;
	verified: boolean;
	authMethods: AuthMethod[];
	copyKind: "url" | "command";
}

const CLIENTS: Record<ClientId, ClientDefinition> = {
	chatgpt: { name: "ChatGPT", verified: true, authMethods: ["oauth"], copyKind: "url" },
	codex: {
		name: "Codex CLI",
		verified: false,
		authMethods: ["oauth", "token"],
		copyKind: "command",
	},
	"claude-app": { name: "Claude app", verified: true, authMethods: ["oauth"], copyKind: "url" },
	"claude-code": {
		name: "Claude Code",
		verified: true,
		authMethods: ["oauth", "token"],
		copyKind: "command",
	},
	antigravity: {
		name: "Antigravity CLI",
		verified: false,
		authMethods: ["oauth", "token"],
		copyKind: "command",
	},
	other: {
		name: "Other / custom",
		verified: false,
		authMethods: ["oauth", "token"],
		copyKind: "url",
	},
};

const CLIENT_GROUPS: { id: string; label: string; clients: ClientId[] }[] = [
	{ id: "chatgpt-codex", label: "ChatGPT & Codex", clients: ["chatgpt", "codex"] },
	{ id: "claude", label: "Claude & Claude Code", clients: ["claude-app", "claude-code"] },
	{ id: "antigravity", label: "Antigravity", clients: ["antigravity"] },
	{ id: "others", label: "Others / custom", clients: ["other"] },
];

const COPY_TEXT_CLASS =
	"flex-1 min-w-0 font-mono text-ui px-2 py-[0.375rem] bg-bg border border-border rounded-sm text-text-base break-all whitespace-pre-wrap";
const STEP_LIST_CLASS = "m-0 mt-2 pl-5 list-decimal text-sm text-text-base [&>li]:mb-2";
const OPTIONAL_TEXT_CLASS = "m-0 mt-2 text-xs text-text-muted";
const OPTION_CARD_CLASS =
	"flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2.5 text-sm text-text-base transition-colors";
const GROUP_LABEL_CLASS = "m-0 text-xs font-semibold uppercase tracking-wider text-text-muted";
const OPTION_SELECTED_CLASS = "border-accent bg-accent-soft";
const OPTION_IDLE_CLASS = "border-border bg-surface hover:border-accent";

function copyTextFor(client: ClientId, url: string, auth: AuthMethod): string {
	switch (client) {
		case "claude-code":
			return auth === "token"
				? `claude mcp add --transport http projektor "${url}" --header "Authorization: Bearer <token>"`
				: `claude mcp add --transport http projektor "${url}"`;
		case "codex":
			return auth === "token"
				? `codex mcp add projektor --url "${url}" --bearer-token-env-var PROJEKTOR_TOKEN`
				: `codex mcp add projektor --url "${url}"`;
		case "antigravity":
			return auth === "token"
				? `agy mcp add --type http -H "Authorization: Bearer <token>" projektor "${url}"`
				: `agy mcp add --type http projektor "${url}"`;
		default:
			return url;
	}
}

function ServerUrl({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
	if (failed) {
		return (
			<div class="flex flex-wrap items-center gap-2">
				<FormError class="m-0">
					Couldn't load the server URL. Check your connection and try again.
				</FormError>
				<Button variant="outline" onClick={onRetry}>
					Retry
				</Button>
			</div>
		);
	}
	return <p class="m-0 text-sm text-text-muted">Loading server URL…</p>;
}

function ClientSteps({ client, auth }: { client: ClientId; auth: AuthMethod }) {
	switch (client) {
		case "chatgpt":
			return (
				<ol class={STEP_LIST_CLASS}>
					<li>
						In ChatGPT on the web (Business or Enterprise/Edu), open <strong>Plugins</strong> and
						select <strong>+ → Add custom MCP server</strong>.
					</li>
					<li>
						Enter a name, put the server URL under <strong>Connection</strong>, choose OAuth, accept
						the risk warning, and select <strong>Create as a plugin</strong>.
					</li>
					<li>
						Sign in and approve the consent screen. Review the discovered tools, install the plugin,
						and type <code>@</code> in a new chat to select it.
					</li>
					<li>
						Verify by asking ChatGPT to run <code>list_workspaces</code> and confirm your workspace
						appears. On Business only admins and owners can create one; older accounts use{" "}
						<strong>Settings → Apps → Create</strong>.
					</li>
				</ol>
			);
		case "claude-app":
			return (
				<ol class={STEP_LIST_CLASS}>
					<li>
						Open Settings → Connectors and click "Add custom connector". Paste the server URL and
						leave the advanced settings empty.
					</li>
					<li>
						Sign in and approve the consent screen. Custom connectors need a paid Claude plan; the
						connector also works in Claude Desktop.
					</li>
					<li>
						Verify by asking Claude to run <code>list_workspaces</code> and confirm your workspace
						appears.
					</li>
				</ol>
			);
		case "claude-code":
			return (
				<ol class={STEP_LIST_CLASS}>
					<li>Add the server with the command above.</li>
					{auth === "token" ? (
						<li>
							Create a scoped workspace API token on this page (admins only) and replace{" "}
							<code>&lt;token&gt;</code> in the command's header.
						</li>
					) : (
						<li>
							Run <code>/mcp</code> and follow the sign-in in Claude Code.
						</li>
					)}
					<li>
						Verify with <code>/mcp</code> and a read-only <code>list_workspaces</code> call; confirm
						your workspace appears.
					</li>
				</ol>
			);
		case "codex":
			return (
				<ol class={STEP_LIST_CLASS}>
					<li>Add the server with the command above.</li>
					{auth === "token" ? (
						<>
							<li>
								Create a scoped workspace API token on this page (admins only), then export it:{" "}
								<code>export PROJEKTOR_TOKEN="&lt;token&gt;"</code>.
							</li>
							<li>
								Codex sends <code>PROJEKTOR_TOKEN</code> as the bearer token; no OAuth sign-in is
								needed.
							</li>
						</>
					) : (
						<li>
							Run <code>codex mcp login projektor</code> and approve the sign-in in the browser.
						</li>
					)}
					<li>
						Verify in the Codex TUI: type <code>/mcp</code> to see the server, then make a read-only{" "}
						<code>list_workspaces</code> call.
					</li>
				</ol>
			);
		case "antigravity":
			return (
				<ol class={STEP_LIST_CLASS}>
					<li>
						Add the remote server with the command above. The URL is auto-detected if it starts with{" "}
						<code>http(s)</code>; <code>--type http</code> makes the transport explicit.
					</li>
					{auth === "token" ? (
						<li>
							Create a scoped workspace API token on this page (admins only) and replace{" "}
							<code>&lt;token&gt;</code> in the header. Alternatively set <code>serverUrl</code> (or{" "}
							<code>url</code>) and <code>headers</code> under <code>mcpServers.&lt;name&gt;</code>{" "}
							in <code>~/.gemini/config/mcp_config.json</code>.
						</li>
					) : (
						<li>
							Open <code>/mcp</code> in Antigravity CLI, select the server marked{" "}
							<code>[Auth Needed]</code>, press Enter, and choose <strong>Authenticate</strong>.
						</li>
					)}
					<li>
						Verify with <code>agy mcp list</code> or <code>/mcp</code>, then make a read-only{" "}
						<code>list_workspaces</code> call.
					</li>
				</ol>
			);
		case "other":
			return (
				<ol class={STEP_LIST_CLASS}>
					{auth === "token" ? (
						<>
							<li>Create a scoped workspace API token on this page (admins only).</li>
							<li>
								In your client, add a remote MCP server using <strong>Streamable HTTP</strong>{" "}
								(JSON-RPC 2.0) and paste the server URL above.
							</li>
							<li>
								Send the token as <code>Authorization: Bearer &lt;token&gt;</code> in your client's
								custom header or secret setting.
							</li>
						</>
					) : (
						<>
							<li>
								In your client, add a remote MCP server using <strong>Streamable HTTP</strong>{" "}
								(JSON-RPC 2.0) and paste the server URL above.
							</li>
							<li>Choose OAuth and complete the sign-in; review the permissions it requests.</li>
						</>
					)}
					<li>
						Verify by listing the available tools and making a read-only{" "}
						<code>list_workspaces</code> call; confirm your workspace appears.
					</li>
				</ol>
			);
		default:
			return null;
	}
}

function DcrNote() {
	return (
		<p class={OPTIONAL_TEXT_CLASS}>
			Projektor does not support Dynamic Client Registration (DCR), the OAuth step where a client
			signs itself up with the server to get a client ID, so a client that can only register itself
			should use a token instead.
		</p>
	);
}

function ClientPanel({
	client,
	auth,
	mcpUrl,
	failed,
	onAuthChange,
	onRetry,
}: {
	client: ClientId;
	auth: AuthMethod;
	mcpUrl: string | null;
	failed: boolean;
	onAuthChange: (auth: AuthMethod) => void;
	onRetry: () => void;
}) {
	const definition = CLIENTS[client];
	const supportsToken = definition.authMethods.includes("token");
	const effectiveAuth = supportsToken ? auth : "oauth";
	const copyText = mcpUrl ? copyTextFor(client, mcpUrl, effectiveAuth) : null;
	const isCommand = definition.copyKind === "command";

	return (
		<section
			class="mt-4 border-t border-border pt-4"
			aria-labelledby="connect-agent-selected-client"
		>
			<div class="flex flex-wrap items-center gap-2">
				<h3 id="connect-agent-selected-client" class="m-0 text-sm font-semibold text-text-base">
					{definition.name}
				</h3>
				<Badge
					class={
						definition.verified
							? "badge-pill bg-success-bg text-success-text border border-success-border"
							: "badge-pill bg-warning-bg text-text-base border border-warning-border"
					}
				>
					{definition.verified ? "Verified" : "Not verified"}
				</Badge>
			</div>
			<div class="mt-3">
				{supportsToken ? (
					<fieldset class="m-0 border-0 p-0">
						<legend class="p-0 text-xs font-semibold uppercase tracking-wider text-text-muted">
							Sign-in method
						</legend>
						<div class="mt-1 flex flex-wrap gap-2">
							{(["oauth", "token"] as const).map((method) => {
								const selected = effectiveAuth === method;
								return (
									<label
										key={method}
										class={`${OPTION_CARD_CLASS} ${selected ? OPTION_SELECTED_CLASS : OPTION_IDLE_CLASS}`}
									>
										<input
											type="radio"
											name="connect-agent-auth"
											value={method}
											checked={selected}
											onChange={() => onAuthChange(method)}
										/>
										{method === "oauth" ? "OAuth" : "API token"}
									</label>
								);
							})}
						</div>
					</fieldset>
				) : (
					<p class="m-0 text-sm text-text-base">
						<span class="font-semibold">Sign-in method:</span> OAuth
					</p>
				)}
			</div>
			<div class="mt-3">
				{mcpUrl && copyText ? (
					<>
						<p class="m-0 mb-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
							{isCommand ? "Command" : "Server URL"}
						</p>
						<div class="flex flex-col gap-2 sm:flex-row sm:items-start">
							<code class={COPY_TEXT_CLASS}>{copyText}</code>
							<CopyButton
								key={`${client}-${effectiveAuth}-${mcpUrl}`}
								text={copyText}
								label={isCommand ? "Copy command" : "Copy server URL"}
							/>
						</div>
					</>
				) : failed ? (
					<ServerUrl failed={failed} onRetry={onRetry} />
				) : (
					<p class="m-0 text-sm text-text-muted">Loading server URL…</p>
				)}
			</div>
			<ClientSteps client={client} auth={effectiveAuth} />
			{client === "other" && <DcrNote />}
			{!definition.verified && (
				<p class={OPTIONAL_TEXT_CLASS}>This walkthrough has not been checked against projektor.</p>
			)}
		</section>
	);
}

export default function ConnectAgentGuide({ workspaceSlug: propWorkspaceSlug }: Props) {
	const workspaceSlug = resolveWorkspaceSlug(propWorkspaceSlug);
	const [mcpUrl, setMcpUrl] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [selectedClient, setSelectedClient] = useState<ClientId | null>(null);
	const [authMethod, setAuthMethod] = useState<AuthMethod>("oauth");

	useEffect(() => {
		if (!workspaceSlug) return;
		let cancelled = false;
		setMcpUrl(null);
		setFailed(false);
		apiFetch<McpInfo>(`/api/workspaces/${workspaceSlug}/mcp-info`, { workspaceSlug })
			.then((data) => {
				if (!cancelled) setMcpUrl(data.mcpUrl);
			})
			.catch(() => {
				if (!cancelled) setFailed(true);
			});
		return () => {
			cancelled = true;
		};
	}, [workspaceSlug, attempt]);

	if (!workspaceSlug) return null;

	function selectClient(client: ClientId) {
		setSelectedClient(client);
		setAuthMethod("oauth");
	}

	return (
		<div class="mb-6 px-5 py-4 bg-surface border border-border rounded-lg">
			<fieldset class="m-0 border-0 p-0">
				<legend class="m-0 text-base font-semibold text-text-base">
					Which client are you using?
				</legend>
				<p class="m-0 mt-1 text-xs text-text-muted">
					Pick a client to see its exact setup steps, sign-in options and copyable command or server
					URL. Only the walkthroughs marked verified have been checked against projektor.
				</p>
				<div class="mt-4 flex flex-col gap-4">
					{CLIENT_GROUPS.map((group) => (
						<fieldset key={group.id} class="m-0 border-0 p-0">
							<legend id={`connect-agent-group-${group.id}`} class={`${GROUP_LABEL_CLASS} p-0`}>
								{group.label}
							</legend>
							<div class="mt-2 grid gap-2 sm:grid-cols-2">
								{group.clients.map((client) => {
									const definition = CLIENTS[client];
									const selected = selectedClient === client;
									return (
										<label
											key={client}
											class={`${OPTION_CARD_CLASS} ${selected ? OPTION_SELECTED_CLASS : OPTION_IDLE_CLASS}`}
										>
											<input
												type="radio"
												name="connect-agent-client"
												value={client}
												checked={selected}
												onChange={() => selectClient(client)}
											/>
											<span class="font-medium">{definition.name}</span>
										</label>
									);
								})}
							</div>
						</fieldset>
					))}
				</div>
			</fieldset>
			{selectedClient ? (
				<ClientPanel
					key={selectedClient}
					client={selectedClient}
					auth={authMethod}
					mcpUrl={mcpUrl}
					failed={failed}
					onAuthChange={setAuthMethod}
					onRetry={() => setAttempt((n) => n + 1)}
				/>
			) : (
				<>
					<p class="m-0 mt-4 text-sm text-text-muted">
						Select a client above to see its setup steps.
					</p>
					{failed && (
						<div class="mt-3">
							<ServerUrl failed={failed} onRetry={() => setAttempt((n) => n + 1)} />
						</div>
					)}
				</>
			)}
		</div>
	);
}
