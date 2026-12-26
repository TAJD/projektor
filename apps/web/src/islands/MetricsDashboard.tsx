import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import type uPlot from "uplot";
import { formatNumber, formattingLocale, renderUiError, t } from "../i18n";
import { formatDate } from "../lib/date";
import {
	ensureProjectResolved,
	resolvedProjectError,
	resolvedProjectId,
	useProjectPickerRedirect,
} from "../lib/project-context";
import { apiFetch } from "../utils/api-client";
import CodeHeatmap from "./charts/CodeHeatmap";
import UplotChart, { createTooltipPlugin } from "./charts/UplotChart";
import { MetricHelp, SectionHeading } from "./MetricHelp";
import { METRIC_DEFINITIONS, type MetricId } from "./metric-definitions";
import {
	CfdChart,
	EmptyChartState,
	formatFullDate,
	formatShortDate,
	readChartSeqColors,
	readThemeColor,
	ThroughputChart,
	tickIndices,
} from "./metrics/flow-charts";
import { Field } from "./ui/Field";
import { FormError } from "./ui/FormError";
import { Input } from "./ui/Input";
import { ChevronRightIcon } from "./ui/icons";
import { Loading } from "./ui/Loading";
import { PageHeader } from "./ui/PageHeader";
import Select, { type SelectOption } from "./ui/Select";

interface Distribution {
	count: number;
	avg: number | null;
	p50: number | null;
	p90: number | null;
}

interface FlowMetrics {
	leadTime: Distribution;
	cycleTime: Distribution;
	wipOverTime: Array<{ date: string; count: number }>;
	throughputOverTime: Array<{ bucketStart: string; count: number }>;
	// PROJ-331: bug share of completed throughput — a rising trend signals the factory
	// shipping more defects, not just more work.
	bugShareOverTime: Array<{
		bucketStart: string;
		total: number;
		bugCount: number;
		bugSharePercent: number | null;
	}>;
	// PROJ-341: whether a "bug"-keyed task type exists in the workspace at all —
	// distinguishes "tracked, 0 bugs" from "not tracked, no matching type".
	bugTypeTracked: boolean;
	// PROJ-328: collaboration-shape metrics — human attention, not agent-vs-human split.
	reviewLatency: Distribution;
	reviewLatencyOverTime: Array<{ bucketStart: string; p50: number | null }>;
	humanInterventions: Distribution;
	autonomyRatio: Distribution;
	// PROJ-329: cumulative flow diagram + time-in-state breakdown.
	cfdOverTime: Array<{
		bucketStart: string;
		backlogTodo: number;
		inProgress: number;
		inReview: number;
		done: number;
	}>;
	timeInProgress: Distribution;
	// PROJ-330: arrival vs completion, flow efficiency, aging-WIP scatter.
	arrivalVsCompletionOverTime: Array<{
		bucketStart: string;
		created: number;
		completed: number;
		net: number;
	}>;
	flowEfficiency: Distribution;
	agingWip: Array<{ id: string; status: "in_progress" | "in_review"; ageSeconds: number }>;
	// PROJ-334: factory health — fault signals for the machinery itself, for the
	// selected window.
	factoryHealth: {
		leaseExpiries: number;
		abandonedClaims: number;
		gateRejections: number;
		// PROJ-342: claims denied for hitting the project's agent WIP cap.
		wipCapPressure: number;
	};
}

interface Props {
	workspaceSlug?: string;
}

type Granularity = "day" | "week";

interface RangeState {
	since: string; // yyyy-mm-dd
	until: string; // yyyy-mm-dd
	granularity: Granularity;
}

const GRANULARITY_OPTIONS: SelectOption[] = [
	{
		value: "week",
		get label() {
			return t("planning.metrics.granularity.weekly");
		},
	},
	{
		value: "day",
		get label() {
			return t("planning.metrics.granularity.daily");
		},
	},
];

function mondayOfWeek(d: Date): Date {
	const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
	const daysSinceMonday = (monday.getUTCDay() + 6) % 7;
	monday.setUTCDate(monday.getUTCDate() - daysSinceMonday);
	return monday;
}

