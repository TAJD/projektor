import { useState } from "preact/hooks";
import { messageRef, renderUiError, t, type UiError } from "../../i18n";
import { formatDate } from "../../lib/date";
import { apiFetch } from "../../utils/api-client";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { FormError } from "../ui/FormError";
import type { WikiFreshness, WikiPageData } from "./types";

const WIKI_STATUS_PILL_STYLE: Record<string, { bg: string; color: string }> = {
	draft: { bg: "var(--priority-low-bg)", color: "var(--priority-low-text)" },
	current: { bg: "var(--status-done-bg)", color: "var(--status-done)" },
	stale: { bg: "var(--priority-high-bg)", color: "var(--priority-high-text)" },
	deprecated: { bg: "var(--danger-bg)", color: "var(--danger-text)" },
};

export function WikiStatusPill({ status }: { status: string }) {
	const style = WIKI_STATUS_PILL_STYLE[status] ?? {
		bg: "var(--priority-low-bg)",
		color: "var(--priority-low-text)",
	};
	return (
		<Badge
			class="badge-pill font-semibold uppercase tracking-wide"
			style={{ background: style.bg, color: style.color }}
		>
			{status}
		</Badge>
	);
}

// PROJ-489 (R7): "fresh" renders nothing — only stale/unverified pages need a visual
// nudge; a page with no freshness signal at all (`null`) also renders nothing (handled
// by the caller, not this component).
const WIKI_FRESHNESS_BADGE_STYLE: Record<string, { bg: string; color: string; label: string }> = {
	stale: {
		bg: "var(--priority-high-bg)",
		color: "var(--priority-high-text)",
		get label() {
			return t("wiki.freshness.stale");
		},
	},
	unverified: {
		bg: "var(--priority-low-bg)",
		color: "var(--priority-low-text)",
		get label() {
			return t("wiki.freshness.unverified");
		},
	},
};

export function WikiFreshnessBadge({ state }: { state: WikiFreshness["state"] }) {
	const style = WIKI_FRESHNESS_BADGE_STYLE[state];
	if (!style) return null;
	return (
		<Badge
			class="badge-pill font-semibold uppercase tracking-wide"
			style={{ background: style.bg, color: style.color }}
		>
			{style.label}
		</Badge>
	);
}

const WIKI_TAG_CHIP_CLASS = "mr-1 mb-1 badge-pill bg-bg border border-border text-text-base";

export function TagChips({ tags }: { tags: string[] | undefined | null }) {
	if (!Array.isArray(tags) || tags.length === 0) return null;
	return (
		<span class="inline-flex flex-wrap align-middle">
			{tags.map((t) => (
				<Badge key={t} class={WIKI_TAG_CHIP_CLASS}>
					{t}
				</Badge>
			))}
		</span>
	);
}

// PROJ-488: header card summarizing a page's frontmatter metadata (type/status/tags/
// owners/verification). Omitted entirely for a page with no frontmatter at all, so
// pages predating this feature (or that simply don't use it) render exactly as before.
//
// PROJ-489 (R7): the Verify button/freshness badge only render when the page has opted
// into verification tracking (a verify_interval or a status set) — a page with neither
// has freshness: null and nothing meaningful to verify against.
function WikiMetadataBadges({ page }: { page: WikiPageData }) {
	return (
		<>
			{page.type && (
				<span
					class={
						"inline-flex items-center px-2 py-[0.1rem] rounded-full text-xs font-semibold " +
						"uppercase tracking-wide bg-bg border border-border text-text-muted"
					}
				>
					{page.type}
				</span>
			)}
			{page.status && <WikiStatusPill status={page.status} />}
			{page.freshness && page.freshness.state !== "fresh" && (
				<WikiFreshnessBadge state={page.freshness.state} />
			)}
			<TagChips tags={page.tags} />
			{page.owners.length > 0 && (
				<span>{t("wiki.owners", { owners: page.owners.join(", ") })}</span>
			)}
			{page.verified_at && (
				<span>
					{page.verified_by
						? t("wiki.verifiedBy", {
								date: formatDate(page.verified_at),
								name: page.verified_by,
							})
						: t("wiki.verified", { date: formatDate(page.verified_at) })}
				</span>
			)}
		</>
	);
}

function WikiVerifyControls({
	hasVerificationSignal,
	onVerify,
	verifying,
	verifyError,
	isPublicViewer,
}: {
	hasVerificationSignal: boolean;
	onVerify: () => void;
	verifying: boolean;
	verifyError: UiError | null;
	isPublicViewer: boolean;
}) {
	return (
		<>
			{hasVerificationSignal && !isPublicViewer && (
				<Button variant="outline" size="sm" onClick={onVerify} disabled={verifying}>
					{verifying ? t("wiki.verifying") : t("wiki.verify")}
				</Button>
			)}
			{verifyError && <FormError as="span">{renderUiError(verifyError)}</FormError>}
		</>
	);
}

export function WikiMetadataCard({
	page,
	onVerify,
	verifying,
	verifyError,
	isPublicViewer,
}: {
	page: WikiPageData;
	onVerify: () => void;
	verifying: boolean;
	verifyError: UiError | null;
	isPublicViewer: boolean;
}) {
	const hasMetadata =
		Boolean(page.type) ||
		Boolean(page.status) ||
		page.tags.length > 0 ||
		page.owners.length > 0 ||
		Boolean(page.verified_at);
	const hasVerificationSignal = Boolean(page.verify_interval) || Boolean(page.status);
	if (!hasMetadata && !hasVerificationSignal) return null;

	return (
		<div
			class={
				"flex flex-wrap items-center gap-2 mb-4 p-3 border border-border rounded-lg " +
				"bg-surface text-ui text-text-muted"
			}
		>
			<WikiMetadataBadges page={page} />
			<WikiVerifyControls
				hasVerificationSignal={hasVerificationSignal}
				onVerify={onVerify}
				verifying={verifying}
				verifyError={verifyError}
				isPublicViewer={isPublicViewer}
			/>
		</div>
	);
}

// PROJ-489 (R7): stamps verified_at/verified_by (server resolves the CALLING user's
// identity — nothing to pass here) and refetches the page so the header reflects the
// new freshness state immediately.
export function useWikiVerify(
	workspaceSlug: string | undefined,
	page: WikiPageData | null,
	fetchPage: (s: string) => Promise<void>
) {
	const [verifying, setVerifying] = useState(false);
	const [verifyError, setVerifyError] = useState<UiError | null>(null);

	async function verifyPage() {
		if (!page) return;
		setVerifying(true);
		setVerifyError(null);
		try {
			await apiFetch(`/api/wiki/${encodeURIComponent(page.slug)}/verify`, {
				method: "POST",
				workspaceSlug,
			});
			await fetchPage(page.slug);
		} catch (e) {
			setVerifyError(messageRef("wiki.verifyFailed", { error: String(e) }));
		} finally {
			setVerifying(false);
		}
	}

	return { verifying, verifyError, verifyPage };
}
