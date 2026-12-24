import { useEffect, useRef, useState } from "preact/hooks";
import { apiFetch } from "../utils/api-client";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { Button } from "./ui/Button";
import { FormError } from "./ui/FormError";

interface Props {
	workspaceSlug?: string;
}

interface McpInfo {
	mcpUrl: string;
}

const URL_CODE_CLASS =
	"flex-1 font-mono text-ui px-2 py-[0.375rem] bg-bg border border-border rounded-sm text-text-base break-all";
const STEP_LIST_CLASS = "m-0 mb-4 pl-5 list-decimal text-sm text-text-base [&>li]:mb-2";
const DETAILS_CLASS = "border-t border-border pt-3 mt-3";
const DETAILS_SUMMARY_CLASS = "cursor-pointer text-sm font-semibold text-text-base";
const OPTIONAL_TEXT_CLASS = "m-0 mt-2 text-xs text-text-muted";
const COPY_FEEDBACK_MS = 2000;

function clearResetTimer(timer: { current: ReturnType<typeof setTimeout> | null }) {
	if (timer.current !== null) {
		clearTimeout(timer.current);
		timer.current = null;
	}
}

async function copyToClipboard(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		return false;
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

function VerifiedClientExamples() {
	return (
		<details class={DETAILS_CLASS}>
			<summary class={DETAILS_SUMMARY_CLASS}>
				Claude app, Claude Code and ChatGPT (verified)
			</summary>
			<ul class="m-0 mt-2 pl-5 list-disc text-sm text-text-base [&>li]:mb-1.5">
				<li>
					<strong>Claude app:</strong> open Settings → Connectors, click "Add custom connector",
					paste the URL and leave the advanced settings empty, then sign in and approve the consent
					screen. Custom connectors need a paid Claude plan; the connector also works in Claude
					Desktop.
				</li>
				<li>
					<strong>Claude Code:</strong> run{" "}
					<code>claude mcp add --transport http projektor "&lt;MCP URL&gt;"</code>, then run{" "}
					<code>/mcp</code> and follow the sign-in. With a token, add{" "}
					<code>--header "Authorization: Bearer pk_&lt;token&gt;"</code>.
				</li>
				<li>
					<strong>ChatGPT:</strong> on Business or Enterprise/Edu on the web, open{" "}
					<strong>Plugins</strong> and select <strong>+ → Add custom MCP server</strong>. Enter a
					name, put the server URL under <strong>Connection</strong>, and choose OAuth. Accept the
					risk warning, select <strong>Create as a plugin</strong>, and review the discovered tools.
					Install the plugin and type <code>@</code> in a new chat to select it. On Business only
					admins and owners can create one; older accounts use{" "}
					<strong>Settings → Apps → Create</strong>.
				</li>
			</ul>
			<p class={OPTIONAL_TEXT_CLASS}>
				These three walkthroughs were checked against projektor. Everything else follows the three
				steps above.
			</p>
		</details>
	);
}

function CodexExample() {
	return (
		<details class={DETAILS_CLASS}>
			<summary class={DETAILS_SUMMARY_CLASS}>Codex CLI (not verified)</summary>
			<ol class="m-0 mt-2 pl-5 list-decimal text-sm text-text-base [&>li]:mb-1.5">
				<li>
					Add the server: <code>codex mcp add projektor --url "&lt;MCP URL&gt;"</code>.
				</li>
				<li>
					For OAuth, run <code>codex mcp login projektor</code>. To use a scoped workspace API token
					instead, pass <code>--bearer-token-env-var &lt;ENV_VAR&gt;</code> to{" "}
					<code>codex mcp add</code> or set <code>bearer_token_env_var</code> in{" "}
					<code>~/.codex/config.toml</code>.
				</li>
				<li>
					In the Codex TUI, type <code>/mcp</code> to check the connection.
				</li>
			</ol>
			<p class={OPTIONAL_TEXT_CLASS}>
				This walkthrough follows the Codex CLI MCP documentation and has not been checked against
				projektor.
			</p>
		</details>
	);
}

function AntigravityExample() {
	return (
		<details class={DETAILS_CLASS}>
			<summary class={DETAILS_SUMMARY_CLASS}>Antigravity CLI (not verified)</summary>
			<ol class="m-0 mt-2 pl-5 list-decimal text-sm text-text-base [&>li]:mb-1.5">
				<li>
					Add the remote server: <code>agy mcp add --type http projektor "&lt;MCP URL&gt;"</code>.
					The URL is auto-detected if it starts with <code>http(s)</code>; <code>--type http</code>{" "}
					makes the transport explicit.
				</li>
				<li>
					For OAuth, open <code>/mcp</code> in Antigravity CLI, select the server marked{" "}
					<code>[Auth Needed]</code>, press Enter, and choose <strong>Authenticate</strong>.
				</li>
				<li>
					To use a scoped workspace API token or custom header instead, pass{" "}
					<code>-H "Authorization: Bearer &lt;token&gt;"</code> to <code>agy mcp add</code>, or set{" "}
					<code>serverUrl</code> (or <code>url</code>) and <code>headers</code> under{" "}
					<code>mcpServers.&lt;name&gt;</code> in <code>~/.gemini/config/mcp_config.json</code>.
				</li>
				<li>
					Check the connection with <code>agy mcp list</code> or <code>/mcp</code>.
				</li>
			</ol>
			<p class={OPTIONAL_TEXT_CLASS}>
				This walkthrough follows the Antigravity MCP documentation and has not been checked against
				projektor.
			</p>
		</details>
	);
}

function OtherClientNote() {
	return (
		<details class={DETAILS_CLASS}>
			<summary class={DETAILS_SUMMARY_CLASS}>Other / custom client</summary>
			<p class="m-0 mt-2 text-sm text-text-base">
				Follow the three steps above. Projektor speaks MCP over Streamable HTTP (JSON-RPC 2.0) and
				accepts either an OAuth sign-in or an <code>Authorization: Bearer</code> token. It does not
				support Dynamic Client Registration (DCR), the OAuth step where a client signs itself up
				with the server to get a client ID, so a client that can only register itself should use a
				token instead. Setup instructions for other clients have not been verified.
			</p>
		</details>
	);
}

export default function ConnectAgentGuide({ workspaceSlug: propWorkspaceSlug }: Props) {
	const workspaceSlug = resolveWorkspaceSlug(propWorkspaceSlug);
	const [mcpUrl, setMcpUrl] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [copied, setCopied] = useState(false);
	const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const mounted = useRef(true);
	const target = useRef({ workspaceSlug, mcpUrl });
	target.current = { workspaceSlug, mcpUrl };

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			clearResetTimer(resetTimer);
		};
	}, []);

	useEffect(() => {
		clearResetTimer(resetTimer);
		setCopied(false);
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
			clearResetTimer(resetTimer);
		};
	}, [workspaceSlug, attempt]);

	if (!workspaceSlug) return null;

	async function handleCopy() {
		if (!mcpUrl) return;
		const url = mcpUrl;
		const slug = workspaceSlug;
		const ok = await copyToClipboard(url);
		if (!mounted.current) return;
		if (target.current.workspaceSlug !== slug || target.current.mcpUrl !== url) return;
		clearResetTimer(resetTimer);
		if (!ok) {
			setCopied(false);
			return;
		}
		setCopied(true);
		resetTimer.current = setTimeout(() => {
			resetTimer.current = null;
			if (mounted.current) setCopied(false);
		}, COPY_FEEDBACK_MS);
	}

	return (
		<div class="mb-6 px-5 py-4 bg-surface border border-border rounded-lg">
			<h3 class="subsection-title m-0 mb-1">Set up your agent</h3>
			<p class="m-0 mb-4 text-sm text-text-muted">
				Set up your agent without picking a client first. Only the walkthroughs marked verified have
				been checked against projektor.
			</p>
			<ol class={STEP_LIST_CLASS}>
				<li>
					<span class="font-semibold">Copy the MCP server URL.</span> In your client, add a remote
					MCP server and paste the URL. Choose Streamable HTTP if it asks for a transport.
					<div class="mt-2">
						{mcpUrl ? (
							<div class="flex items-center gap-2">
								<code class={URL_CODE_CLASS}>{mcpUrl}</code>
								<Button variant="outline" onClick={handleCopy}>
									{copied ? "Copied" : "Copy"}
								</Button>
							</div>
						) : (
							<ServerUrl failed={failed} onRetry={() => setAttempt((n) => n + 1)} />
						)}
					</div>
				</li>
				<li>
					<span class="font-semibold">Choose how to sign in.</span> If your client supports OAuth,
					sign in when prompted and review the permissions it requests. If it supports custom
					authorization headers instead, create a scoped workspace API token on this page (admins
					only) and send it as <code>Authorization: Bearer &lt;token&gt;</code> in your client's
					secret or header settings.
				</li>
				<li>
					<span class="font-semibold">Check the connection.</span> List the available tools and make
					a read-only call such as <code>list_workspaces</code>. Confirm that the workspace you
					intended is visible.
				</li>
			</ol>
			<p class="m-0 mb-1 text-xs text-text-muted">
				What you can see and do is automatically scoped to your workspace role and group access.
			</p>
			<VerifiedClientExamples />
			<CodexExample />
			<AntigravityExample />
			<OtherClientNote />
		</div>
	);
}