function toDateStr(d: Date): string {
	return d.toISOString().slice(0, 10);
}

// Default view = the current ISO week plus the preceding 5 weeks (6 weeks total), weekly (PROJ-326).
function defaultRange(): RangeState {
	const today = new Date();
	const monday = mondayOfWeek(today);
	monday.setUTCDate(monday.getUTCDate() - 5 * 7);
	return { since: toDateStr(monday), until: toDateStr(today), granularity: "week" };
}

function parseGranularity(v: string | null): Granularity {
	return v === "day" ? "day" : "week";
}

function dateStrToEpochStart(s: string): number {
	return Math.floor(Date.parse(`${s}T00:00:00Z`) / 1000);
}

function dateStrToEpochEnd(s: string): number {
	return dateStrToEpochStart(s) + 86399;
}

/** Reads since/until/granularity from the URL on mount, then keeps the URL in sync (PROJ-326). */
function useRangeUrlSync() {
	const [range, setRange] = useState<RangeState>(defaultRange);

	useEffect(() => {
		const params = new URLSearchParams(window.location.search);
		const since = params.get("since");
		const until = params.get("until");
		const granularity = params.get("granularity");
		setRange((prev) => ({
			since: since ?? prev.since,
			until: until ?? prev.until,
			granularity: parseGranularity(granularity ?? prev.granularity),
		}));
	}, []);

	useEffect(() => {
		const params = new URLSearchParams(window.location.search);
		params.set("since", range.since);
		params.set("until", range.until);
		params.set("granularity", range.granularity);
		history.replaceState(history.state, "", `?${params.toString()}`);
	}, [range.since, range.until, range.granularity]);

	return [range, setRange] as const;
}

function formatDuration(seconds: number | null): string {
	if (seconds === null) return "—";
	const abs = Math.abs(seconds);
	const oneDecimal = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
	if (abs < 60) {
		return t("planning.metrics.duration.seconds", {
			value: formatNumber(Math.round(seconds)),
		});
	}
	if (abs < 3600) {
		return t("planning.metrics.duration.minutes", {
			value: formatNumber(seconds / 60, oneDecimal),
		});
	}
	if (abs < 86400) {
		return t("planning.metrics.duration.hours", {
			value: formatNumber(seconds / 3600, oneDecimal),
		});
	}
	return t("planning.metrics.duration.days", {
		value: formatNumber(seconds / 86400, oneDecimal),
	});
}

function useFlowMetrics(workspaceSlug: string | undefined, range: RangeState) {
	const [metrics, setMetrics] = useState<FlowMetrics | null>(null);
	const [loading, setLoading] = useState(true);
	const [fetchError, setFetchError] = useState<string | null>(null);

	useEffect(() => {
		ensureProjectResolved(workspaceSlug);
	}, [workspaceSlug]);

	const projectId = resolvedProjectId();
	const redirecting = useProjectPickerRedirect(projectId);
	const error = resolvedProjectError() ?? fetchError;

	useEffect(() => {
		if (projectId === undefined) return;
		if (!projectId) {
			setLoading(false);
			return;
		}
		setLoading(true);
		setFetchError(null);
		const query = new URLSearchParams({
			since: String(dateStrToEpochStart(range.since)),
			until: String(dateStrToEpochEnd(range.until)),
			granularity: range.granularity,
		});
		apiFetch<FlowMetrics>(`/api/projects/${encodeURIComponent(projectId)}/flow-metrics?${query}`, {
			workspaceSlug,
		})
			.then((data) => setMetrics(data))
			.catch((e) => setFetchError(String(e)))
			.finally(() => setLoading(false));
	}, [projectId, workspaceSlug, range.since, range.until, range.granularity]);

	return { redirecting, projectId, metrics, loading, error };
}

