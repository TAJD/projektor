/** Sprints, epics, metrics and charts messages. Keys start with `planning.`. */
export const planning = {
	"planning.charts.noAgingWip": "No issues currently in progress or review",
	"planning.charts.noArrivals": "No arrivals or completions yet",
	"planning.charts.noBugData": 'Not tracked — no task type keyed "bug" exists in this workspace',
	"planning.charts.noCompletedIssues": "No completed issues yet",
	"planning.charts.noIssuesInWindow": "No issues in this window yet",
	"planning.charts.noReviewLatency": "No review-latency data yet",
	"planning.charts.noWip": "No WIP data yet",
	"planning.charts.series.ageSinceClaim": "Age since claim",
	"planning.charts.series.backlogTodo": "Backlog/todo",
	"planning.charts.series.bugShare": "Bug share",
	"planning.charts.series.completed": "Completed",
	"planning.charts.series.created": "Created",
	"planning.charts.series.done": "Done",
	"planning.charts.series.inProgress": "In progress",
	"planning.charts.series.inReview": "In review",
	"planning.charts.series.issuesCompleted": "Issues completed",
	"planning.charts.series.net": "Net (created − completed)",
	"planning.charts.series.p50CycleTime": "p50 cycle time",
	"planning.charts.series.p90CycleTime": "p90 cycle time",
	"planning.charts.series.reviewLatencyP50": "Review latency (p50)",
	"planning.charts.series.wip": "WIP",
	"planning.charts.tooltip.completed": "{value} completed",
	"planning.charts.tooltip.inProgress": "{value} in progress",
	"planning.codeHeatmap.allFiles": "All files",
	"planning.codeHeatmap.caption.claims":
		"Directories sized by distinct issues claiming files there — click a row to drill in",
	"planning.codeHeatmap.caption.contention":
		"Directories sized by distinct issues whose claim was rejected or overridden there — click a row to drill in",
	"planning.codeHeatmap.drillDown": "View files under {path}",
	"planning.codeHeatmap.emptyClaimsAfter":
		" — it fills in once agents claim files while working issues on this project.",
	"planning.codeHeatmap.emptyClaimsBefore": "This view is fed by ",
	"planning.codeHeatmap.emptyClaimsTitle": "No file claims in this window yet",
	"planning.codeHeatmap.emptyContention": "No claim conflicts in this window",
	"planning.codeHeatmap.emptyContentionNote":
		"Agents aren't queuing up over the same files — that's a healthy sign for fleet parallelism.",
	"planning.codeHeatmap.mode.claims": "Claim volume",
	"planning.codeHeatmap.mode.contention": "Contention",
	"planning.epics.createDialogLabel": "Create new epic",
	"planning.epics.createFailed": "Failed to create epic: {error}",
	"planning.epics.createSubmit": "Create Epic",
	"planning.epics.creating": "Creating…",
	"planning.epics.empty": "No epics yet",
	"planning.epics.emptyDescription":
		"Epics group related issues into a larger goal so you can track progress at a glance. Create one with “New epic”.",
	"planning.epics.emptyFiltered": "No epics match the active filters.",
	"planning.epics.field.children": "Children",
	"planning.epics.field.priority": "Priority",
	"planning.epics.field.project": "Project",
	"planning.epics.field.status": "Status",
	"planning.epics.field.title": "Title",
	"planning.epics.new": "New epic",
	"planning.epics.rollup": "{done, number, integer} done · {remaining, number, integer} remaining",
	"planning.epics.selectPriority": "Select priority",
	"planning.epics.selectProject": "Select project",
	"planning.epics.titlePlaceholder": "Epic title",
	"planning.flowCharts.title": "Flow (last 6 weeks)",
	"planning.metric.abandoned-claims.computation":
		"Count of agent sessions, in the window, whose claims were reclaimed after they stopped heartbeating or are still held by the stale session.",
	"planning.metric.abandoned-claims.definition":
		"How often an agent went silent while holding file claims, instead of finishing or releasing them.",
	"planning.metric.abandoned-claims.label": "Abandoned claims",
	"planning.metric.aging-wip.computation":
		"Age since claim for every currently open in_progress/in_review issue, plotted against this window's cycle-time p50/p90.",
	"planning.metric.aging-wip.definition":
		"How long issues that are still open have already been in progress or review — stuck work shows up here before it finishes.",
	"planning.metric.aging-wip.label": "Aging WIP",
	"planning.metric.arrival-vs-completion.computation":
		"Net = issues created − issues completed, per bucket; a positive net means the backlog is growing.",
	"planning.metric.arrival-vs-completion.definition":
		"Whether the backlog is growing or shrinking, bucket by bucket.",
	"planning.metric.arrival-vs-completion.label": "Arrival vs completion",
	"planning.metric.autonomy-ratio.computation":
		"Autonomy ratio = lease-held time ÷ total cycle time, per completed issue that held an agent lease.",
	"planning.metric.autonomy-ratio.definition":
		"What share of a completed issue's cycle time an agent held the work unattended.",
	"planning.metric.autonomy-ratio.label": "Autonomy ratio",
	"planning.metric.bug-share.computation":
		"Bug share = bug-typed issues completed ÷ all issues completed, per bucket; buckets with no completions are gapped, not zero.",
	"planning.metric.bug-share.definition":
		"What fraction of completed work each bucket was bug fixes, not new work.",
	"planning.metric.bug-share.label": "Bug share",
	"planning.metric.code-heatmap-contention.computation":
		"Directories/paths sized by distinct issues whose claim_files attempt was rejected or overridden there, in the window.",
	"planning.metric.code-heatmap-contention.definition":
		"Which parts of the codebase cause agents to collide over file claims, blocking parallelism.",
	"planning.metric.code-heatmap-contention.label": "Where the fleet queues up",
	"planning.metric.code-heatmap.computation":
		"Directories/paths sized by distinct issues that claimed files there, from file-claim history in the window.",
	"planning.metric.code-heatmap.definition":
		"Which parts of the codebase are seeing the most work, by file claims.",
	"planning.metric.code-heatmap.label": "Where work lands",
	"planning.metric.cumulative-flow.computation":
		"Stacked counts of issues in backlog/todo, in progress, in review, and done, sampled per bucket.",
	"planning.metric.cumulative-flow.definition":
		"How many issues sit in each status category over time — a widening band shows where work is backing up.",
	"planning.metric.cumulative-flow.label": "Cumulative flow",
	"planning.metric.cycle-time.computation":
		"Cycle time = done − claimed, for issues completed in the window.",
	"planning.metric.cycle-time.definition":
		"How long active work on an issue takes, once someone starts it.",
	"planning.metric.cycle-time.label": "Cycle time",
	"planning.metric.flow-efficiency.computation":
		"Flow efficiency = lease-held time ÷ lead time (ready → done), for leased issues completed in the window.",
	"planning.metric.flow-efficiency.definition":
		"What share of an issue's total time from ready to done was actual agent work, versus waiting.",
	"planning.metric.flow-efficiency.label": "Flow efficiency",
	"planning.metric.gate-rejections.computation":
		"Count of issues moved from in review back to in progress, in the window.",
	"planning.metric.gate-rejections.definition":
		"How often review sent work back for rework instead of approving it.",
	"planning.metric.gate-rejections.label": "Gate rejections",
	"planning.metric.human-interventions.computation":
		"Times sent back out of review, plus one for the sign-off if it went through review, per completed issue.",
	"planning.metric.human-interventions.definition":
		"How many review decisions a completed issue needed.",
	"planning.metric.human-interventions.label": "Human interventions",
	"planning.metric.lead-time.computation":
		"Lead time = done − ready, for issues completed in the window.",
	"planning.metric.lead-time.definition":
		"How long an issue waits from becoming ready to work through to done.",
	"planning.metric.lead-time.label": "Lead time",
	"planning.metric.lease-expiries.computation":
		"Count of issue leases reclaimed because the holding agent stopped heartbeating, in the window.",
	"planning.metric.lease-expiries.definition":
		"How often an agent died mid-work and its claim on an issue had to be reclaimed.",
	"planning.metric.lease-expiries.label": "Lease expiries",
	"planning.metric.review-latency.computation":
		"Review latency = done − first entered review, for issues completed in the window.",
	"planning.metric.review-latency.definition":
		"How long an issue sits in review before a human signs off.",
	"planning.metric.review-latency.label": "Review latency",
	"planning.metric.throughput.computation":
		"Count of issues reaching done per bucket (day or week).",
	"planning.metric.throughput.definition": "How many issues the factory finishes per bucket.",
	"planning.metric.throughput.label": "Throughput",
	"planning.metric.time-in-progress.computation":
		"Time in progress = entered review (or done, if review was skipped) − claimed, for issues completed in the window.",
	"planning.metric.time-in-progress.definition":
		"How long an issue spends being actively worked, before review.",
	"planning.metric.time-in-progress.label": "Time in progress",
	"planning.metric.wip-cap-pressure.computation":
		"Count of claim_issue calls rejected for exceeding the project's agent WIP limit, in the window.",
	"planning.metric.wip-cap-pressure.definition":
		"How often a claim was denied because the project's agent WIP cap was already full.",
	"planning.metric.wip-cap-pressure.label": "WIP-cap pressure",
	"planning.metric.wip.computation": "Count of issues in the in_progress status, sampled daily.",
	"planning.metric.wip.definition":
		"How many issues are actively in progress at once, across the window.",
	"planning.metric.wip.label": "WIP over time",
	"planning.metrics.band.codeHotspots": "Code hotspots",
	"planning.metrics.band.codeHotspotsSummary": "Which parts of the codebase agents are working in.",
	"planning.metrics.band.efficiency": "Efficiency & collaboration",
	"planning.metrics.band.efficiencySummary":
		"How much work agents finished on their own, and how long reviews took.",
	"planning.metrics.band.factoryHealth": "Factory health",
	"planning.metrics.band.factoryHealthSummary":
		"Warning signs in how agents claim, hold and hand back work.",
	"planning.metrics.band.flow": "Flow",
	"planning.metrics.caption.agingWip":
		"Age since claim for every currently open issue, against this window's cycle-time p50/p90 — stuck items show up before they finish and skew the percentiles",
	"planning.metrics.caption.arrivalVsCompletion":
		"Issues created vs completed per bucket, with the net — is the backlog growing or burning?",
	"planning.metrics.caption.bugShare":
		"Bugs as a share of completed throughput — a rising trend is a quality signal, not just a volume one",
	"planning.metrics.caption.cumulativeFlow":
		"Issue counts per status category over time — a widening band is where the factory is choking",
	"planning.metrics.caption.flowEfficiency":
		"Lease-held time ÷ lead time — how much of the wait, not just the work, was agent-driven",
	"planning.metrics.caption.timeInProgress":
		"Review latency has its own breakdown under Efficiency & collaboration, below",
	"planning.metrics.duration.days": "{value}d",
	"planning.metrics.duration.hours": "{value}h",
	"planning.metrics.duration.minutes": "{value}m",
	"planning.metrics.duration.seconds": "{value}s",
	"planning.metrics.factoryHealthIntro":
		"Fault signals for the factory itself, for the selected window — a low background rate is normal; watch the trend, not any single nonzero tile",
	"planning.metrics.from": "From",
	"planning.metrics.fromDate": "From date",
	"planning.metrics.granularity": "Granularity",
	"planning.metrics.granularity.daily": "Daily",
	"planning.metrics.granularity.weekly": "Weekly",
	"planning.metrics.granularityLabel": "Chart granularity",
	"planning.metrics.humanInterventionsTitle": "Human interventions per issue",
	"planning.metrics.loading": "Loading metrics…",
	"planning.metrics.tile.avg": "Avg",
	"planning.metrics.tile.count": "Count",
	"planning.metrics.tile.p50": "p50",
	"planning.metrics.tile.p90": "p90",
	"planning.metrics.to": "To",
	"planning.metrics.toDate": "To date",
	"planning.sprintFields.loadError": "Couldn't load this project's sprint fields.",
	"planning.sprintFields.manage": "Manage sprint fields",
	"planning.sprintFields.noActiveMatch": "No active sprint matches {choices}.",
	"planning.sprintFields.notSet": "Not set",
	"planning.sprintFields.otherMatches": "Choose another matching sprint from the list.",
	"planning.sprintFields.unknownPerson": "Unknown person",
	"planning.sprintFields.value": "{label}: {value}",
	"planning.sprintSwitcher.choose": "Choose a sprint",
	"planning.sprintSwitcher.group.active": "Active",
	"planning.sprintSwitcher.group.completed": "Completed",
	"planning.sprintSwitcher.group.planned": "Planned",
	"planning.sprintSwitcher.label": "Sprint",
	"planning.sprintSwitcher.noMatches": "No sprints match these choices.",
	"planning.sprints.activeNoticeMany":
		"{count, plural, one {# sprint is currently active:} other {# sprints are currently active:}}",
	"planning.sprints.dateOrderError": "End date can't be before the start date",
	"planning.sprints.delete.confirm": "Delete sprint",
	"planning.sprints.delete.countError":
		"Couldn't count the issues in this sprint. Close this and try again.",
	"planning.sprints.delete.counting": "Counting issues…",
	"planning.sprints.delete.deleting": "Deleting…",
	"planning.sprints.delete.issues":
		"{count, plural, one {# issue will leave this sprint. The issue itself is kept.} other {# issues will leave this sprint. The issues themselves are kept.}} This can't be undone.",
	"planning.sprints.delete.none": "No issues are in this sprint. This can't be undone.",
	"planning.sprints.delete.prompt": "Delete “{name}”?",
	"planning.sprints.delete.title": "Delete sprint?",
	"planning.sprints.deleteLabel": "Delete sprint {name}",
	"planning.sprints.editLabel": "Edit sprint {name}",
	"planning.sprints.editTitle": "Edit {name}",
	"planning.sprints.reopen": "Reopen sprint",
	"planning.sprints.start": "Start sprint",
	"planning.sprints.activeNoticeAfter": " is currently active.",
	"planning.sprints.activeNoticeBefore": "Sprint ",
	"planning.sprints.complete": "Complete sprint",
	"planning.sprints.completeConfirm": "Yes, complete",
	"planning.sprints.completeHeading": "Sprint complete: {name}",
	"planning.sprints.completePrompt": "Complete “{name}”?",
	"planning.sprints.completeTitle": "Mark complete?",
	"planning.sprints.completedIssues": "Completed issues",
	"planning.sprints.copyLinkLabel": "Copy link to sprint {sprint}",
	"planning.sprints.count": "{count, plural, one {# sprint} other {# sprints}}",
	"planning.sprints.create.creating": "Creating…",
	"planning.sprints.create.submit": "Create sprint",
	"planning.sprints.dateRangeTo": "to",
	"planning.sprints.empty": "No sprints yet.",
	"planning.sprints.emptyDescription":
		"Create a sprint to organise issues into time-boxed iterations.",
	"planning.sprints.field.endDate": "End date (optional)",
	"planning.sprints.field.goal": "Goal (optional)",
	"planning.sprints.field.name": "Name",
	"planning.sprints.field.startDate": "Start date (optional)",
	"planning.sprints.goalPlaceholder": "What do you want to achieve this sprint?",
	"planning.sprints.issuesLabel": "Issues:",
	"planning.sprints.loadError": "Couldn't load sprints. Try again.",
	"planning.sprints.loading": "Loading sprints…",
	"planning.sprints.namePlaceholder": "e.g. Sprint 1",
	"planning.sprints.new": "New sprint",
	"planning.sprints.noEndDate": "no end date",
	"planning.sprints.noStartDate": "No start date",
	"planning.sprints.status.active": "active",
	"planning.sprints.status.completed": "completed",
	"planning.sprints.status.planned": "planned",
	"planning.sprints.storyPointsLabel": "Story points:",
	"planning.sprints.viewIssues": "View issues",
	"planning.velocity.completedSp": "Completed SP",
	"planning.velocity.empty": "No completed sprints yet",
	"planning.velocity.loading": "Loading velocity…",
	"planning.velocity.title": "Velocity",
	"planning.velocity.totalSp": "Total SP",
} as const;

export type PlanningKey = keyof typeof planning;
