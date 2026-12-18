import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { t } from "../i18n";
import { apiFetch } from "../utils/api-client";
import { Rating as FeedbackRating, formatDate, ratingLabel, StatusPill } from "./feedback-format";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { FormError } from "./ui/FormError";
import { Loading } from "./ui/Loading";
import Select from "./ui/Select";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "./ui/Table";

interface Feedback {
	id: string;
	sourceId: string;
	sourceName: string | null;
	rating: number | null;
	ratingScale: string | null;
	body: string | null;
	submitterLabel: string | null;
	sourceUrl: string | null;
	appVersion: string | null;
	status: string;
	linkedIssueId: string | null;
	linkedIssueRef?: string | null;
	createdAt: number;
}

export interface SourceOption {
	id: string;
	name: string;
}

interface Props {
	workspaceSlug?: string;
	projectId: string;
	sourceId?: string;
	sources?: SourceOption[];
	defaultStatus?: string;
	onChanged?: () => void;
}

const STATUS_OPTIONS = [
	{
		value: "",
		get label() {
			return t("common.all");
		},
	},
	{
		value: "new",
		get label() {
			return t("feedback.itemStatus.new");
		},
	},
	{
		value: "reviewed",
		get label() {
			return t("feedback.itemStatus.reviewed");
		},
	},
	{
		value: "actioned",
		get label() {
			return t("feedback.itemStatus.actioned");
		},
	},
	{
		value: "resolved",
		get label() {
			return t("feedback.itemStatus.resolved");
		},
	},
	{
		value: "declined",
		get label() {
			return t("feedback.itemStatus.declined");
		},
	},
];

const META = "text-xs text-text-muted";

function parseContext(
	sourceUrl: string | null
): { url: string; params: [string, string][] } | null {
	if (!sourceUrl) return null;
	try {
		const parsed = new URL(sourceUrl);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
		return { url: sourceUrl, params: Array.from(parsed.searchParams.entries()) };
	} catch {
		return null;
	}
}

function Rating({ row }: Readonly<{ row: Feedback }>) {
	return <FeedbackRating rating={row.rating} scale={row.ratingScale} />;
}

function RowMeta({ row, showSource }: Readonly<{ row: Feedback; showSource: boolean }>) {
	const parts = [
		row.submitterLabel,
		row.appVersion ? `v${row.appVersion.replace(/^v/i, "")}` : null,
		showSource ? row.sourceName : null,
	].filter(Boolean);
	if (parts.length === 0) return null;
	return <div class={`${META} mt-1`}>{parts.join(" · ")}</div>;
}

function FeedbackContext({
	row,
	expanded,
	onToggle,
}: {
	row: Feedback;
	expanded: boolean;
	onToggle: () => void;
}) {
	const context = parseContext(row.sourceUrl);
	if (!context) return null;
	return (
		<div class="mt-1">
			<button
				type="button"
				class="text-xs text-text-muted underline"
				aria-expanded={expanded}
				onClick={onToggle}
			>
				{t("feedback.context.toggle", { count: context.params.length })}
			</button>
			{expanded && (
				<div class="text-xs text-text-muted mt-1 flex flex-col gap-0.5 break-all">
					<a href={context.url} target="_blank" rel="noopener noreferrer" class="underline">
						{context.url}
					</a>
					{context.params.map(([key, value]) => (
						<div key={key}>
							{key}: {value}
						</div>
					))}
				</div>
			)}
		</div>
	);
}

function FeedbackRowActions({
	row,
	onMarkReviewed,
	onConvert,
}: {
	row: Feedback;
	onMarkReviewed: (id: string) => void;
	onConvert: (id: string) => void;
}) {
	return (
		<div class="flex gap-2 flex-wrap items-center">
			{row.status === "new" && (
				<Button type="button" variant="outline" size="sm" onClick={() => onMarkReviewed(row.id)}>
					{t("feedback.actions.markReviewed")}
				</Button>
			)}
			{row.linkedIssueId ? (
				<a
					href={`/issues/view?id=${encodeURIComponent(row.linkedIssueId)}`}
					class="text-ui text-accent underline"
				>
					{row.linkedIssueRef
						? t("feedback.actions.issueRef", { ref: row.linkedIssueRef })
						: t("feedback.actions.viewIssue")}
				</a>
			) : (
				<Button type="button" variant="outline" size="sm" onClick={() => onConvert(row.id)}>
					{t("feedback.actions.convertToIssue")}
				</Button>
			)}
		</div>
	);
}