function RangeControls({
	range,
	setRange,
}: {
	range: RangeState;
	setRange: (fn: (prev: RangeState) => RangeState) => void;
}) {
	return (
		<div class="flex flex-wrap items-end gap-4 mb-6">
			<Field label={t("planning.metrics.from")} htmlFor="metrics-from" flush>
				<Input
					id="metrics-from"
					type="date"
					aria-label={t("planning.metrics.fromDate")}
					value={range.since}
					max={range.until}
					onInput={(e) => {
						const value = (e.target as HTMLInputElement).value;
						if (value) setRange((prev) => ({ ...prev, since: value }));
					}}
					class="block mt-[0.2rem]"
				/>
			</Field>
			<Field label={t("planning.metrics.to")} htmlFor="metrics-to" flush>
				<Input
					id="metrics-to"
					type="date"
					aria-label={t("planning.metrics.toDate")}
					value={range.until}
					min={range.since}
					onInput={(e) => {
						const value = (e.target as HTMLInputElement).value;
						if (value) setRange((prev) => ({ ...prev, until: value }));
					}}
					class="block mt-[0.2rem]"
				/>
			</Field>
			<Field label={t("planning.metrics.granularity")} flush>
				<Select
					value={range.granularity}
					options={GRANULARITY_OPTIONS}
					ariaLabel={t("planning.metrics.granularityLabel")}
					onChange={(value) => setRange((prev) => ({ ...prev, granularity: value as Granularity }))}
				/>
			</Field>
		</div>
	);
}

function StatTile({ label, value }: { label: string; value: string }) {
	return (
		<div class="px-4 py-3 bg-surface border border-border rounded-lg min-w-0">
			<p class="m-0 mb-1 text-xs font-semibold text-text-muted uppercase tracking-[0.04em]">
				{label}
			</p>
			<p class="m-0 text-lg font-semibold text-text-base">{value}</p>
		</div>
	);
}

