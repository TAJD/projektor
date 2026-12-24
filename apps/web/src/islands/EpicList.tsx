import { useCallback, useEffect, useState } from "preact/hooks";
import { messageRef, renderUiError, t, type UiError } from "../i18n";
import {
	ensureProjectResolved,
	projectsList,
	resolvedProjectError,
	resolvedProjectId,
	useProjectPickerRedirect,
} from "../lib/project-context";
import { statusDisplayName } from "../lib/status";
import { apiFetch } from "../utils/api-client";
import { issueUrl } from "../utils/issue-url";
import { PRIORITY_OPTIONS } from "../utils/issue-utils";
import { fetchAllIssues } from "../utils/paginate";
import {
	CATEGORY_COLORS,
	type Issue,
	type ProjectLookup as ProjectMeta,
	type SortKey,
	sortIssues,
	type TaskStatus,
} from "./board-utils";
import { applyDateRangeParams } from "./IssueList-helpers";
import type { DateField } from "./issue-list/FiltersPopover";
import FiltersPopover from "./issue-list/FiltersPopover";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { Card } from "./ui/Card";
import { Dialog } from "./ui/Dialog";
import { EmptyState } from "./ui/EmptyState";
import { Field } from "./ui/Field";
import { FormError } from "./ui/FormError";
import { Input } from "./ui/Input";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon } from "./ui/icons";
import { Loading } from "./ui/Loading";
import Select from "./ui/Select";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "./ui/Table";

interface Props {
	workspaceSlug?: string;
}

type EpicRollup = { done: number; remaining: number; total: number };

// PROJ-441: rollup is attached server-side per item when includeRollups=1 is passed —
// see the /api/issues fetch in useEpicsData below.
type EpicItem = Issue & { rollup?: EpicRollup };

const PRIORITY_LABEL: Record<string, string> = {
	get urgent() {
		return t("shared.priority.urgent");
	},
	get high() {
		return t("shared.priority.high");
	},
	get medium() {
		return t("shared.priority.medium");
	},
	get low() {
		return t("shared.priority.low");
	},
	get none() {
		return t("shared.priority.none");
	},
};

function parseDateField(v: string | null): DateField {
	return v === "completed" || v === "updated" ? v : "";
}

function parseUrlFilters(params: URLSearchParams): {
	statuses: string[];
	priorities: string[];
	dateField: DateField;
	dateFrom: string;
	dateTo: string;
} {
	const s = params.get("status");
	const p = params.get("priority");
	return {
		statuses: s ? s.split(",").filter(Boolean) : [],
		priorities: p ? p.split(",").filter(Boolean) : [],
		dateField: parseDateField(params.get("dateField")),
		dateFrom: params.get("dateFrom") ?? "",
		dateTo: params.get("dateTo") ?? "",
	};
}

function defaultCreateProjectId(
	projectId: string | null,
	projects: readonly ProjectMeta[]
): string {
	if (projectId) return projects.find((p) => p.id === projectId)?.id ?? projects[0]?.id ?? "";
	return projects[0]?.id ?? "";
}

function computeFilteredEpics(
	epics: readonly Issue[],
	filterStatuses: readonly string[],
	filterPriorities: readonly string[]
): Issue[] {
	return epics.filter((ep) => {
		if (filterStatuses.length > 0 && (!ep.status_id || !filterStatuses.includes(ep.status_id)))
			return false;
		if (filterPriorities.length > 0 && !filterPriorities.includes(ep.priority)) return false;
		return true;
	});
}

function computeDerivedStatuses(epics: readonly Issue[]): TaskStatus[] {
	const derived: TaskStatus[] = [];
	const seen = new Set<string>();
	for (const ep of epics) {
		if (ep.status_id && !seen.has(ep.status_id)) {
			seen.add(ep.status_id);
			derived.push({
				id: ep.status_id,
				key: ep.status_key ?? ep.status_id,
				name: ep.status_name ?? ep.status_key ?? ep.status_id,
				category: ep.status_category ?? "",
				color: null,
			});
		}
	}
	return derived;
}

function sortIndicator(key: SortKey, sortBy: SortKey, sortDir: "asc" | "desc") {
	if (sortBy !== key) return null;
	return (
		<span class="ml-1 inline-flex opacity-60">
			{sortDir === "asc" ? (
				<ArrowUpIcon className="h-3.5 w-3.5" aria-hidden="true" />
			) : (
				<ArrowDownIcon className="h-3.5 w-3.5" aria-hidden="true" />
			)}
		</span>
	);
}

