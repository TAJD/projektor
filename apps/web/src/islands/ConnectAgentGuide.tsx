import { useEffect, useState } from "preact/hooks";
import { t } from "../i18n";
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
				<FormError class="m-0">{t("settings.connect.serverUrlFailed")}</FormError>
				<Button variant="outline" onClick={onRetry}>
					{t("common.retry")}
				</Button>
			</div>
		);
	}
	return <p class="m-0 text-sm text-text-muted">{t("settings.connect.serverUrlLoading")}</p>;
}

function VerifiedClientExamples() {
	return (
		<details class={DETAILS_CLASS}>
			<summary class={DETAILS_SUMMARY_CLASS}>{t("settings.connect.verified.summary")}</summary>
			<ul class="m-0 mt-2 pl-5 list-disc text-sm text-text-base [&>li]:mb-1.5">
				<li>
					<strong>{t("settings.connect.verified.claudeAppLabel")}</strong>{" "}
					{t("settings.connect.verified.claudeAppBody")}
				</li>
				<li>
					<strong>{t("settings.connect.verified.claudeCodeLabel")}</strong>{" "}
					{t("settings.connect.verified.claudeCodeRun")}{" "}
					<code>claude mcp add --transport http projektor "&lt;MCP URL&gt;"</code>
					{t("settings.connect.verified.claudeCodeThenRun")} <code>/mcp</code>{" "}
					{t("settings.connect.verified.claudeCodeSignIn")}{" "}
					<code>--header "Authorization: Bearer pk_&lt;token&gt;"</code>
					{t("settings.connect.verified.claudeCodeAfter")}
				</li>
				<li>
					<strong>{t("settings.connect.verified.chatgptLabel")}</strong>{" "}
					{t("settings.connect.verified.chatgptBeforePlugins")}{" "}
					<strong>{t("settings.connect.verified.chatgptPlugins")}</strong>{" "}
					{t("settings.connect.verified.chatgptBetweenPlugins")}{" "}
					<strong>{t("settings.connect.verified.chatgptAddServer")}</strong>
					{t("settings.connect.verified.chatgptBeforeConnection")}{" "}
					<strong>{t("settings.connect.verified.chatgptConnection")}</strong>
					{t("settings.connect.verified.chatgptBeforeCreate")}{" "}
					<strong>{t("settings.connect.verified.chatgptCreatePlugin")}</strong>
					{t("settings.connect.verified.chatgptBeforeCode")} <code>@</code>{" "}
					{t("settings.connect.verified.chatgptAfterCode")}{" "}
					<strong>{t("settings.connect.verified.chatgptSettingsApps")}</strong>
					{t("settings.connect.verified.chatgptAfterSettings")}
				</li>
			</ul>
			<p class={OPTIONAL_TEXT_CLASS}>{t("settings.connect.verified.note")}</p>
		</details>
	);
}

function OtherClientNote() {
	return (
		<details class={DETAILS_CLASS}>
			<summary class={DETAILS_SUMMARY_CLASS}>{t("settings.connect.other.summary")}</summary>
			<p class="m-0 mt-2 text-sm text-text-base">
				{t("settings.connect.other.beforeCode")} <code>Authorization: Bearer</code>{" "}
				{t("settings.connect.other.afterCode")}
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

	useEffect(() => {
		if (!workspaceSlug) return;
		let cancelled = false;
		setMcpUrl(null);
		setFailed(false);
		setCopied(false);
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

	async function handleCopy() {
		if (!mcpUrl) return;
		if (await copyToClipboard(mcpUrl)) setCopied(true);
	}

	return (
		<div class="mb-6 px-5 py-4 bg-surface border border-border rounded-lg">
			<h3 class="subsection-title m-0 mb-1">{t("settings.connect.heading")}</h3>
			<p class="m-0 mb-4 text-sm text-text-muted">{t("settings.connect.intro")}</p>
			<ol class={STEP_LIST_CLASS}>
				<li>
					<span class="font-semibold">{t("settings.connect.step1Label")}</span>{" "}
					{t("settings.connect.step1Body")}
					<div class="mt-2">
						{mcpUrl ? (
							<div class="flex items-center gap-2">
								<code class={URL_CODE_CLASS}>{mcpUrl}</code>
								<Button variant="outline" onClick={handleCopy}>
									{copied ? t("common.copied") : t("common.copy")}
								</Button>
							</div>
						) : (
							<ServerUrl failed={failed} onRetry={() => setAttempt((n) => n + 1)} />
						)}
					</div>
				</li>
				<li>
					<span class="font-semibold">{t("settings.connect.step2Label")}</span>{" "}
					{t("settings.connect.step2Before")} <code>Authorization: Bearer &lt;token&gt;</code>{" "}
					{t("settings.connect.step2After")}
				</li>
				<li>
					<span class="font-semibold">{t("settings.connect.step3Label")}</span>{" "}
					{t("settings.connect.step3Before")} <code>list_workspaces</code>
					{t("settings.connect.step3After")}
				</li>
			</ol>
			<p class="m-0 mb-1 text-xs text-text-muted">{t("settings.connect.scopeNote")}</p>
			<VerifiedClientExamples />
			<OtherClientNote />
		</div>
	);
}
