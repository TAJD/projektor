import { useState } from "preact/hooks";
import { apiFetch } from "../utils/api-client";
import { formatUnixDate } from "../utils/date-input";
import { Button } from "./ui/Button";
import { CopyButton } from "./ui/CopyButton";

interface ShareResponse {
	token: string;
	url: string;
	expiresAt?: number;
}

export function PublicShareLink({
	endpoint,
	workspaceSlug,
	buttonLabel = "Share",
	buttonTitle = "Share issue",
	expiryNote = "Expires in 3 days",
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
			<Button
				onClick={createShareLink}
				disabled={busy}
				variant="outline"
				size="sm"
				title={buttonTitle}
			>
				{busy ? "…" : buttonLabel}
			</Button>
			{revocable && until && (
				<>
					<span class="text-xs text-text-muted">
						Public link active until {formatUnixDate(until)}
					</span>
					<Button onClick={revoke} disabled={busy} variant="outline" size="sm">
						Revoke
					</Button>
				</>
			)}
			{shareUrl && (
				<div
					class="absolute left-0 top-full mt-1 z-50 bg-bg border border-border rounded-md
						shadow-elevation-sm p-3 w-72 max-w-[calc(100vw-2rem)]"
				>
					<p class="text-xs text-text-muted mb-2">
						Share link · {until && revocable ? `Expires ${formatUnixDate(until)}` : expiryNote}
					</p>
					<div class="flex items-center gap-1">
						<input
							type="text"
							readOnly
							value={shareUrl}
							aria-label="Share link"
							class="flex-1 min-w-0 text-xs bg-surface border border-border rounded px-2 py-1 font-mono truncate"
						/>
						<CopyButton text={shareUrl} label="Copy share link" />
					</div>
				</div>
			)}
		</div>
	);
}