interface EpicListHeaderProps {
	derivedStatuses: TaskStatus[];
	filterStatuses: string[];
	setFilterStatuses: (v: string[] | ((prev: string[]) => string[])) => void;
	filterPriorities: string[];
	setFilterPriorities: (v: string[] | ((prev: string[]) => string[])) => void;
	filterDateField: DateField;
	setFilterDateField: (v: DateField | ((prev: DateField) => DateField)) => void;
	filterDateFrom: string;
	setFilterDateFrom: (v: string | ((prev: string) => string)) => void;
	filterDateTo: string;
	setFilterDateTo: (v: string | ((prev: string) => string)) => void;
	epicTypeId: string | null;
	onOpenCreate: () => void;
}

function EpicListHeader(props: EpicListHeaderProps) {
	return (
		<div class="flex items-center justify-between mb-4 gap-2 flex-wrap">
			<FiltersPopover
				derivedStatuses={props.derivedStatuses}
				filterStatuses={props.filterStatuses}
				setFilterStatuses={props.setFilterStatuses}
				filterPriorities={props.filterPriorities}
				setFilterPriorities={props.setFilterPriorities}
				filterDateField={props.filterDateField}
				setFilterDateField={props.setFilterDateField}
				filterDateFrom={props.filterDateFrom}
				setFilterDateFrom={props.setFilterDateFrom}
				filterDateTo={props.filterDateTo}
				setFilterDateTo={props.setFilterDateTo}
				isSearchActive={false}
			/>
			{props.epicTypeId && (
				<Button variant="primary" onClick={props.onOpenCreate}>
					<PlusIcon className="h-4 w-4" aria-hidden="true" /> {t("planning.epics.new")}
				</Button>
			)}
		</div>
	);
}

function useEpicFilters() {
	const [filterStatuses, setFilterStatuses] = useState<string[]>([]);
	const [filterPriorities, setFilterPriorities] = useState<string[]>([]);
	const [filterDateField, setFilterDateField] = useState<DateField>("");
	const [filterDateFrom, setFilterDateFrom] = useState("");
	const [filterDateTo, setFilterDateTo] = useState("");

	useEffect(() => {
		const params = new URLSearchParams(window.location.search);
		const { statuses, priorities, dateField, dateFrom, dateTo } = parseUrlFilters(params);
		if (statuses.length > 0) setFilterStatuses(statuses);
		if (priorities.length > 0) setFilterPriorities(priorities);
		if (dateField) setFilterDateField(dateField);
		if (dateFrom) setFilterDateFrom(dateFrom);
		if (dateTo) setFilterDateTo(dateTo);
	}, []);

	// Sync filter state to URL without page reload
	useEffect(() => {
		const params = new URLSearchParams(window.location.search);
		if (filterStatuses.length > 0) {
			params.set("status", filterStatuses.join(","));
		} else {
			params.delete("status");
		}
		if (filterPriorities.length > 0) {
			params.set("priority", filterPriorities.join(","));
		} else {
			params.delete("priority");
		}
		if (filterDateField) {
			params.set("dateField", filterDateField);
		} else {
			params.delete("dateField");
		}
		if (filterDateFrom) {
			params.set("dateFrom", filterDateFrom);
		} else {
			params.delete("dateFrom");
		}
		if (filterDateTo) {
			params.set("dateTo", filterDateTo);
		} else {
			params.delete("dateTo");
		}
		history.replaceState(history.state, "", `?${params.toString()}`);
	}, [filterStatuses, filterPriorities, filterDateField, filterDateFrom, filterDateTo]);

	return {
		filterStatuses,
		setFilterStatuses,
		filterPriorities,
		setFilterPriorities,
		filterDateField,
		setFilterDateField,
		filterDateFrom,
		setFilterDateFrom,
		filterDateTo,
		setFilterDateTo,
	};
}

function useProjectSelection(workspaceSlug: string | undefined) {
	const [epicTypeId, setEpicTypeId] = useState<string | null>(null);

	useEffect(() => {
		(async () => {
			try {
				const data = await apiFetch<Array<{ id: string; key: string; name: string }>>(
					"/api/task-types",
					{ workspaceSlug }
				);
				if (Array.isArray(data)) {
					const epic = data.find((t) => t.key === "epic");
					if (epic) setEpicTypeId(epic.id);
				}
			} catch {
				// non-fatal
			}
		})();
	}, [workspaceSlug]);

	useEffect(() => {
		ensureProjectResolved(workspaceSlug);
	}, [workspaceSlug]);

	const projectId = resolvedProjectId();
	const redirecting = useProjectPickerRedirect(projectId);
	return {
		redirecting,
		projectId: projectId ?? null,
		projectIdReady: !!projectId,
		projectError: resolvedProjectError(),
		epicTypeId,
		projects: projectsList.value,
	};
}

