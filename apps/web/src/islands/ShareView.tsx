import { useEffect, useRef, useState } from "preact/hooks";
import { type MessageKey, setDocumentTitle, t } from "../i18n";
import { formatDate } from "../lib/date";
import { apiFetch } from "../utils/api-client";
import { applyShareBrand, getBrandName, type WorkspaceBrandDto } from "../utils/brand";
import { drawBlocks, renderMd } from "../utils/markdown";
import { Badge } from "./ui/Badge";
import { ArrowLeftIcon, ArrowRightIcon, ExclamationTriangleIcon, LinkIcon } from "./ui/icons";
import { Loading } from "./ui/Loading";

interface SharedWiki {
	kind: "wiki";
	title: string;
	body: string;
	updatedAt: number;
	projectName: string | null;
	expires_at: number;
	brand: WorkspaceBrandDto;
}

interface SharedIssue {
	kind?: "issue";
	title: string;
	body: string | null;
	priority: string;
	status_name: string | null;
	status_category: string | null;
	project_key: string | null;
	project_name: string | null;
	assignee_name: string | null;
	created_at: number;
	expires_at: number;
	customFields: Array<{ key: string; label: string; type: string; value: string }>;
	brand: WorkspaceBrandDto;
}

const PRIORITY_LABEL_KEYS: Record<string, MessageKey> = {
	urgent: "shared.priority.urgent",
	high: "shared.priority.high",
	medium: "shared.priority.medium",
	low: "shared.priority.low",
	none: "shared.priority.noPriority",
};

function priorityText(priority: string): string {
	return t(PRIORITY_LABEL_KEYS[priority] ?? "shared.priority.noPriority");
}

const PRIORITY_COLORS: Record<string, { bg: string; text: string }> = {
	urgent: { bg: "var(--priority-urgent-bg)", text: "var(--priority-urgent-text)" },
	high: { bg: "var(--priority-high-bg)", text: "var(--priority-high-text)" },
	medium: { bg: "var(--priority-medium-bg)", text: "var(--priority-medium-text)" },
	low: { bg: "var(--priority-low-bg)", text: "var(--priority-low-text)" },
	none: { bg: "var(--priority-none-bg)", text: "var(--priority-none-text)" },
};

function formatShareDate(unixSeconds: number): string {
	return formatDate(unixSeconds, { month: "short", day: "numeric", year: "numeric" });
}

function ErrorState({ error }: { error: string }) {
	const isExpired = error === "not_found";
	return (
		<div class="p-8 text-center">
			<p class="text-5xl mb-4">
				{isExpired ? (
					<LinkIcon className="mx-auto block h-12 w-12" aria-hidden="true" />
				) : (
					<ExclamationTriangleIcon className="mx-auto block h-12 w-12" aria-hidden="true" />
				)}
			</p>
			<h2 class="section-title mb-2">
				{isExpired ? t("share.error.notFoundTitle") : t("share.error.genericTitle")}
			</h2>
			<p class="text-text-muted">
				{isExpired ? t("share.error.notFoundBody") : t("share.error.genericBody")}
			</p>
			<a href="/" class="text-accent no-underline mt-6 inline-flex items-center gap-1">
				<ArrowLeftIcon className="h-4 w-4" aria-hidden="true" /> {t("share.goHome")}
			</a>
		</div>
	);
}

function IssueHeader({ issue }: { issue: SharedIssue }) {
	const priorityStyle = PRIORITY_COLORS[issue.priority] ?? PRIORITY_COLORS.none;
	return (
		<header class="mb-6">
			<div class="flex items-center gap-2 mb-3 flex-wrap">
				{/* Priority badge */}
				<Badge style={{ background: priorityStyle.bg, color: priorityStyle.text }}>
					{priorityText(issue.priority)}
				</Badge>
				{/* Status badge */}
				{issue.status_name && (
					<Badge class="bg-surface text-text-muted border border-border">{issue.status_name}</Badge>
				)}
				{/* Project */}
				{issue.project_name && (
					<span class="text-xs text-text-muted">
						{issue.project_name}
						{issue.project_key ? ` (${issue.project_key})` : ""}
					</span>
				)}
			</div>
			<h1 class="page-title">{issue.title}</h1>
			<div class="mt-2 text-ui text-text-muted flex gap-4 flex-wrap">
				{issue.assignee_name && <span>{t("share.assignedTo", { name: issue.assignee_name })}</span>}
				<span>{t("share.created", { date: formatShareDate(issue.created_at) })}</span>
			</div>
		</header>
	);
}

