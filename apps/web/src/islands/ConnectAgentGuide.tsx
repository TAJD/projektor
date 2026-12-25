import { useEffect, useState } from "preact/hooks";
import { type MessageKey, t } from "../i18n";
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
	nameKey: MessageKey;
	verified: boolean;
	authMethods: AuthMethod[];
	copyKind: "url" | "command";
}

const CLIENTS: Record<ClientId, ClientDefinition> = {
	chatgpt: {
		nameKey: "settings.connect.client.chatgpt",
		verified: true,
		authMethods: ["oauth"],
		copyKind: "url",
	},
	codex: {
		nameKey: "settings.connect.client.codexCli",
		verified: false,
		authMethods: ["oauth", "token"],
		copyKind: "command",
	},
	"claude-app": {
		nameKey: "settings.connect.client.claudeApp",
		verified: true,
		authMethods: ["oauth"],
		copyKind: "url",
	},
	"claude-code": {
		nameKey: "settings.connect.client.claudeCode",
		verified: true,
		authMethods: ["oauth", "token"],
		copyKind: "command",
	},
	antigravity: {
		nameKey: "settings.connect.client.antigravityCli",
		verified: false,
		authMethods: ["oauth", "token"],
		copyKind: "command",
	},
	other: {
		nameKey: "settings.connect.client.other",
		verified: false,
		authMethods: ["oauth", "token"],
		copyKind: "url",
	},
};

const CLIENT_GROUPS: { id: string; labelKey: MessageKey; clients: ClientId[] }[] = [
	{
		id: "chatgpt-codex",
		labelKey: "settings.connect.group.chatgptCodex",
		clients: ["chatgpt", "codex"],
	},
	{
		id: "claude",
		labelKey: "settings.connect.group.claude",
		clients: ["claude-app", "claude-code"],
	},
	{
		id: "antigravity",
		labelKey: "settings.connect.group.antigravity",
		clients: ["antigravity"],
	},
	{
		id: "others",
		labelKey: "settings.connect.group.others",
		clients: ["other"],
	},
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
				<FormError class="m-0">{t("settings.connect.serverUrlFailed")}</FormError>
				<Button variant="outline" onClick={onRetry}>
					{t("common.retry")}
				</Button>
			</div>
		);
	}
	return <p class="m-0 text-sm text-text-muted">{t("settings.connect.serverUrlLoading")}</p>;
}