interface RowsProps {
	rows: Feedback[];
	showSource: boolean;
	selected: Set<string>;
	expanded: Set<string>;
	onToggleRow: (id: string) => void;
	onToggleExpanded: (id: string) => void;
	onMarkReviewed: (id: string) => void;
	onConvert: (id: string) => void;
}

function rowLabel(r: Feedback): string {
	const text = r.body ? `"${r.body.slice(0, 40)}"` : ratingLabel(r.rating, r.ratingScale);
	return t("feedback.row.selectLabel", { text, date: formatDate(r.createdAt) });
}

function FeedbackMobileCards({
	rows,
	showSource,
	selected,
	expanded,
	onToggleRow,
	onToggleExpanded,
	onMarkReviewed,
	onConvert,
}: RowsProps) {
	return (
		<div class="hidden max-sm:flex max-sm:flex-col max-sm:gap-3">
			{rows.map((r) => (
				<div key={r.id} class="py-3 px-4 border border-border rounded-md bg-surface">
					<div class="flex items-start gap-2 mb-2">
						<input
							type="checkbox"
							aria-label={rowLabel(r)}
							checked={selected.has(r.id)}
							onChange={() => onToggleRow(r.id)}
							class="mt-1 w-5 h-5"
						/>
						<div class="flex-1 min-w-0">
							<div class="flex justify-between items-center gap-2 mb-1">
								<span class="text-sm">
									<Rating row={r} />
								</span>
								<StatusPill status={r.status} />
							</div>
							<div class="text-sm text-text-base break-words">{r.body ?? "—"}</div>
							<RowMeta row={r} showSource={showSource} />
							<div class={`${META} mt-1`}>{formatDate(r.createdAt)}</div>
							<FeedbackContext
								row={r}
								expanded={expanded.has(r.id)}
								onToggle={() => onToggleExpanded(r.id)}
							/>
						</div>
					</div>
					<FeedbackRowActions row={r} onMarkReviewed={onMarkReviewed} onConvert={onConvert} />
				</div>
			))}
		</div>
	);
}