function ShareBanner({ expiresAt }: { expiresAt: number }) {
	return (
		<div class="bg-surface border border-border rounded-md py-[0.625rem] px-4 mb-6 flex items-center justify-between flex-wrap gap-2 text-ui text-text-muted">
			<span>{t("share.banner", { date: formatShareDate(expiresAt) })}</span>
			<a
				href="/"
				class="text-accent no-underline font-medium inline-flex min-h-6 items-center gap-1"
			>
				{t("share.signInToCollaborate")} <ArrowRightIcon className="h-4 w-4" aria-hidden="true" />
			</a>
		</div>
	);
}

function ShareBody({ body, emptyText }: { body: string | null; emptyText: string }) {
	const bodyRef = useRef<HTMLDivElement>(null);

	// A language change rewrites callout labels, which replaces everything drawn in here.
	const html = body ? renderMd(body) : "";

	useEffect(() => {
		const container = bodyRef.current;
		if (!container) return;
		void drawBlocks(container);
	}, [html]);

	if (!body) return <p class="text-text-muted italic mb-6">{emptyText}</p>;
	return (
		<div
			ref={bodyRef}
			class="prose mb-6 min-w-0 break-words"
			dangerouslySetInnerHTML={{ __html: html }}
		/>
	);
}

function WikiShare({ page }: { page: SharedWiki }) {
	return (
		<div class="p-8 max-sm:p-4">
			<ShareBanner expiresAt={page.expires_at} />
			<header class="mb-6">
				{page.projectName && <p class="m-0 mb-2 text-xs text-text-muted">{page.projectName}</p>}
				<h1 class="page-title break-words">{page.title}</h1>
				<p class="mt-2 mb-0 text-ui text-text-muted">
					{t("share.updated", { date: formatShareDate(page.updatedAt) })}
				</p>
			</header>
			<ShareBody body={page.body} emptyText={t("share.wikiEmpty")} />
		</div>
	);
}

function CustomFieldsSection({ fields }: { fields: SharedIssue["customFields"] }) {
	if (fields.length === 0) return null;
	return (
		<div class="border-t border-border pt-4">
			<p class="text-xs font-semibold uppercase tracking-[0.06em] text-text-muted mb-3">
				{t("share.fields")}
			</p>
			<dl class="grid grid-cols-[max-content_1fr] gap-[0.4rem_1rem] text-ui">
				{fields.map((f) => (
					<>
						<dt class="text-text-muted font-medium">{f.label}</dt>
						<dd class="m-0">{f.value}</dd>
					</>
				))}
			</dl>
		</div>
	);
}

export default function ShareView() {
	const [issue, setIssue] = useState<SharedIssue | SharedWiki | null>(null);
	const [loading, setLoading] = useState(true);
	const [errorMode, setErrorMode] = useState<string | null>(null);

	useEffect(() => {
		const m = window.location.pathname.match(/^\/share\/([^/]+)$/);
		if (!m) {
			// ErrorState renders its own localized title and body; keeping the state
			// as a mode rather than a translated string lets that follow a language change.
			setErrorMode("invalid");
			setLoading(false);
			return;
		}
		const token = m[1];
		// Public/unauthenticated endpoint - apiFetch's credentials: "include" and
		// missing workspace header are both no-ops here since /api/share is open.
		apiFetch<SharedIssue | SharedWiki>(`/api/share/${token}`)
			.then((data) => {
				setDocumentTitle("share.documentTitle", {
					title: data.title,
					brand: getBrandName(),
				});
				applyShareBrand(data.brand);
				setIssue(data);
				setLoading(false);
			})
			.catch((e) => {
				setErrorMode(String(e.message?.includes("404") ? "not_found" : "error"));
				setLoading(false);
			});
	}, []);

	if (loading) return <Loading class="p-8" />;

	if (errorMode) return <ErrorState error={errorMode} />;

	if (!issue) return null;

	if (issue.kind === "wiki") return <WikiShare page={issue} />;

	return (
		<div class="p-8">
			<ShareBanner expiresAt={issue.expires_at} />

			<IssueHeader issue={issue} />

			<ShareBody body={issue.body} emptyText={t("share.noDescription")} />

			{/* Custom fields */}
			<CustomFieldsSection fields={issue.customFields} />
		</div>
	);
}
