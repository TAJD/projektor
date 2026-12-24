import { type MessageKey, t } from "../../i18n";
import { formatIssueRef } from "../../lib/issue-ref";
import { issueUrl } from "../../utils/issue-url";
import { Badge } from "../ui/Badge";
import { EmptyState } from "../ui/EmptyState";
import { FormError } from "../ui/FormError";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "../ui/Table";
import type { SearchResult } from "./useIssueSearch";

const PRIORITY_KEYS: Record<string, MessageKey> = {
	urgent: "shared.priorityOption.urgent",
	high: "shared.priorityOption.high",
	medium: "shared.priorityOption.medium",
	low: "shared.priorityOption.low",
};

function priorityBadge(r: SearchResult) {
	const key = PRIORITY_KEYS[r.priority];
	return (
		<Badge
			class="font-semibold capitalize"
			style={{
				background: `var(--priority-${r.priority}-bg, var(--priority-low-bg))`,
				color: `var(--priority-${r.priority}-text, var(--text-muted))`,
			}}
		>
			{r.priority === "none" ? "–" : key ? t(key) : r.priority}
		</Badge>
	);
}

function statusBadge(r: SearchResult) {
	return <span class="font-medium text-sm text-text-muted">{r.status.replace(/_/g, " ")}</span>;
}

function SearchResultsTable({ results }: { results: SearchResult[] }) {
	return (
		<div class="overflow-x-auto max-sm:hidden">
			<Table>
				<TableHead>
					<TableRow class="bg-surface">
						<TableHeaderCell>#</TableHeaderCell>
						<TableHeaderCell class="w-full">{t("issues.field.title")}</TableHeaderCell>
						<TableHeaderCell>{t("issues.field.priority")}</TableHeaderCell>
						<TableHeaderCell>{t("issues.field.status")}</TableHeaderCell>
					</TableRow>
				</TableHead>
				<TableBody>
					{results.map((r) => (
						<TableRow key={r.id} class="border-b border-border">
							<TableCell class="whitespace-nowrap">
								<span class="text-text-muted font-mono text-ui">
									{formatIssueRef(r.project_key, r.number)}
								</span>
							</TableCell>
							<TableCell class="text-text-base">
								<a
									href={issueUrl(r.project_key, r.number, r.title, r.id)}
									class="text-text-base no-underline hover:underline focus:underline"
								>
									{r.title}
								</a>
							</TableCell>
							<TableCell class="whitespace-nowrap">{priorityBadge(r)}</TableCell>
							<TableCell class="whitespace-nowrap">{statusBadge(r)}</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}

function SearchResultsMobileCards({ results }: { results: SearchResult[] }) {
	return (
		<div class="hidden max-sm:flex max-sm:flex-col max-sm:gap-3">
			{results.map((r) => (
				<div key={r.id} class="py-3 px-4 border border-border rounded-md bg-surface">
					<span class="inline-block font-mono text-ui text-text-muted mb-1">
						{formatIssueRef(r.project_key, r.number)}
					</span>
					<a href={issueUrl(r.project_key, r.number, r.title, r.id)} class="no-underline">
						<div class="text-sm text-text-base font-medium mb-2">{r.title}</div>
					</a>
					<div class="flex gap-[0.375rem] flex-wrap items-center">
						{priorityBadge(r)}
						{statusBadge(r)}
					</div>
				</div>
			))}
		</div>
	);
}

export default function SearchResultsSection({
	searchLoading,
	searchResults,
	searchError,
	searchQuery,
}: {
	searchLoading: boolean;
	searchResults: SearchResult[] | null;
	searchError?: string | null;
	searchQuery: string;
}) {
	if (searchLoading) {
		return (
			<p aria-live="polite" class="text-text-muted">
				{t("issues.search.searching")}
			</p>
		);
	}
	if (searchError) {
		return <FormError>{t("issues.search.failed")}</FormError>;
	}
	if (searchResults === null) return null;
	if (searchResults.length === 0) {
		return (
			<EmptyState compact title={t("issues.search.noResults", { query: searchQuery.trim() })} />
		);
	}
	return (
		<>
			<SearchResultsTable results={searchResults} />
			<SearchResultsMobileCards results={searchResults} />
		</>
	);
}
