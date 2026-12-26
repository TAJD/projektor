import { useState } from "preact/hooks";
import { t } from "../i18n";
import { apiFetch } from "../utils/api-client";
import { formatUnixDate } from "../utils/date-input";
import { Button } from "./ui/Button";
import { CopyButton } from "./ui/CopyButton";
import { Input } from "./ui/Input";

interface ShareResponse {
	token: string;
	url: string;
	expiresAt?: number;
}

export function PublicShareLink({
	endpoint,
	workspaceSlug,
	buttonLabel = t("ui.share"),
	buttonTitle = t("ui.shareIssue"),
	expiryNote = t("ui.expiresIn3Days"),
	activeUntil = null,
	revocable = false,
}: Readonly<{
	endpoint: string;
	workspaceSlug?: string;
	buttonLabel?: string;
	buttonTitle?: string;
	expiryNote?: string;
	activeUntil?: number | null;
	revocable?: boolean;
}>) {
	const [shareUrl, setShareUrl] = useState<string | null>(null);
	const [until, setUntil] = useState<number | null>(activeUntil);
	const [busy, setBusy] = useState(false);

	async function createShareLink() {
		if (shareUrl) {
			setShareUrl(null);
			return;
		}
		setBusy(true);
		try {
			const data = await apiFetch<ShareResponse>(endpoint, { workspaceSlug, method: "POST" });
			setShareUrl(`${window.location.origin}${data.url}`);
			if (data.expiresAt) setUntil(data.expiresAt);
		} catch {
			// non-fatal
		} finally {
			setBusy(false);
		}
	}

	async function revoke() {
		setBusy(true);
		try {
			await apiFetch(endpoint, { workspaceSlug, method: "DELETE" });
			setShareUrl(null);
			setUntil(null);
		} catch {
			// non-fatal
		} finally {
			setBusy(false);
		}
	}

	return (
		<div class="relative flex flex-wrap items-center gap-2">
			<Button onClick={createShareLink} disabled={busy} variant="outline" title={buttonTitle}>
				{busy ? "…" : buttonLabel}
			</Button>
			{revocable && until && (
				<>
					<span class="text-xs text-text-muted">
						{t("ui.publicLinkActiveUntil", { date: formatUnixDate(until) })}
					</span>
					<Button onClick={revoke} disabled={busy} variant="outline">
						{t("ui.revoke")}
					</Button>
				</>
			)}
			{shareUrl && (
				<div
					class="absolute left-0 top-full mt-1 z-50 bg-bg border border-border rounded-md
						shadow-elevation-sm p-3 w-72 max-w-[calc(100vw-2rem)]"
				>
					<p class="text-xs text-text-muted mb-2">
						{t("ui.shareLinkExpiry", {
							expiry:
								until && revocable
									? t("ui.expiresOn", { date: formatUnixDate(until) })
									: expiryNote,
						})}
					</p>
					<div class="flex items-center gap-1">
						<Input
							type="text"
							readOnly
							value={shareUrl}
							aria-label={t("ui.shareLink")}
							class="flex-1 min-w-0 font-mono truncate"
						/>
						<CopyButton text={shareUrl} label={t("ui.copyShareLink")} />
					</div>
				</div>
			)}
		</div>
	);
}