function FeedbackTable({
	rows,
	showSource,
	selected,
	expanded,
	onToggleSelectAll,
	onToggleRow,
	onToggleExpanded,
	onMarkReviewed,
	onConvert,
}: RowsProps & { onToggleSelectAll: () => void }) {
	return (
		<div class="overflow-x-auto max-sm:hidden">
			<Table>
				<TableHead>
					<TableRow>
						<TableHeaderCell>
							<input
								type="checkbox"
								aria-label={t("feedback.table.selectAll")}
								checked={rows.length > 0 && selected.size === rows.length}
								onChange={onToggleSelectAll}
							/>
						</TableHeaderCell>
						<TableHeaderCell>{t("feedback.table.rating")}</TableHeaderCell>
						<TableHeaderCell>{t("feedback.title")}</TableHeaderCell>
						<TableHeaderCell>{t("feedback.status")}</TableHeaderCell>
						<TableHeaderCell>{t("feedback.table.received")}</TableHeaderCell>
						<TableHeaderCell>
							<span class="sr-only">{t("common.actions")}</span>
						</TableHeaderCell>
					</TableRow>
				</TableHead>
				<TableBody>
					{rows.map((r) => (
						<TableRow key={r.id}>
							<TableCell class="align-top! text-sm">
								<input
									type="checkbox"
									aria-label={rowLabel(r)}
									checked={selected.has(r.id)}
									onChange={() => onToggleRow(r.id)}
								/>
							</TableCell>
							<TableCell class="align-top! text-sm whitespace-nowrap">
								<Rating row={r} />
							</TableCell>
							<TableCell class="align-top! text-sm text-text-base">
								<div class="break-words">{r.body ?? "—"}</div>
								<RowMeta row={r} showSource={showSource} />
								<FeedbackContext
									row={r}
									expanded={expanded.has(r.id)}
									onToggle={() => onToggleExpanded(r.id)}
								/>
							</TableCell>
							<TableCell class="align-top! text-sm">
								<StatusPill status={r.status} />
							</TableCell>
							<TableCell class="align-top! text-sm text-text-muted whitespace-nowrap">
								{formatDate(r.createdAt)}
							</TableCell>
							<TableCell class="align-top! text-sm">
								<FeedbackRowActions row={r} onMarkReviewed={onMarkReviewed} onConvert={onConvert} />
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}

function useFeedbackRows(
	workspaceSlug: string | undefined,
	projectId: string,
	sourceId: string,
	status: string
) {
	const [rows, setRows] = useState<Feedback[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const requestRef = useRef(0);

	const fetchRows = useCallback(async () => {
		if (!projectId) return;
		const ticket = ++requestRef.current;
		setLoading(true);
		setError(null);
		try {
			const params = new URLSearchParams();
			if (sourceId) params.set("sourceId", sourceId);
			if (status) params.set("status", status);
			const qs = params.toString();
			const data = await apiFetch<Feedback[]>(
				`/api/projects/${projectId}/feedback${qs ? `?${qs}` : ""}`,
				{ workspaceSlug }
			);
			if (ticket === requestRef.current) setRows(Array.isArray(data) ? data : []);
		} catch (e) {
			if (ticket === requestRef.current) setError(String(e));
		} finally {
			if (ticket === requestRef.current) setLoading(false);
		}
	}, [projectId, sourceId, status, workspaceSlug]);

	useEffect(() => {
		fetchRows();
	}, [fetchRows]);

	return { rows, loading, error, setError, fetchRows };
}

function useFeedbackActions(
	workspaceSlug: string | undefined,
	projectId: string,
	setError: (e: string | null) => void,
	refresh: () => Promise<void>,
	setSelected: (s: Set<string>) => void
) {
	async function act(fn: () => Promise<unknown>, clearSelection = false) {
		try {
			await fn();
			if (clearSelection) setSelected(new Set());
			await refresh();
		} catch (e) {
			setError(String(e));
		}
	}

	const base = `/api/projects/${projectId}/feedback`;
	return {
		convert: (id: string) =>
			act(() => apiFetch(`${base}/${id}/convert-to-issue`, { method: "POST", workspaceSlug })),
		markReviewed: (id: string) =>
			act(() =>
				apiFetch(`${base}/${id}`, { method: "PATCH", body: { status: "reviewed" }, workspaceSlug })
			),
		bulkMarkReviewed: (selected: Set<string>) =>
			act(
				() =>
					apiFetch(`${base}/bulk-mark-reviewed`, {
						method: "POST",
						body: { feedbackIds: Array.from(selected) },
						workspaceSlug,
					}),
				true
			),
		bulkConvertToIssue: (selected: Set<string>) =>
			act(
				() =>
					apiFetch(`${base}/bulk-convert-to-issue`, {
						method: "POST",
						body: { feedbackIds: Array.from(selected) },
						workspaceSlug,
					}),
				true
			),
	};
}

function useToggleSet() {
	const [set, setSet] = useState<Set<string>>(new Set());
	function toggle(id: string) {
		setSet((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	}
	return [set, toggle, setSet] as const;
}

function EmptyFeedback({ status }: Readonly<{ status: string }>) {
	if (status === "new") {
		return (
			<EmptyState
				class="bg-surface rounded-lg border border-border"
				title={t("feedback.empty.noNew")}
				description={t("feedback.empty.noNewDescription")}
			/>
		);
	}
	return (
		<EmptyState
			class="bg-surface rounded-lg border border-border"
			title={t("feedback.empty.noFeedback")}
			description={t("feedback.empty.noFeedbackDescription")}
		/>
	);
}

export default function FeedbackList({
	workspaceSlug,
	projectId,
	sourceId: scopedSourceId,
	sources,
	defaultStatus = "",
	onChanged,
}: Props) {
	const inbox = !scopedSourceId;
	const [status, setStatus] = useState(defaultStatus);
	const [sourceFilter, setSourceFilter] = useState("");
	const sourceId = scopedSourceId ?? sourceFilter;
	const { rows, loading, error, setError, fetchRows } = useFeedbackRows(
		workspaceSlug,
		projectId,
		sourceId,
		status
	);
	const [selected, toggleRow, setSelected] = useToggleSet();
	const [expanded, toggleExpanded] = useToggleSet();
	const refresh = useCallback(async () => {
		await fetchRows();
		onChanged?.();
	}, [fetchRows, onChanged]);
	const { convert, markReviewed, bulkMarkReviewed, bulkConvertToIssue } = useFeedbackActions(
		workspaceSlug,
		projectId,
		setError,
		refresh,
		setSelected
	);

	function toggleSelectAll() {
		setSelected((prev) => (prev.size === rows.length ? new Set() : new Set(rows.map((r) => r.id))));
	}

	const showSourceFilter = inbox && (sources?.length ?? 0) > 1;

	return (
		<section>
			<div class="flex flex-wrap gap-4 items-end mb-4">
				<div class="flex flex-col gap-1">
					<span class="text-ui font-semibold text-text-muted">{t("feedback.status")}</span>
					<Select
						ariaLabel={t("feedback.status")}
						value={status}
						onChange={(v) => {
							setStatus(v);
							setSelected(new Set());
						}}
						options={STATUS_OPTIONS}
					/>
				</div>
				{showSourceFilter && (
					<div class="flex flex-col gap-1">
						<span class="text-ui font-semibold text-text-muted">{t("feedback.filter.source")}</span>
						<Select
							ariaLabel={t("feedback.filter.source")}
							value={sourceFilter}
							onChange={(v) => {
								setSourceFilter(v);
								setSelected(new Set());
							}}
							options={[
								{ value: "", label: t("feedback.filter.allSources") },
								...(sources ?? []).map((s) => ({ value: s.id, label: s.name })),
							]}
						/>
					</div>
				)}
			</div>

			{error && <FormError>{error}</FormError>}
			{selected.size > 0 && (
				<div class="flex flex-wrap gap-2 items-center mb-3 p-2 bg-surface border border-border rounded-sm">
					<span class="text-ui text-text-muted">
						{t("feedback.bulk.selected", { count: selected.size })}
					</span>
					<Button type="button" variant="outline" onClick={() => bulkMarkReviewed(selected)}>
						{t("feedback.actions.markAllReviewed")}
					</Button>
					<Button type="button" variant="outline" onClick={() => bulkConvertToIssue(selected)}>
						{t("feedback.actions.convertAllToIssue")}
					</Button>
				</div>
			)}
			{loading ? (
				<Loading text={t("feedback.loading")} />
			) : rows.length === 0 ? (
				<EmptyFeedback status={status} />
			) : (
				<>
					<FeedbackTable
						rows={rows}
						showSource={inbox}
						selected={selected}
						expanded={expanded}
						onToggleSelectAll={toggleSelectAll}
						onToggleRow={toggleRow}
						onToggleExpanded={toggleExpanded}
						onMarkReviewed={markReviewed}
						onConvert={convert}
					/>
					<FeedbackMobileCards
						rows={rows}
						showSource={inbox}
						selected={selected}
						expanded={expanded}
						onToggleRow={toggleRow}
						onToggleExpanded={toggleExpanded}
						onMarkReviewed={markReviewed}
						onConvert={convert}
					/>
				</>
			)}
		</section>
	);
}
