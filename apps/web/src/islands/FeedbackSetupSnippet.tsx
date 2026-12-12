import { useState } from "preact/hooks";
import { Button } from "./ui/Button";

export const FEEDBACK_GUIDE_URL =
	"https://tajd.github.io/projektor/guides/feedback-widget-integration/";

const TOKEN_PLACEHOLDER = "YOUR_SOURCE_TOKEN";

const CODE_CLASS =
	"block min-w-0 flex-1 font-mono text-[0.8rem] px-2 py-[0.375rem] bg-bg border border-border rounded text-text-base break-all";
const LABEL_CLASS = "text-[0.8rem] font-semibold text-text-muted";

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

function CopyButton({ text, label }: Readonly<{ text: string; label: string }>) {
	const [copied, setCopied] = useState(false);
	async function copy() {
		try {
			await navigator.clipboard.writeText(text);
			setCopied(true);
			setTimeout(() => setCopied(false), 2000);
		} catch {
			setCopied(false);
		}
	}
	return (
		<Button type="button" variant="outline" size="sm" onClick={copy} aria-label={label}>
			{copied ? "Copied" : "Copy"}
		</Button>
	);
}

function CopyRow({ label, value }: Readonly<{ label: string; value: string }>) {
	return (
		<div class="flex flex-col gap-1">
			<span class={LABEL_CLASS}>{label}</span>
			<div class="flex items-start gap-2">
				<code class={CODE_CLASS}>{value}</code>
				<CopyButton text={value} label={`Copy ${label.toLowerCase()}`} />
			</div>
		</div>
	);
}

export default function FeedbackSetupSnippet({ token }: Readonly<{ token?: string | null }>) {
	const endpoint = submitEndpoint();
	const snippet = fetchSnippet(endpoint, token ?? null);
	return (
		<section class="flex flex-col gap-3" aria-label="Send feedback from your site">
			<CopyRow label="Submit endpoint" value={endpoint} />
			{token && <CopyRow label="Token" value={token} />}
			<div class="flex flex-col gap-1">
				<div class="flex items-center justify-between gap-2">
					<span class={LABEL_CLASS}>Example request</span>
					<CopyButton text={snippet} label="Copy example request" />
				</div>
				<pre class="m-0 overflow-x-auto font-mono text-[0.75rem] leading-snug px-3 py-2 bg-bg border border-border rounded text-text-base">
					<code>{snippet}</code>
				</pre>
				{!token && (
					<p class="m-0 text-[0.75rem] text-text-muted">
						Replace {TOKEN_PLACEHOLDER} with the token shown when the source was created or last
						rotated. If nobody kept it, rotate the token.
					</p>
				)}
			</div>
			<p class="m-0 text-[0.75rem] text-text-muted">
				Send a rating, a comment or both. Thumbs ratings are -1 or 1; use ratingScale "five_star"
				for 1-5. The token can only submit feedback, so it is safe in browser code.{" "}
				<a href={FEEDBACK_GUIDE_URL} target="_blank" rel="noopener noreferrer" class="underline">
					Integration guide
				</a>
			</p>
		</section>
	);
}
