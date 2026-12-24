// PROJ-335: the single source of truth for every stat/chart's help text on the metrics
// dashboard. `Record<MetricId, MetricDefinition>` is exhaustive — adding a MetricId to the
// union without adding a matching entry here (or vice versa) is a compile error, so a new
// stat can't ship without a definition.

import { type MessageKey, t } from "../i18n";

export type MetricId =
	| "lead-time"
	| "cycle-time"
	| "wip"
	| "throughput"
	| "bug-share"
	| "review-latency"
	| "human-interventions"
	| "autonomy-ratio"
	| "cumulative-flow"
	| "time-in-progress"
	| "arrival-vs-completion"
	| "flow-efficiency"
	| "aging-wip"
	| "lease-expiries"
	| "abandoned-claims"
	| "gate-rejections"
	| "wip-cap-pressure"
	| "code-heatmap"
	| "code-heatmap-contention";

export interface MetricDefinition {
	label: string;
	/** One sentence: what the stat means. */
	definition: string;
	/** One sentence: how it's computed. */
	computation: string;
}

// The labels, definitions and computations live in the shared catalog. Getters read `t()`
// at access time so a locale switch re-renders every consumer (MetricHelp, the dashboard)
// instead of freezing the language the module was first imported in.
function metricDefinition(
	label: MessageKey,
	definition: MessageKey,
	computation: MessageKey
): MetricDefinition {
	return {
		get label() {
			return t(label);
		},
		get definition() {
			return t(definition);
		},
		get computation() {
			return t(computation);
		},
	};
}

export const METRIC_DEFINITIONS: Record<MetricId, MetricDefinition> = {
	"lead-time": metricDefinition(
		"planning.metric.lead-time.label",
		"planning.metric.lead-time.definition",
		"planning.metric.lead-time.computation"
	),
	"cycle-time": metricDefinition(
		"planning.metric.cycle-time.label",
		"planning.metric.cycle-time.definition",
		"planning.metric.cycle-time.computation"
	),
	wip: metricDefinition(
		"planning.metric.wip.label",
		"planning.metric.wip.definition",
		"planning.metric.wip.computation"
	),
	throughput: metricDefinition(
		"planning.metric.throughput.label",
		"planning.metric.throughput.definition",
		"planning.metric.throughput.computation"
	),
	"bug-share": metricDefinition(
		"planning.metric.bug-share.label",
		"planning.metric.bug-share.definition",
		"planning.metric.bug-share.computation"
	),
	"review-latency": metricDefinition(
		"planning.metric.review-latency.label",
		"planning.metric.review-latency.definition",
		"planning.metric.review-latency.computation"
	),
	"human-interventions": metricDefinition(
		"planning.metric.human-interventions.label",
		"planning.metric.human-interventions.definition",
		"planning.metric.human-interventions.computation"
	),
	"autonomy-ratio": metricDefinition(
		"planning.metric.autonomy-ratio.label",
		"planning.metric.autonomy-ratio.definition",
		"planning.metric.autonomy-ratio.computation"
	),
	"cumulative-flow": metricDefinition(
		"planning.metric.cumulative-flow.label",
		"planning.metric.cumulative-flow.definition",
		"planning.metric.cumulative-flow.computation"
	),
	"time-in-progress": metricDefinition(
		"planning.metric.time-in-progress.label",
		"planning.metric.time-in-progress.definition",
		"planning.metric.time-in-progress.computation"
	),
	"arrival-vs-completion": metricDefinition(
		"planning.metric.arrival-vs-completion.label",
		"planning.metric.arrival-vs-completion.definition",
		"planning.metric.arrival-vs-completion.computation"
	),
	"flow-efficiency": metricDefinition(
		"planning.metric.flow-efficiency.label",
		"planning.metric.flow-efficiency.definition",
		"planning.metric.flow-efficiency.computation"
	),
	"aging-wip": metricDefinition(
		"planning.metric.aging-wip.label",
		"planning.metric.aging-wip.definition",
		"planning.metric.aging-wip.computation"
	),
	"lease-expiries": metricDefinition(
		"planning.metric.lease-expiries.label",
		"planning.metric.lease-expiries.definition",
		"planning.metric.lease-expiries.computation"
	),
	"abandoned-claims": metricDefinition(
		"planning.metric.abandoned-claims.label",
		"planning.metric.abandoned-claims.definition",
		"planning.metric.abandoned-claims.computation"
	),
	"gate-rejections": metricDefinition(
		"planning.metric.gate-rejections.label",
		"planning.metric.gate-rejections.definition",
		"planning.metric.gate-rejections.computation"
	),
	"wip-cap-pressure": metricDefinition(
		"planning.metric.wip-cap-pressure.label",
		"planning.metric.wip-cap-pressure.definition",
		"planning.metric.wip-cap-pressure.computation"
	),
	"code-heatmap": metricDefinition(
		"planning.metric.code-heatmap.label",
		"planning.metric.code-heatmap.definition",
		"planning.metric.code-heatmap.computation"
	),
	"code-heatmap-contention": metricDefinition(
		"planning.metric.code-heatmap-contention.label",
		"planning.metric.code-heatmap-contention.definition",
		"planning.metric.code-heatmap-contention.computation"
	),
};