interface UseEpicsDataOptions {
	projectId: string | null;
	projectIdReady: boolean;
	epicTypeId: string | null;
	workspaceSlug: string | undefined;
	filterDateField: DateField;
	filterDateFrom: string;
	filterDateTo: string;
}

function useEpicsData({
	projectId,
	projectIdReady,
	epicTypeId,
	workspaceSlug,
	filterDateField,
	filterDateFrom,
	filterDateTo,
}: UseEpicsDataOptions) {
	const [epics, setEpics] = useState<EpicItem[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const fetchEpics = useCallback(async () => {
		if (!epicTypeId) return; // stay loading while task-types resolves
		setLoading(true);
		setError(null);
		try {
			const qs = new URLSearchParams({
				typeId: epicTypeId,
				// PROJ-441: child rollups computed server-side in one grouped query,
				// attached per item — replaces the old per-epic getIssue fan-out.
				includeRollups: "1",
			});
			if (projectId) qs.set("project", projectId);
			applyDateRangeParams(qs, filterDateField, filterDateFrom, filterDateTo);
			setEpics(await fetchAllIssues<EpicItem>(qs, workspaceSlug));
		} catch (e) {
			setError(String(e));
		} finally {
			setLoading(false);
		}
	}, [projectId, epicTypeId, workspaceSlug, filterDateField, filterDateFrom, filterDateTo]);

	useEffect(() => {
		if (projectIdReady) fetchEpics();
	}, [fetchEpics, projectIdReady]);

	return { epics, loading, error, fetchEpics };
}

function useCreateEpicForm(
	workspaceSlug: string | undefined,
	projectId: string | null,
	projects: readonly ProjectMeta[],
	epicTypeId: string | null,
	fetchEpics: () => Promise<void>
) {
	const [showCreate, setShowCreate] = useState(false);
	const [createTitle, setCreateTitle] = useState("");
	const [createProjectId, setCreateProjectId] = useState("");
	const [createPriority, setCreatePriority] = useState("medium");
	const [submitting, setSubmitting] = useState(false);
	const [createError, setCreateError] = useState<UiError | null>(null);

	function openCreate() {
		setCreateProjectId(defaultCreateProjectId(projectId, projects));
		setCreateTitle("");
		setCreatePriority("medium");
		setCreateError(null);
		setShowCreate(true);
	}

	async function submitCreate(e: Event) {
		e.preventDefault();
		if (!createTitle.trim() || !createProjectId || !epicTypeId) return;
		setSubmitting(true);
		setCreateError(null);
		try {
			await apiFetch("/api/issues", {
				method: "POST",
				workspaceSlug,
				body: {
					projectId: createProjectId,
					title: createTitle.trim(),
					priority: createPriority,
					typeId: epicTypeId,
				},
			});
			setShowCreate(false);
			await fetchEpics();
		} catch (e) {
			setCreateError(messageRef("planning.epics.createFailed", { error: String(e) }));
		} finally {
			setSubmitting(false);
		}
	}

	return {
		showCreate,
		setShowCreate,
		createTitle,
		setCreateTitle,
		createProjectId,
		setCreateProjectId,
		createPriority,
		setCreatePriority,
		submitting,
		createError,
		openCreate,
		submitCreate,
	};
}

export default function EpicList({ workspaceSlug }: Props) {
	const {
		filterStatuses,
		setFilterStatuses,
		filterPriorities,
		setFilterPriorities,
		filterDateField,
		setFilterDateField,
		filterDateFrom,
		setFilterDateFrom,
		filterDateTo,
		setFilterDateTo,
	} = useEpicFilters();

	const { redirecting, projectId, projectIdReady, projectError, epicTypeId, projects } =
		useProjectSelection(workspaceSlug);

	const [sortBy, setSortBy] = useState<SortKey>("created_at");
	const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

	const { epics, loading, error, fetchEpics } = useEpicsData({
		projectId,
		projectIdReady,
		epicTypeId,
		workspaceSlug,
		filterDateField,
		filterDateFrom,
		filterDateTo,
	});

	const {
		showCreate,
		setShowCreate,
		createTitle,
		setCreateTitle,
		createProjectId,
		setCreateProjectId,
		createPriority,
		setCreatePriority,
		submitting,
		createError,
		openCreate,
		submitCreate,
	} = useCreateEpicForm(workspaceSlug, projectId, projects, epicTypeId, fetchEpics);

	function toggleSort(key: SortKey) {
		if (sortBy === key) {
			setSortDir((d) => (d === "asc" ? "desc" : "asc"));
		} else {
			setSortBy(key);
			setSortDir("asc");
		}
	}

	const filteredEpics = computeFilteredEpics(epics, filterStatuses, filterPriorities);
	const derivedStatuses = computeDerivedStatuses(epics);

	if (redirecting) return null;
	if (projectError) return <FormError>{renderUiError(projectError)}</FormError>;
	if (!projectIdReady || loading) return <Loading />;
	if (error) return <FormError>{renderUiError(error)}</FormError>;

	return (
		<div>
			<EpicListHeader
				derivedStatuses={derivedStatuses}
				filterStatuses={filterStatuses}
				setFilterStatuses={setFilterStatuses}
				filterPriorities={filterPriorities}
				setFilterPriorities={setFilterPriorities}
				filterDateField={filterDateField}
				setFilterDateField={setFilterDateField}
				filterDateFrom={filterDateFrom}
				setFilterDateFrom={setFilterDateFrom}
				filterDateTo={filterDateTo}
				setFilterDateTo={setFilterDateTo}
				epicTypeId={epicTypeId}
				onOpenCreate={openCreate}
			/>

			<EpicsTable
				epics={epics}
				filteredEpics={filteredEpics}
				sortBy={sortBy}
				sortDir={sortDir}
				toggleSort={toggleSort}
			/>

			<CreateEpicModal
				showCreate={showCreate}
				setShowCreate={setShowCreate}
				createTitle={createTitle}
				setCreateTitle={setCreateTitle}
				createProjectId={createProjectId}
				setCreateProjectId={setCreateProjectId}
				createPriority={createPriority}
				setCreatePriority={setCreatePriority}
				submitting={submitting}
				createError={createError}
				projects={projects}
				submitCreate={submitCreate}
			/>
		</div>
	);
}

interface EpicsTableProps {
	epics: EpicItem[];
	filteredEpics: EpicItem[];
	sortBy: SortKey;
	sortDir: "asc" | "desc";
	toggleSort: (key: SortKey) => void;
}

function EpicsTable({ epics, filteredEpics, sortBy, sortDir, toggleSort }: EpicsTableProps) {
	if (epics.length === 0) {
		return (
			<EmptyState
				title={t("planning.epics.empty")}
				description={t("planning.epics.emptyDescription")}
			/>
		);
	}
	if (filteredEpics.length === 0) {
		return <EmptyState title={t("planning.epics.emptyFiltered")} />;
	}
	// sortIssues' signature is Issue[] => Issue[]; the sort is a pure reorder, so the
	// rollup field carried by EpicItem survives — safe to cast back.
	const sorted = sortIssues(filteredEpics, sortBy, sortDir) as EpicItem[];
	return (
		<>
			<div class="overflow-x-auto max-sm:hidden">
				<Table aria-label={t("pages.epics.heading")}>
					<TableHead>
						<TableRow>
							<TableHeaderCell>{t("planning.epics.field.title")}</TableHeaderCell>
							<TableHeaderCell>{t("planning.epics.field.status")}</TableHeaderCell>
							<TableHeaderCell
								class="cursor-pointer select-none hover:text-text-base"
								onClick={() => toggleSort("priority")}
							>
								{t("planning.epics.field.priority")}
								{sortIndicator("priority", sortBy, sortDir)}
							</TableHeaderCell>
							<TableHeaderCell>{t("planning.epics.field.children")}</TableHeaderCell>
						</TableRow>
					</TableHead>
					<TableBody>
						{sorted.map((ep) => (
							<EpicRow key={ep.id} ep={ep} rollup={ep.rollup} />
						))}
					</TableBody>
				</Table>
			</div>
			<div class="hidden max-sm:flex max-sm:flex-col max-sm:gap-3">
				{sorted.map((ep) => (
					<EpicMobileCard key={ep.id} ep={ep} rollup={ep.rollup} />
				))}
			</div>
		</>
	);
}

function EpicMobileCard({ ep, rollup }: EpicRowProps) {
	const statusColor = CATEGORY_COLORS[ep.status_category ?? ""] ?? "var(--text-muted)";
	return (
		<Card>
			<a
				href={issueUrl(ep.project_key, ep.number, ep.title, ep.id)}
				class="text-text-base no-underline font-medium hover:underline"
			>
				{ep.title}
			</a>
			<div class="flex justify-between items-center gap-2">
				<span class="font-medium text-ui" style={{ color: statusColor }}>
					{statusDisplayName(ep.status_name, ep.status_key)}
				</span>
				<span class="text-xs font-medium">{PRIORITY_LABEL[ep.priority] ?? ep.priority}</span>
			</div>
			<div class="text-xs text-text-muted">
				{!rollup || rollup.total === 0
					? "—"
					: t("planning.epics.rollup", {
							done: rollup.done,
							remaining: rollup.remaining,
						})}
			</div>
		</Card>
	);
}

interface EpicRowProps {
	ep: Issue;
	rollup: EpicRollup | undefined;
}

function EpicRow({ ep, rollup }: EpicRowProps) {
	const statusColor = CATEGORY_COLORS[ep.status_category ?? ""] ?? "var(--text-muted)";
	return (
		<TableRow class="group">
			<TableCell class="py-[0.625rem] group-hover:bg-surface">
				<a
					href={issueUrl(ep.project_key, ep.number, ep.title, ep.id)}
					class="text-text-base no-underline font-medium hover:underline"
				>
					{ep.title}
				</a>
			</TableCell>
			<TableCell class="py-[0.625rem] group-hover:bg-surface">
				<span class="font-medium text-ui" style={{ color: statusColor }}>
					{statusDisplayName(ep.status_name, ep.status_key)}
				</span>
			</TableCell>
			<TableCell class="py-[0.625rem] group-hover:bg-surface">
				<Badge class="font-medium">{PRIORITY_LABEL[ep.priority] ?? ep.priority}</Badge>
			</TableCell>
			<TableCell class="py-[0.625rem] group-hover:bg-surface">
				{!rollup || rollup.total === 0 ? (
					<span class="font-mono text-xs text-text-muted">—</span>
				) : (
					<span class="text-xs text-text-muted">
						{t("planning.epics.rollup", {
							done: rollup.done,
							remaining: rollup.remaining,
						})}
					</span>
				)}
			</TableCell>
		</TableRow>
	);
}

interface CreateEpicModalProps {
	showCreate: boolean;
	setShowCreate: (v: boolean) => void;
	createTitle: string;
	setCreateTitle: (v: string) => void;
	createProjectId: string;
	setCreateProjectId: (v: string) => void;
	createPriority: string;
	setCreatePriority: (v: string) => void;
	submitting: boolean;
	createError: UiError | null;
	projects: ProjectMeta[];
	submitCreate: (e: Event) => void;
}

function CreateEpicModal({
	showCreate,
	setShowCreate,
	createTitle,
	setCreateTitle,
	createProjectId,
	setCreateProjectId,
	createPriority,
	setCreatePriority,
	submitting,
	createError,
	projects,
	submitCreate,
}: CreateEpicModalProps) {
	const close = useCallback(() => setShowCreate(false), [setShowCreate]);
	return (
		<Dialog open={showCreate} onClose={close} ariaLabel={t("planning.epics.createDialogLabel")}>
			<h2 class="section-title mb-5">{t("planning.epics.new")}</h2>

			{createError && <FormError class="mb-3">{renderUiError(createError)}</FormError>}

			<form onSubmit={submitCreate}>
				<Field
					label={t("planning.epics.field.title")}
					htmlFor="create-epic-title"
					required
					class="mb-[0.875rem]"
				>
					<Input
						id="create-epic-title"
						type="text"
						value={createTitle}
						onInput={(e) => setCreateTitle((e.target as HTMLInputElement).value)}
						placeholder={t("planning.epics.titlePlaceholder")}
						required
						autoFocus
					/>
				</Field>

				<div class="flex gap-3 mb-5 flex-wrap items-end">
					{projects.length > 1 && (
						<Field label={t("planning.epics.field.project")}>
							<Select
								ariaLabel={t("planning.epics.selectProject")}
								value={createProjectId}
								onChange={setCreateProjectId}
								options={projects.map((p) => ({ value: p.id, label: p.name }))}
							/>
						</Field>
					)}

					<Field label={t("planning.epics.field.priority")}>
						<Select
							ariaLabel={t("planning.epics.selectPriority")}
							value={createPriority}
							onChange={setCreatePriority}
							capitalize
							options={PRIORITY_OPTIONS}
							buttonStyle={{
								background: `var(--priority-${createPriority}-bg, var(--priority-low-bg))`,
								color: `var(--priority-${createPriority}-text, var(--text-muted))`,
								fontWeight: 500,
								borderColor: "transparent",
							}}
						/>
					</Field>
				</div>

				<div class="flex gap-2">
					<Button
						type="submit"
						variant="primary"
						disabled={submitting || !createTitle.trim() || !createProjectId}
					>
						{submitting ? t("planning.epics.creating") : t("planning.epics.createSubmit")}
					</Button>
					<Button variant="outline" onClick={() => setShowCreate(false)}>
						{t("common.cancel")}
					</Button>
				</div>
			</form>
		</Dialog>
	);
}