function formatCount(n: number | null): string {
	return n === null ? "—" : formatNumber(n, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function formatPercent(n: number | null): string {
	return n === null ? "—" : formatNumber(n, { style: "percent" });
}

// title/caption are optional overrides for when the group's on-screen heading differs
// from the definitions-map label (e.g. "Human interventions per issue" vs. the map's
// "Human interventions"); the MetricHelp popover always uses the map copy.
// showHeading=false drops the h2+MetricHelp+caption entirely, for call sites where a
// SectionHeading above already draws the heading (e.g. the Review-latency section) — every
// 4-tile block on the dashboard goes through this one component either way, so tile density
// and typography stay identical whichever heading mode is used.
function DistributionTiles({
	metricId,
	title,
	caption,
	dist,
	format = formatDuration,
	showHeading = true,
}: {
	metricId: MetricId;
	title?: string;
	caption?: string;
	dist: Distribution;
	format?: (v: number | null) => string;
	showHeading?: boolean;
}) {
	const def = METRIC_DEFINITIONS[metricId];
	return (
		<div class="mb-8">
			{showHeading && (
				<h2 class="section-title m-0 mb-1 inline-flex items-center gap-1.5">
					{title ?? def.label}
					<MetricHelp id={metricId} />
				</h2>
			)}
			{showHeading && caption && <p class="m-0 mb-3 text-xs text-text-muted">{caption}</p>}
			<div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
				<StatTile label={t("planning.metrics.tile.count")} value={formatNumber(dist.count)} />
				<StatTile label={t("planning.metrics.tile.avg")} value={format(dist.avg)} />
				<StatTile label={t("planning.metrics.tile.p50")} value={format(dist.p50)} />
				<StatTile label={t("planning.metrics.tile.p90")} value={format(dist.p90)} />
			</div>
		</div>
	);
}

// PROJ-334: factory health tiles — fault signals for the machinery itself. Visually
// distinct from the neutral StatTile (amber accent, reusing the existing
// --priority-high tokens) but only when nonzero — a healthy low background rate of
// expiries/bounces stays neutral so the row doesn't read as alarmist by default.
function HealthTile({ metricId, value }: { metricId: MetricId; value: number }) {
	const def = METRIC_DEFINITIONS[metricId];
	const flagged = value > 0;
	return (
		<div
			class={`px-4 py-3 bg-surface border rounded-lg min-w-0 ${flagged ? "" : "border-border"}`}
			style={
				flagged
					? { borderColor: "var(--priority-high-text)", background: "var(--priority-high-bg)" }
					: undefined
			}
		>
			<p
				class={
					"m-0 mb-1 text-xs font-semibold text-text-muted uppercase " +
					"tracking-[0.04em] inline-flex items-center gap-1"
				}
			>
				{def.label}
				<MetricHelp id={metricId} />
			</p>
			<p
				class={`m-0 text-lg font-semibold ${flagged ? "" : "text-text-base"}`}
				style={flagged ? { color: "var(--priority-high-text)" } : undefined}
			>
				{formatNumber(value)}
			</p>
		</div>
	);
}

// PROJ-331: bug share % trend line, chosen over stacked-bars-by-type per the ticket's
// "or" — this dashboard already has a lot of charts landing in this epic, and a single
// trend line answers the ticket's actual question ("is the factory shipping more
// defects?") without adding a new per-type legend/color scheme to learn. Buckets with
// no completions are gapped (null) rather than drawn as 0%, so an empty bucket reads as
// "no data" rather than "no bugs".
function BugShareChart({
	data,
	bugTypeTracked,
}: {
	data: FlowMetrics["bugShareOverTime"];
	bugTypeTracked: boolean;
}) {
	const labels = useMemo(() => data.map((d) => d.bucketStart), [data]);
	const chartData = useMemo<uPlot.AlignedData>(
		() => [data.map((_, i) => i), data.map((d) => d.bugSharePercent)],
		[data]
	);
	const seriesLabel = t("planning.charts.series.bugShare");
	const locale = formattingLocale();

	const buildOptions = useMemo(() => {
		return (width: number, height: number): uPlot.Options => {
			const accent = readThemeColor("--accent", "#007a87");
			const border = readThemeColor("--border", "#e2e8f0");
			const textMuted = readThemeColor("--text-muted", "#6b7280");

			return {
				width,
				height,
				scales: { x: { time: false }, y: { range: [0, 1] } },
				legend: { show: false },
				series: [{}, { label: seriesLabel, stroke: accent, width: 2, points: { show: true } }],
				axes: [
					{
						stroke: textMuted,
						grid: { stroke: border },
						splits: (u) => tickIndices(u.width, labels),
						values: (_u, splits) => splits.map((s) => formatShortDate(labels[s] ?? "")),
					},
					{
						stroke: textMuted,
						grid: { stroke: border },
						values: (_u, ticks) => ticks.map((v) => formatPercent(v as number)),
					},
				],
				plugins: [
					createTooltipPlugin({
						formatX: (xVal) => formatFullDate(labels[xVal] ?? ""),
						formatY: (yVal) => formatPercent(yVal),
					}),
				],
			};
		};
	}, [labels, seriesLabel, locale]);

	if (!bugTypeTracked) {
		return <EmptyChartState message={t("planning.charts.noBugData")} />;
	}

	if (data.length === 0 || data.every((d) => d.bugSharePercent === null)) {
		return <EmptyChartState message={t("planning.charts.noCompletedIssues")} />;
	}

	return <UplotChart data={chartData} buildOptions={buildOptions} />;
}

// PROJ-328: p50 review latency per bucket — the trend for the primary human choke point.
function ReviewLatencyChart({ data }: { data: FlowMetrics["reviewLatencyOverTime"] }) {
	const labels = useMemo(() => data.map((d) => d.bucketStart), [data]);
	const chartData = useMemo<uPlot.AlignedData>(
		() => [data.map((_, i) => i), data.map((d) => d.p50)],
		[data]
	);
	const seriesLabel = t("planning.charts.series.reviewLatencyP50");
	const locale = formattingLocale();

	const buildOptions = useMemo(() => {
		return (width: number, height: number): uPlot.Options => {
			const accent = readThemeColor("--accent", "#007a87");
			const border = readThemeColor("--border", "#e2e8f0");
			const textMuted = readThemeColor("--text-muted", "#6b7280");

			return {
				width,
				height,
				scales: { x: { time: false } },
				legend: { show: false },
				series: [{}, { label: seriesLabel, stroke: accent, width: 2, points: { show: true } }],
				axes: [
					{
						stroke: textMuted,
						grid: { stroke: border },
						splits: (u) => tickIndices(u.width, labels),
						values: (_u, splits) => splits.map((s) => formatShortDate(labels[s] ?? "")),
					},
					{
						stroke: textMuted,
						grid: { stroke: border },
						values: (_u, ticks) => ticks.map((v) => formatDuration(v)),
					},
				],
				plugins: [
					createTooltipPlugin({
						formatX: (xVal) => formatFullDate(labels[xVal] ?? ""),
						formatY: (yVal) => formatDuration(yVal),
					}),
				],
			};
		};
	}, [labels, seriesLabel, locale]);

	if (data.length === 0 || data.every((d) => d.p50 === null)) {
		return <EmptyChartState message={t("planning.charts.noReviewLatency")} />;
	}

	return <UplotChart data={chartData} buildOptions={buildOptions} />;
}

function WipChart({ data }: { data: FlowMetrics["wipOverTime"] }) {
	const chartData = useMemo<uPlot.AlignedData>(
		() => [
			data.map((d) => Math.floor(new Date(d.date).getTime() / 1000)),
			data.map((d) => d.count),
		],
		[data]
	);
	const seriesLabel = t("planning.charts.series.wip");
	const locale = formattingLocale();

	const buildOptions = useMemo(() => {
		return (width: number, height: number): uPlot.Options => {
			const accent = readThemeColor("--accent", "#007a87");
			const border = readThemeColor("--border", "#e2e8f0");
			const textMuted = readThemeColor("--text-muted", "#6b7280");

			return {
				width,
				height,
				scales: { x: { time: true } },
				legend: { show: false },
				series: [{}, { label: seriesLabel, stroke: accent, width: 2 }],
				axes: [
					{ stroke: textMuted, grid: { stroke: border }, space: 60 },
					{ stroke: textMuted, grid: { stroke: border } },
				],
				plugins: [
					createTooltipPlugin({
						formatX: (xVal) =>
							formatDate(xVal, {
								month: "short",
								day: "numeric",
								year: "numeric",
								timeZone: "UTC",
							}),
						formatY: (yVal) =>
							t("planning.charts.tooltip.inProgress", { value: formatNumber(yVal) }),
					}),
				],
			};
		};
	}, [seriesLabel, locale]);

	if (data.length === 0 || data.every((d) => d.count === 0)) {
		return <EmptyChartState message={t("planning.charts.noWip")} />;
	}

	return <UplotChart data={chartData} buildOptions={buildOptions} />;
}

// PROJ-330: arrival vs completion. Created and completed share one axis (both counts),
// per the "never dual-axis" rule; net is derived from the other two so it gets a muted
// dashed line rather than a third categorical hue. "Completed" reuses the accent color
// ThroughputChart already uses for the same concept; "Created" is the dashboard's second
// categorical color (--chart-secondary, Base.astro), validated against --accent with
// scripts/validate_palette.js.
function ArrivalVsCompletionChart({ data }: { data: FlowMetrics["arrivalVsCompletionOverTime"] }) {
	const labels = useMemo(() => data.map((d) => d.bucketStart), [data]);
	const chartData = useMemo<uPlot.AlignedData>(
		() => [
			data.map((_, i) => i),
			data.map((d) => d.created),
			data.map((d) => d.completed),
			data.map((d) => d.net),
		],
		[data]
	);
	const createdLabel = t("planning.charts.series.created");
	const completedLabel = t("planning.charts.series.completed");
	const netLabel = t("planning.charts.series.net");
	const locale = formattingLocale();

	const buildOptions = useMemo(() => {
		return (width: number, height: number): uPlot.Options => {
			const accent = readThemeColor("--accent", "#007a87");
			const chartSecondary = readThemeColor("--chart-secondary", "#d97706");
			const border = readThemeColor("--border", "#e2e8f0");
			const textMuted = readThemeColor("--text-muted", "#6b7280");

			return {
				width,
				height,
				scales: { x: { time: false } },
				legend: { show: true },
				series: [
					{},
					{ label: createdLabel, stroke: chartSecondary, width: 2, points: { show: false } },
					{ label: completedLabel, stroke: accent, width: 2, points: { show: false } },
					{
						label: netLabel,
						stroke: textMuted,
						width: 1,
						dash: [4, 4],
						points: { show: false },
					},
				],
				axes: [
					{
						stroke: textMuted,
						grid: { stroke: border },
						splits: (u) => tickIndices(u.width, labels),
						values: (_u, splits) => splits.map((s) => formatShortDate(labels[s] ?? "")),
					},
					{ stroke: textMuted, grid: { stroke: border } },
				],
			};
		};
	}, [labels, createdLabel, completedLabel, netLabel, locale]);

	if (data.length === 0 || data.every((d) => d.created === 0 && d.completed === 0)) {
		return <EmptyChartState message={t("planning.charts.noArrivals")} />;
	}

	return <UplotChart data={chartData} buildOptions={buildOptions} />;
}

// PROJ-330: aging-WIP scatter. x is the two open statuses (jittered slightly per-issue so
// overlapping ages are visible, a beeswarm-lite); y is age since claim. p50/p90 reference
// lines reuse this window's cycleTime distribution (already returned alongside agingWip)
// rather than a separate all-time query, so the baseline moves with the shared date-range
// controls same as every other chart on this page. Colors reuse the --chart-seq-* tokens so
// "in progress" / "in review" read the same hue here as in the cumulative-flow chart above.
const AGING_WIP_STATUS_X: Record<"in_progress" | "in_review", number> = {
	in_progress: 0,
	in_review: 1,
};

function hashJitter(id: string): number {
	let h = 0;
	for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
	return ((h >>> 0) % 1000) / 1000;
}

function AgingWipScatter({
	data,
	p50,
	p90,
}: {
	data: FlowMetrics["agingWip"];
	p50: number | null;
	p90: number | null;
}) {
	const points = useMemo(
		() =>
			data
				.map((d) => ({ ...d, x: AGING_WIP_STATUS_X[d.status] + (hashJitter(d.id) - 0.5) * 0.5 }))
				.sort((a, b) => a.x - b.x),
		[data]
	);

	const chartData = useMemo<uPlot.AlignedData>(() => {
		const xs = points.map((p) => p.x);
		return [xs, points.map((p) => p.ageSeconds), xs.map(() => p50), xs.map(() => p90)];
	}, [points, p50, p90]);
	const ageSinceClaimLabel = t("planning.charts.series.ageSinceClaim");
	const p50CycleTimeLabel = t("planning.charts.series.p50CycleTime");
	const p90CycleTimeLabel = t("planning.charts.series.p90CycleTime");
	const inProgressLabel = t("planning.charts.series.inProgress");
	const inReviewLabel = t("planning.charts.series.inReview");
	const locale = formattingLocale();

	const buildOptions = useMemo(() => {
		return (width: number, height: number): uPlot.Options => {
			const border = readThemeColor("--border", "#e2e8f0");
			const textMuted = readThemeColor("--text-muted", "#6b7280");
			const seq = readChartSeqColors();

			return {
				width,
				height,
				scales: { x: { time: false, range: [-0.5, 1.5] } },
				legend: { show: true },
				series: [
					{},
					{
						label: ageSinceClaimLabel,
						stroke: seq.inProgress,
						points: { show: true, size: 8 },
						paths: () => null,
					},
					{
						label: p50CycleTimeLabel,
						stroke: textMuted,
						width: 1,
						dash: [4, 4],
						points: { show: false },
					},
					{
						label: p90CycleTimeLabel,
						stroke: textMuted,
						width: 1,
						dash: [2, 2],
						points: { show: false },
					},
				],
				axes: [
					{
						stroke: textMuted,
						grid: { stroke: border },
						splits: () => [0, 1],
						values: (_u, splits) => splits.map((s) => (s === 0 ? inProgressLabel : inReviewLabel)),
					},
					{
						stroke: textMuted,
						grid: { stroke: border },
						values: (_u, ticks) => ticks.map((v) => formatDuration(v)),
					},
				],
			};
		};
	}, [
		ageSinceClaimLabel,
		p50CycleTimeLabel,
		p90CycleTimeLabel,
		inProgressLabel,
		inReviewLabel,
		locale,
	]);

	if (data.length === 0) {
		return <EmptyChartState message={t("planning.charts.noAgingWip")} />;
	}

	return <UplotChart data={chartData} buildOptions={buildOptions} />;
}

// PROJ-325 polish pass: groups the dashboard's ~14 panels into a narrative order (Flow →
// Efficiency & collaboration → Where work lands → Factory health) instead of landing order.
// Reuses the existing h2 pattern rather than a new layout primitive — just a heavier/larger
// h2 with a bottom rule to read as a band header above the per-metric h2s inside it.
// title is omitted for the "Where work lands" band: its single panel (CodeHeatmap) already
// renders its own SectionHeading with the same label, so a second h2 would be a literal
// duplicate rather than a useful band header.
// Progressive disclosure: only Flow — the band most people come for — is open by default.
// The specialist bands collapse to a heading plus a plain-language line saying what's
// inside, so a first visit isn't ~20 panels of jargon (Hick's law).
function SectionBand({
	title,
	summary,
	collapsible = false,
	children,
}: {
	title?: string;
	summary?: string;
	collapsible?: boolean;
	children: ComponentChildren;
}) {
	if (collapsible && title) {
		return (
			<section class="mb-6">
				<details class="metrics-band group">
					<summary class="cursor-pointer list-none pb-2 border-b border-border">
						<span class="flex items-center gap-2">
							<span
								aria-hidden="true"
								class="inline-flex text-text-muted transition-transform group-open:rotate-90"
							>
								<ChevronRightIcon className="h-4 w-4" aria-hidden="true" />
							</span>
							<h2 class="section-title m-0 inline">{title}</h2>
						</span>
						{summary && <p class="m-0 mt-1 ml-5 text-sm text-text-muted">{summary}</p>}
					</summary>
					<div class="flex flex-col pt-4">{children}</div>
				</details>
			</section>
		);
	}
	return (
		<section class="mb-10">
			{title && <h2 class="section-title m-0 mb-4 pb-2 border-b border-border">{title}</h2>}
			<div class="flex flex-col">{children}</div>
		</section>
	);
}

function FlowBand({ metrics }: { metrics: FlowMetrics }) {
	return (
		<SectionBand title={t("planning.metrics.band.flow")}>
			<DistributionTiles metricId="lead-time" dist={metrics.leadTime} />
			<DistributionTiles metricId="cycle-time" dist={metrics.cycleTime} />

			<div class="mb-8">
				<SectionHeading metricId="throughput" />
				<div class="p-4 bg-surface border border-border rounded-lg overflow-x-auto">
					<ThroughputChart data={metrics.throughputOverTime} />
				</div>
			</div>

			<div class="mb-8">
				<SectionHeading metricId="bug-share" caption={t("planning.metrics.caption.bugShare")} />
				<div class="p-4 bg-surface border border-border rounded-lg overflow-x-auto">
					<BugShareChart data={metrics.bugShareOverTime} bugTypeTracked={metrics.bugTypeTracked} />
				</div>
			</div>

			<div class="mb-8">
				<SectionHeading metricId="wip" />
				<div class="p-4 bg-surface border border-border rounded-lg overflow-x-auto">
					<WipChart data={metrics.wipOverTime} />
				</div>
			</div>

			<div class="mb-8">
				<SectionHeading metricId="aging-wip" caption={t("planning.metrics.caption.agingWip")} />
				<div class="p-4 bg-surface border border-border rounded-lg overflow-x-auto">
					<AgingWipScatter
						data={metrics.agingWip}
						p50={metrics.cycleTime.p50}
						p90={metrics.cycleTime.p90}
					/>
				</div>
			</div>

			<div class="mb-8">
				<SectionHeading
					metricId="cumulative-flow"
					caption={t("planning.metrics.caption.cumulativeFlow")}
				/>
				<div class="p-4 bg-surface border border-border rounded-lg overflow-x-auto mb-3">
					<CfdChart data={metrics.cfdOverTime} />
				</div>
				{/* PROJ-392: Review latency isn't a second 4-tile group — pairing a dense
				    4-tile card with a near-empty one in a two-column grid read as a
				    visual bug (implying parity where there isn't any). Time-in-progress
				    now takes the full row; the caption below points to the canonical
				    Review-latency breakdown instead. */}
				<DistributionTiles
					metricId="time-in-progress"
					caption={t("planning.metrics.caption.timeInProgress")}
					dist={metrics.timeInProgress}
				/>
			</div>

			<div class="mb-8">
				<SectionHeading
					metricId="arrival-vs-completion"
					caption={t("planning.metrics.caption.arrivalVsCompletion")}
				/>
				<div class="p-4 bg-surface border border-border rounded-lg overflow-x-auto">
					<ArrivalVsCompletionChart data={metrics.arrivalVsCompletionOverTime} />
				</div>
			</div>
		</SectionBand>
	);
}

function EfficiencyBand({ metrics }: { metrics: FlowMetrics }) {
	return (
		<SectionBand
			title={t("planning.metrics.band.efficiency")}
			collapsible
			summary={t("planning.metrics.band.efficiencySummary")}
		>
			<DistributionTiles
				metricId="flow-efficiency"
				caption={t("planning.metrics.caption.flowEfficiency")}
				dist={metrics.flowEfficiency}
				format={formatPercent}
			/>

			<DistributionTiles
				metricId="autonomy-ratio"
				dist={metrics.autonomyRatio}
				format={formatPercent}
			/>

			<div class="mb-8">
				<SectionHeading metricId="review-latency" />
				<div class="p-4 bg-surface border border-border rounded-lg overflow-x-auto mb-3">
					<ReviewLatencyChart data={metrics.reviewLatencyOverTime} />
				</div>
				<DistributionTiles
					metricId="review-latency"
					dist={metrics.reviewLatency}
					showHeading={false}
				/>
			</div>

			<DistributionTiles
				metricId="human-interventions"
				title={t("planning.metrics.humanInterventionsTitle")}
				dist={metrics.humanInterventions}
				format={formatCount}
			/>
		</SectionBand>
	);
}

function FactoryHealthBand({ factoryHealth }: { factoryHealth: FlowMetrics["factoryHealth"] }) {
	return (
		<SectionBand
			title={t("planning.metrics.band.factoryHealth")}
			collapsible
			summary={t("planning.metrics.band.factoryHealthSummary")}
		>
			<div class="mb-8">
				<p class="m-0 mb-3 text-xs text-text-muted">{t("planning.metrics.factoryHealthIntro")}</p>
				<div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
					<HealthTile metricId="lease-expiries" value={factoryHealth.leaseExpiries} />
					<HealthTile metricId="abandoned-claims" value={factoryHealth.abandonedClaims} />
					<HealthTile metricId="gate-rejections" value={factoryHealth.gateRejections} />
					<HealthTile metricId="wip-cap-pressure" value={factoryHealth.wipCapPressure} />
				</div>
			</div>
		</SectionBand>
	);
}

export default function MetricsDashboard({ workspaceSlug }: Props) {
	const [range, setRange] = useRangeUrlSync();
	const { redirecting, projectId, metrics, loading, error } = useFlowMetrics(workspaceSlug, range);

	if (redirecting) return null;

	return (
		<div>
			<PageHeader title={t("pages.tabs.metrics")} />

			<RangeControls range={range} setRange={setRange} />

			{loading && <Loading text={t("planning.metrics.loading")} />}
			{!loading && error && <FormError>{renderUiError(error)}</FormError>}
			{!loading && !error && metrics && (
				<>
					<FlowBand metrics={metrics} />
					<EfficiencyBand metrics={metrics} />

					<SectionBand
						title={t("planning.metrics.band.codeHotspots")}
						collapsible
						summary={t("planning.metrics.band.codeHotspotsSummary")}
					>
						{projectId && (
							<CodeHeatmap
								workspaceSlug={workspaceSlug}
								projectId={projectId}
								since={dateStrToEpochStart(range.since)}
								until={dateStrToEpochEnd(range.until)}
							/>
						)}
					</SectionBand>

					<FactoryHealthBand factoryHealth={metrics.factoryHealth} />
				</>
			)}
		</div>
	);
}
