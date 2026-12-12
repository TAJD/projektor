// The school sprint's numbers on the Sprints page (project SCRUM only): the hours burndown
// by school day (範囲 = scope with dropped work, 済み = done), the velocity with its
// 3-sprint average, and each PBI's weights now and at sprint start. View-only: the bot
// writes through /bot/scrum. Data: GET /api/school/scrum/flow (apps/api/src/school/scrum/flow.ts).
import { useEffect, useState } from "preact/hooks";
import { apiFetch } from "../../utils/api-client";
import { Burndown, type FlowDay } from "./Burndown";

// The review screen (school/review) imports the chart parts from here.
export { Burndown, type FlowDay };

import { nameOf, passes, SchoolFilterBar, subject, useSchoolFilter } from "./filters";

export const SCHOOL_PROJECT_KEY = "SCRUM";

interface Weight {
	login: string;
	share: number;
}
export interface SchoolFlow {
	sprint: { number: number; title: string; start: string | null; review: string | null };
	days: FlowDay[];
	now: { remaining: number; deferred: number; openUnestimated: number };
	velocity: {
		sprints: { sprint: number; points: number; ended: boolean }[];
		average: number | null;
	};
	pbis: {
		id: number;
		ref: string | null;
		title: string;
		points: number | null;
		weights: Weight[];
		start: Weight[] | null;
		prs?: { open: number; merged: number; closed: number };
		genre?: string | null;
		people?: string[];
	}[];
	/** login → what the daily calls them (D1). */
	names?: Record<string, string>;
}

const SEGMENT_COLORS = [
	"var(--color-chart-seq-3)",
	"var(--color-chart-secondary)",
	"var(--color-chart-seq-1)",
	"var(--color-status-done)",
	"var(--color-chart-seq-4)",
	"var(--color-chart-seq-2)",
];
const fmt = (n: number) => String(Math.round(n * 10) / 10);

export function Velocity({ v, current }: { v: SchoolFlow["velocity"]; current: number }) {
	const shown = v.sprints.filter((s) => s.ended || s.sprint === current).slice(-6);
	const max = Math.max(1, ...shown.map((s) => s.points), v.average ?? 0);
	const BAR = 120;
	return (
		<div>
			<div class="relative flex items-end gap-2" style={{ height: `${BAR + 32}px` }}>
				{v.average !== null && (
					<div
						class="absolute left-0 right-0 border-t border-dashed border-text-muted"
						style={{ bottom: `${16 + (v.average / max) * BAR}px` }}
					>
						<span class="absolute right-0 -top-4 text-[0.7rem] text-text-muted">
							平均 {fmt(v.average)}
						</span>
					</div>
				)}
				{shown.map((s) => (
					<div key={s.sprint} class="flex-1 flex flex-col items-center justify-end min-w-0 h-full">
						<div class="text-[0.7rem] font-semibold text-text-base mb-1">{fmt(s.points)}</div>
						<div
							class={`w-full rounded-t ${s.ended ? "bg-status-done opacity-80" : "bg-velocity-bar-bg"}`}
							style={{ height: `${Math.max((s.points / max) * BAR, 2)}px` }}
						/>
						<div class="mt-1 text-[0.65rem] text-text-muted">{s.sprint}</div>
					</div>
				))}
			</div>
		</div>
	);
}

const sameWeights = (a: Weight[], b: Weight[]) =>
	a.length === b.length && a.every((w, i) => w.login === b[i].login && w.share === b[i].share);

function WeightBar({
	weights,
	colors,
	names,
	muted,
}: {
	weights: Weight[];
	colors: Map<string, string>;
	names: Record<string, string>;
	muted?: boolean;
}) {
	if (!weights.length) return <span class="text-xs text-text-muted">—</span>;
	return (
		<div class={`flex h-5 w-full overflow-hidden rounded ${muted ? "opacity-50" : ""}`}>
			{weights.map((w) => (
				<div
					key={w.login}
					class="min-w-0 px-1 text-[0.65rem] leading-5 text-white truncate"
					style={{ width: `${w.share}%`, background: colors.get(w.login) }}
					title={`${nameOf(names, w.login)} ${fmt(w.share)}%`}
				>
					{nameOf(names, w.login)} {fmt(w.share)}%
				</div>
			))}
		</div>
	);
}

export const PR_STATES = [
	{ key: "merged", label: "マージ済み", color: "var(--color-status-done)" },
	{ key: "open", label: "オープン", color: "var(--color-accent)" },
	{ key: "closed", label: "クローズ", color: "var(--color-text-muted)" },
] as const;

/** The PR count and states of a PBI (its own PRs and its Tasks'). */
function PrCounts({ prs }: { prs?: { open: number; merged: number; closed: number } }) {
	const total = prs ? prs.open + prs.merged + prs.closed : 0;
	if (!prs || total === 0) return <div class="text-xs text-text-muted">—</div>;
	return (
		<div class="flex items-center gap-2 text-xs text-text-muted" data-prs={total}>
			<span>PR {total}</span>
			{PR_STATES.filter((s) => prs[s.key] > 0).map((s) => (
				<span
					key={s.key}
					class="inline-flex items-center gap-[2px]"
					title={`${s.label} ${prs[s.key]}`}
				>
					<span class="inline-block w-2 h-2 rounded-full" style={{ background: s.color }} />
					{prs[s.key]}
				</span>
			))}
		</div>
	);
}