function ClientSteps({ client, auth }: { client: ClientId; auth: AuthMethod }) {
	switch (client) {
		case "chatgpt":
			return (
				<ol class={STEP_LIST_CLASS}>
					<li>
						{t("settings.connect.chatgpt.step1Before")}{" "}
						<strong>{t("settings.connect.chatgpt.step1Plugins")}</strong>{" "}
						{t("settings.connect.chatgpt.step1AfterPlugins")}{" "}
						<strong>{t("settings.connect.chatgpt.step1AddServer")}</strong>.
					</li>
					<li>
						{t("settings.connect.chatgpt.step2BeforeConnection")}{" "}
						<strong>{t("settings.connect.chatgpt.step2Connection")}</strong>
						{t("settings.connect.chatgpt.step2AfterConnection")}{" "}
						<strong>{t("settings.connect.chatgpt.step2CreatePlugin")}</strong>.
					</li>
					<li>
						{t("settings.connect.chatgpt.step3BeforeCode")} <code>@</code>{" "}
						{t("settings.connect.chatgpt.step3AfterCode")}
					</li>
					<li>
						{t("settings.connect.verifyByAskingChatgpt")} <code>list_workspaces</code>{" "}
						{t("settings.connect.chatgpt.step4AfterCode")}{" "}
						<strong>{t("settings.connect.chatgpt.step4SettingsApps")}</strong>.
					</li>
				</ol>
			);
		case "claude-app":
			return (
				<ol class={STEP_LIST_CLASS}>
					<li>{t("settings.connect.claudeApp.step1")}</li>
					<li>{t("settings.connect.claudeApp.step2")}</li>
					<li>
						{t("settings.connect.verifyByAskingClaude")} <code>list_workspaces</code>{" "}
						{t("settings.connect.andConfirmWorkspace")}
					</li>
				</ol>
			);
		case "claude-code":
			return (
				<ol class={STEP_LIST_CLASS}>
					<li>{t("settings.connect.addServerWithCommand")}</li>
					{auth === "token" ? (
						<li>
							{t("settings.connect.claudeCode.tokenBefore")} <code>&lt;token&gt;</code>{" "}
							{t("settings.connect.claudeCode.tokenAfter")}
						</li>
					) : (
						<li>
							{t("settings.connect.claudeCode.oauthBefore")} <code>/mcp</code>{" "}
							{t("settings.connect.claudeCode.oauthAfter")}
						</li>
					)}
					<li>
						{t("settings.connect.verifyWith")} <code>/mcp</code>{" "}
						{t("settings.connect.claudeCode.verifyMid")} <code>list_workspaces</code>{" "}
						{t("settings.connect.callConfirm")}
					</li>
				</ol>
			);
		case "codex":
			return (
				<ol class={STEP_LIST_CLASS}>
					<li>{t("settings.connect.addServerWithCommand")}</li>
					{auth === "token" ? (
						<>
							<li>
								{t("settings.connect.codex.tokenBefore")}{" "}
								<code>export PROJEKTOR_TOKEN="&lt;token&gt;"</code>.
							</li>
							<li>
								{t("settings.connect.codex.tokenSendBefore")} <code>PROJEKTOR_TOKEN</code>{" "}
								{t("settings.connect.codex.tokenSendAfter")}
							</li>
						</>
					) : (
						<li>
							{t("settings.connect.codex.oauthBefore")} <code>codex mcp login projektor</code>{" "}
							{t("settings.connect.codex.oauthAfter")}
						</li>
					)}
					<li>
						{t("settings.connect.codex.verifyBefore")} <code>/mcp</code>{" "}
						{t("settings.connect.codex.verifyMid")} <code>list_workspaces</code>{" "}
						{t("settings.connect.call")}
					</li>
				</ol>
			);
		case "antigravity":
			return (
				<ol class={STEP_LIST_CLASS}>
					<li>
						{t("settings.connect.antigravity.step1Before")} <code>http(s)</code>
						{t("settings.connect.antigravity.step1Between")}
						<code>--type http</code> {t("settings.connect.antigravity.step1After")}
					</li>
					{auth === "token" ? (
						<li>
							{t("settings.connect.antigravity.tokenBefore")} <code>&lt;token&gt;</code>{" "}
							{t("settings.connect.antigravity.tokenAfter")} <code>serverUrl</code>{" "}
							{t("settings.connect.antigravity.tokenOrStart")} <code>url</code>
							{t("settings.connect.antigravity.tokenAfterUrl")} <code>headers</code>{" "}
							{t("settings.connect.antigravity.tokenUnder")} <code>mcpServers.&lt;name&gt;</code>{" "}
							{t("settings.connect.antigravity.tokenIn")}{" "}
							<code>~/.gemini/config/mcp_config.json</code>.
						</li>
					) : (
						<li>
							{t("settings.connect.antigravity.oauthBefore")} <code>/mcp</code>{" "}
							{t("settings.connect.antigravity.oauthAfterMcp")} <code>[Auth Needed]</code>
							{t("settings.connect.antigravity.oauthAfterNeeded")}{" "}
							<strong>{t("settings.connect.antigravity.authenticate")}</strong>.
						</li>
					)}
					<li>
						{t("settings.connect.verifyWith")} <code>agy mcp list</code> {t("common.or")}{" "}
						<code>/mcp</code>
						{t("settings.connect.antigravity.verifyAfterMcp")} <code>list_workspaces</code>{" "}
						{t("settings.connect.call")}
					</li>
				</ol>
			);
		case "other":
			return (
				<ol class={STEP_LIST_CLASS}>
					{auth === "token" ? (
						<>
							<li>{t("settings.connect.other.createToken")}</li>
							<li>
								{t("settings.connect.other.streamBefore")}{" "}
								<strong>{t("settings.connect.streamableHttp")}</strong>{" "}
								{t("settings.connect.other.streamAfter")}
							</li>
							<li>
								{t("settings.connect.other.sendTokenBefore")}{" "}
								<code>Authorization: Bearer &lt;token&gt;</code>{" "}
								{t("settings.connect.other.sendTokenAfter")}
							</li>
						</>
					) : (
						<>
							<li>
								{t("settings.connect.other.streamBefore")}{" "}
								<strong>{t("settings.connect.streamableHttp")}</strong>{" "}
								{t("settings.connect.other.streamAfter")}
							</li>
							<li>{t("settings.connect.other.chooseOauth")}</li>
						</>
					)}
					<li>
						{t("settings.connect.other.verifyBefore")} <code>list_workspaces</code>{" "}
						{t("settings.connect.callConfirm")}
					</li>
				</ol>
			);
		default:
			return null;
	}
}

