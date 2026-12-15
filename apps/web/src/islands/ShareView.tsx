import { useEffect, useRef, useState } from "preact/hooks";
import { apiFetch } from "../utils/api-client";
import { applyShareBrand, type WorkspaceBrandDto } from "../utils/brand";
import { renderMd, renderMermaidDiagrams } from "../utils/markdown";
import { Badge } from "./ui/Badge";
import { ArrowLeftIcon, ArrowRightIcon, ExclamationTriangleIcon, LinkIcon } from "./ui/icons";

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

const PRIORITY_LABELS: Record<string, string> = {
	urgent: "Urgent",
	high: "High",
	medium: "Medium",
	low: "Low",
	none: "No priority",
};

const PRIORITY_COLORS: Record<string, { bg: string; text: string }> = {
	urgent: { bg: "var(--priority-urgent-bg)", text: "var(--priority-urgent-text)" },
	high: { bg: "var(--priority-high-bg)", text: "var(--priority-high-text)" },
	medium: { bg: "var(--priority-medium-bg)", text: "var(--priority-medium-text)" },
	low: { bg: "var(--priority-low-bg)", text: "var(--priority-low-text)" },
	none: { bg: "var(--priority-none-bg)", text: "var(--priority-none-text)" },
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatDate(unixSeconds: number): string {
	const d = new Date(unixSeconds * 1000);
	return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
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
			<h2 class="mb-2">{isExpired ? "Link not found or expired" : "Something went wrong"}</h2>
			<p class="text-text-muted">
				{isExpired
					? "This share link may have expired (links are valid for 3 days) or the URL is incorrect."
					: "Unable to load the shared issue. Please try again later."}
			</p>
			<a href="/" class="text-accent no-underline mt-6 inline-flex items-center gap-1">
				<ArrowLeftIcon className="h-4 w-4" aria-hidden="true" /> Go to Projektor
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
					{PRIORITY_LABELS[issue.priority] ?? issue.priority}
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
			<h1 class="m-0 text-[1.375rem] font-bold leading-[1.3]">{issue.title}</h1>
			<div class="mt-2 text-[0.8rem] text-text-muted flex gap-4 flex-wrap">
				{issue.assignee_name && <span>Assignee: {issue.assignee_name}</span>}
				<span>Created {formatDate(issue.created_at)}</span>
			</div>
		</header>
	);
}

function ShareBanner({ expiresAt }: { expiresAt: number }) {
	return (
		<div class="bg-surface border border-border rounded-md py-[0.625rem] px-4 mb-6 flex items-center justify-between flex-wrap gap-2 text-[0.8125rem] text-text-muted">
			<span>Shared view · Expires {formatDate(expiresAt)}</span>
			<a href="/" class="text-accent no-underline font-medium inline-flex items-center gap-1">
				Sign in to collaborate <ArrowRightIcon className="h-4 w-4" aria-hidden="true" />
			</a>
		</div>
	);
}

function ShareBody({ body, emptyText }: { body: string | null; emptyText: string }) {
	const bodyRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const container = bodyRef.current;
		if (!container) return;
		void renderMermaidDiagrams(container);
	}, [body]);

	if (!body) return <p class="text-text-muted italic mb-6">{emptyText}</p>;
	return (
		<div
			ref={bodyRef}
			class="prose mb-6 min-w-0 break-words"
			dangerouslySetInnerHTML={{ __html: renderMd(body) }}
		/>
	);
}

function WikiShare({ page }: { page: SharedWiki }) {
	return (
		<div class="p-8 max-sm:p-4">
			<ShareBanner expiresAt={page.expires_at} />
			<header class="mb-6">
				{page.projectName && <p class="m-0 mb-2 text-xs text-text-muted">{page.projectName}</p>}
				<h1 class="m-0 text-[1.375rem] font-bold leading-[1.3] break-words">{page.title}</h1>
				<p class="mt-2 mb-0 text-[0.8rem] text-text-muted">Updated {formatDate(page.updatedAt)}</p>
			</header>
			<ShareBody body={page.body} emptyText="This page is empty." />
		</div>
	);
}

function CustomFieldsSection({ fields }: { fields: SharedIssue["customFields"] }) {
	if (fields.length === 0) return null;
	return (
		<div class="border-t border-border pt-4">
			<p class="text-[0.7rem] font-semibold uppercase tracking-[0.06em] text-text-muted mb-3">
				Fields
			</p>
			<dl class="grid grid-cols-[max-content_1fr] gap-[0.4rem_1rem] text-[0.8125rem]">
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
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		const m = window.location.pathname.match(/^\/share\/([^/]+)$/);
		if (!m) {
			setError("Invalid share link.");
			setLoading(false);
			return;
		}
		const token = m[1];
		// Public/unauthenticated endpoint - apiFetch's credentials: "include" and
		// missing workspace header are both no-ops here since /api/share is open.
		apiFetch<SharedIssue | SharedWiki>(`/api/share/${token}`)
			.then((data) => {
				document.title = `${data.title} — Projektor`;
				applyShareBrand(data.brand);
				setIssue(data);
				setLoading(false);
			})
			.catch((e) => {
				setError(String(e.message?.includes("404") ? "not_found" : "error"));
				setLoading(false);
			});
	}, []);

	if (loading)
		return (
			<p aria-live="polite" class="p-8">
				Loading…
			</p>
		);

	if (error) return <ErrorState error={error} />;

	if (!issue) return null;

	if (issue.kind === "wiki") return <WikiShare page={issue} />;

	return (
		<div class="p-8">
			<ShareBanner expiresAt={issue.expires_at} />

			<IssueHeader issue={issue} />

			<ShareBody body={issue.body} emptyText="No description." />

			{/* Custom fields */}
			<CustomFieldsSection fields={issue.customFields} />
		</div>
	);
}