/**
 * The sprint's PBIs, one line each (the subject only): SP, PR count and state, and the
 * weights column only when some PBI has weights (an all-empty column says nothing).
 */
function PbiRows({ pbis, names }: { pbis: SchoolFlow["pbis"]; names: Record<string, string> }) {
	const withWeights = pbis.some((p) => p.weights.length > 0 || (p.start?.length ?? 0) > 0);
	const colors = new Map<string, string>();
	for (const p of pbis)
		for (const w of [...p.weights, ...(p.start ?? [])])
			if (!colors.has(w.login))
				colors.set(w.login, SEGMENT_COLORS[colors.size % SEGMENT_COLORS.length]);
	return (
		<div
			class="grid gap-y-2 gap-x-4 items-center"
			style={{
				gridTemplateColumns: withWeights
					? "minmax(0,2fr) 3rem 5rem minmax(0,3fr)"
					: "minmax(0,1fr) 3rem 5rem",
			}}
			data-weights={withWeights}
		>
			{pbis.map((p) => {
				const changed = p.start !== null && p.start.length > 0 && !sameWeights(p.start, p.weights);
				return (
					<div key={p.id} class="contents" data-pbi={p.ref ?? p.id}>
						<div class="text-sm text-text-base truncate" title={p.title}>
							{subject(p.title)}
						</div>
						<div class="text-xs text-text-muted text-right">
							{p.points === null ? "—" : `${fmt(p.points)} SP`}
						</div>
						<PrCounts prs={p.prs} />
						{withWeights && (
							<div class="flex flex-col gap-1">
								<WeightBar weights={p.weights} colors={colors} names={names} />
								{changed && (
									<div class="flex items-center gap-2" data-start>
										<span class="text-[0.65rem] text-text-muted shrink-0">開始</span>
										<WeightBar weights={p.start ?? []} colors={colors} names={names} muted />
									</div>
								)}
							</div>
						)}
					</div>
				);
			})}
		</div>
	);
}

export function SchoolSprintView({ flow }: { flow: SchoolFlow }) {
	const [filter] = useSchoolFilter();
	const names = flow.names ?? {};
	const rest = flow.now.remaining + flow.now.deferred;
	const people = [...new Set(flow.pbis.flatMap((p) => p.people ?? []))].sort();
	const pbis = flow.pbis.filter((p) => passes(filter, p));
	return (
		<section class="mb-6 p-5 bg-surface rounded-lg" aria-label={flow.sprint.title}>
			<SchoolFilterBar people={people} names={names} />
			<div class="grid gap-8 lg:grid-cols-[3fr_2fr]">
				<div class="min-w-0">
					<div class="flex items-baseline gap-3 mb-3">
						<h2 class="m-0 text-base font-semibold text-text-base">{flow.sprint.title}</h2>
						<span class="text-sm text-text-muted" data-rest>
							残り {fmt(rest)}h
							{flow.now.deferred > 0 && `（うち見送り ${fmt(flow.now.deferred)}h）`}
							{flow.now.openUnestimated > 0 && ` ＋ 見積なし ${flow.now.openUnestimated}件`}
						</span>
						<a
							href={`/review?sprint=${flow.sprint.number}`}
							class="ml-auto text-sm text-accent no-underline hover:underline"
						>
							レビュー用
						</a>
					</div>
					<Burndown days={flow.days} />
				</div>
				<div class="min-w-0">
					<h2 class="m-0 mb-3 text-base font-semibold text-text-base">ベロシティ</h2>
					<Velocity v={flow.velocity} current={flow.sprint.number} />
				</div>
			</div>
			{pbis.length > 0 && (
				<div class="mt-8">
					<h2 class="m-0 mb-3 text-base font-semibold text-text-base">PBI</h2>
					<PbiRows pbis={pbis} names={names} />
				</div>
			)}
		</section>
	);
}

/** Shows the active school sprint's panel; nothing for other projects or when it can't load. */
export default function SchoolSprintPanel({
	projectKey,
	sprintId,
	workspaceSlug,
}: {
	projectKey: string | undefined;
	sprintId: string | undefined;
	workspaceSlug?: string;
}) {
	const [flow, setFlow] = useState<SchoolFlow | null>(null);
	useEffect(() => {
		setFlow(null);
		if (projectKey !== SCHOOL_PROJECT_KEY || !sprintId) return;
		let live = true;
		apiFetch<SchoolFlow>(`/api/school/scrum/flow?sprintId=${encodeURIComponent(sprintId)}`, {
			workspaceSlug,
		})
			.then((f) => live && setFlow(f))
			.catch(() => undefined);
		return () => {
			live = false;
		};
	}, [projectKey, sprintId, workspaceSlug]);
	return flow ? <SchoolSprintView flow={flow} /> : null;
}