function DcrNote() {
	return <p class={OPTIONAL_TEXT_CLASS}>{t("settings.connect.dcrNote")}</p>;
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
					{t(definition.nameKey)}
				</h3>
				<Badge
					class={
						definition.verified
							? "badge-pill bg-success-bg text-success-text border border-success-border"
							: "badge-pill bg-warning-bg text-text-base border border-warning-border"
					}
				>
					{t(
						definition.verified
							? "settings.connect.verifiedBadge"
							: "settings.connect.notVerifiedBadge"
					)}
				</Badge>
			</div>
			<div class="mt-3">
				{supportsToken ? (
					<fieldset class="m-0 border-0 p-0">
						<legend class="p-0 text-xs font-semibold uppercase tracking-wider text-text-muted">
							{t("settings.connect.signInMethod")}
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
										{method === "oauth"
											? t("settings.connect.oauth")
											: t("settings.connect.apiToken")}
									</label>
								);
							})}
						</div>
					</fieldset>
				) : (
					<p class="m-0 text-sm text-text-base">
						<span class="font-semibold">{t("settings.connect.signInMethod")}:</span>{" "}
						{t("settings.connect.oauth")}
					</p>
				)}
			</div>
			<div class="mt-3">
				{mcpUrl && copyText ? (
					<>
						<p class="m-0 mb-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
							{t(isCommand ? "settings.connect.command" : "settings.connect.serverUrl")}
						</p>
						<div class="flex flex-col gap-2 sm:flex-row sm:items-start">
							<code class={COPY_TEXT_CLASS}>{copyText}</code>
							<CopyButton
								key={`${client}-${effectiveAuth}-${mcpUrl}`}
								text={copyText}
								label={t(
									isCommand ? "settings.connect.copyCommand" : "settings.connect.copyServerUrl"
								)}
							/>
						</div>
					</>
				) : failed ? (
					<ServerUrl failed={failed} onRetry={onRetry} />
				) : (
					<p class="m-0 text-sm text-text-muted">{t("settings.connect.serverUrlLoading")}</p>
				)}
			</div>
			<ClientSteps client={client} auth={effectiveAuth} />
			{client === "other" && <DcrNote />}
			{!definition.verified && (
				<p class={OPTIONAL_TEXT_CLASS}>{t("settings.connect.unverifiedWalkthrough")}</p>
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
					{t("settings.connect.clientQuestion")}
				</legend>
				<p class="m-0 mt-1 text-xs text-text-muted">{t("settings.connect.clientIntro")}</p>
				<div class="mt-4 flex flex-col gap-4">
					{CLIENT_GROUPS.map((group) => (
						<fieldset key={group.id} class="m-0 border-0 p-0">
							<legend id={`connect-agent-group-${group.id}`} class={`${GROUP_LABEL_CLASS} p-0`}>
								{t(group.labelKey)}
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
											<span class="font-medium">{t(definition.nameKey)}</span>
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
					<p class="m-0 mt-4 text-sm text-text-muted">{t("settings.connect.selectClientPrompt")}</p>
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
