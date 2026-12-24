import { t } from "../i18n";
import { localeLower } from "../utils/locale-text";
import { CopyButton } from "./ui/CopyButton";

export const FEEDBACK_GUIDE_URL =
	"https://tajd.github.io/projektor/guides/feedback-widget-integration/";

const TOKEN_PLACEHOLDER = "YOUR_SOURCE_TOKEN";

const CODE_CLASS =
	"block min-w-0 flex-1 font-mono text-ui px-2 py-[0.375rem] bg-bg border border-border rounded-sm text-text-base break-all";
const LABEL_CLASS = "text-ui font-semibold text-text-muted";

export function submitEndpoint(): string {
	return `${window.location.origin}/api/feedback/submit`;
}

export function fetchSnippet(endpoint: string, token: string | null): string {
	return `await fetch("${endpoint}", {
  method: "POST",
  headers: {
    Authorization: "Bearer ${token ?? TOKEN_PLACEHOLDER}",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    rating: 1,
    ratingScale: "thumbs",
    body: "Optional comment",
    sourceUrl: location.href,
    appVersion: "1.0.0",
  }),
});`;
}

function CopyRow({ label, value }: Readonly<{ label: string; value: string }>) {
	return (
		<div class="flex flex-col gap-1">
			<span class={LABEL_CLASS}>{label}</span>
			<div class="flex items-start gap-2">
				<code class={CODE_CLASS}>{value}</code>
				<CopyButton text={value} label={t("feedback.copy.label", { label: localeLower(label) })} />
			</div>
		</div>
	);
}

export default function FeedbackSetupSnippet({ token }: Readonly<{ token?: string | null }>) {
	const endpoint = submitEndpoint();
	const snippet = fetchSnippet(endpoint, token ?? null);
	return (
		<section class="flex flex-col gap-3" aria-label={t("feedback.setup.heading")}>
			<CopyRow label={t("feedback.setup.endpoint")} value={endpoint} />
			{token && <CopyRow label={t("feedback.token")} value={token} />}
			<div class="flex flex-col gap-1">
				<div class="flex items-center justify-between gap-2">
					<span class={LABEL_CLASS}>{t("feedback.setup.exampleRequest")}</span>
					<CopyButton
						text={snippet}
						label={t("feedback.copy.label", {
							label: localeLower(t("feedback.setup.exampleRequest")),
						})}
					/>
				</div>
				<pre class="m-0 overflow-x-auto font-mono text-xs leading-snug px-3 py-2 bg-bg border border-border rounded-sm text-text-base">
					<code>{snippet}</code>
				</pre>
				{!token && (
					<p class="m-0 text-xs text-text-muted">
						{t("feedback.setup.tokenHint", { placeholder: TOKEN_PLACEHOLDER })}
					</p>
				)}
			</div>
			<p class="m-0 text-xs text-text-muted">
				{t("feedback.setup.help")}{" "}
				<a href={FEEDBACK_GUIDE_URL} target="_blank" rel="noopener noreferrer" class="underline">
					{t("feedback.setup.integrationGuide")}
				</a>
			</p>
		</section>
	);
}
