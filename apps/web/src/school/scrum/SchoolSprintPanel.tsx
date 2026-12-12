// The school sprint's numbers on the Sprints page (project SCRUM only): the hours burndown
// by school day (範囲 = scope with dropped work, 済み = done), the velocity with its
// 3-sprint average, and each PBI's weights now and at sprint start. View-only: the bot
// writes through /bot/scrum. Data: GET /api/school/scrum/flow (apps/api/src/school/scrum/flow.ts).
import { useEffect, useState } from "preact/hooks";
import { apiFetch } from "../../utils/api-client";

export const SCHOOL_PROJECT_KEY = "SCRUM";

interface Weight {
	login: string;
	share: number;
}
export interface FlowDay {
	date: string;
	day: number;
	total: number | null;
	done: number | null;
	remaining: number | null;
	deferred: number | null;
	openUnestimated: number | null;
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
	}[];
}

// Drawn about as wide as it is shown at PC width, so the labels stay near 12px.
const W = 900;
const H = 280;
const PAD = { l: 52, r: 24, t: 12, b: 28 };
const SEGMENT_COLORS = [
	"var(--color-chart-seq-3)",
	"var(--color-chart-secondary)",
	"var(--color-chart-seq-1)",
	"var(--color-status-done)",
	"var(--color-chart-seq-4)",
	"var(--color-chart-seq-2)",
];
const fmt = (n: number) => String(Math.round(n * 10) / 10);
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/** Polyline paths, broken where a day has no value (never drawn as 0). */
function paths(values: (number | null)[], x: (i: number) => number, y: (v: number) => number) {
	const out: string[] = [];
	let cur = "";
	values.forEach((v, i) => {
		if (v === null) {
			if (cur) out.push(cur);
			cur = "";
			return;
		}
		cur += `${cur ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
	});
	if (cur) out.push(cur);
	return out;
}

export function Burndown({ days }: { days: FlowDay[] }) {
	const scope = days.map((d) => (d.total === null ? null : d.total + (d.deferred ?? 0)));
	const done = days.map((d) => d.done);
	// A round top (10, 20, 50, 100, 200, ... steps of a quarter) so the ticks read as whole hours.
	const top = Math.max(1, ...scope.map((v) => v ?? 0));
	const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500].find((s) => top / s <= 4) ?? 1000;
	const max = Math.ceil(top / step) * step;
	const n = Math.max(days.length - 1, 1);
	const x = (i: number) => PAD.l + (i / n) * (W - PAD.l - PAD.r);
	const y = (v: number) => PAD.t + (1 - v / max) * (H - PAD.t - PAD.b);
	const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step);
	const series = [
		{ key: "scope", label: "範囲", color: "var(--color-accent)", values: scope },
		{ key: "done", label: "済み", color: "var(--color-status-done)", values: done },
	];
	return (
		<div>
			<svg
				viewBox={`0 0 ${W} ${H}`}
				class="w-full h-auto"
				role="img"
				aria-label="バーンダウン（時間）"
			>
				{ticks.map((t) => (
					<g key={t}>
						<line
							x1={PAD.l}
							x2={W - PAD.r}
							y1={y(t)}
							y2={y(t)}
							stroke="var(--color-border)"
							stroke-width="1"
						/>
						<text
							x={PAD.l - 6}
							y={y(t) + 4}
							text-anchor="end"
							font-size="12"
							fill="var(--color-text-muted)"
						>
							{fmt(t)}h
						</text>
					</g>
				))}
				{days.map((d, i) => (
					<text
						key={d.date}
						x={x(i)}
						y={H - 6}
						text-anchor="middle"
						font-size="12"
						fill="var(--color-text-muted)"
					>
						{md(d.date)}
					</text>
				))}
				{series.map((s) =>
					paths(s.values, x, y).map((p) => (
						<path
							key={`${s.key}${p}`}
							d={p}
							fill="none"
							stroke={s.color}
							stroke-width="2"
							data-series={s.key}
						/>
					))
				)}
				{series.map((s) =>
					s.values.map((v, i) =>
						v === null ? null : (
							<circle key={`${s.key}${days[i].date}`} cx={x(i)} cy={y(v)} r="3" fill={s.color}>
								<title>{`${md(days[i].date)} ${s.label} ${fmt(v)}h`}</title>
							</circle>
						)
					)
				)}
			</svg>
			<div class="mt-2 flex gap-4 text-xs text-text-muted">
				{series.map((s) => (
					<span key={s.key} class="inline-flex items-center gap-1">
						<span class="inline-block w-3 h-[2px]" style={{ background: s.color }} />
						{s.label}
					</span>
				))}
			</div>
		</div>
	);
}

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
	muted,
}: {
	weights: Weight[];
	colors: Map<string, string>;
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
					title={`${w.login} ${fmt(w.share)}%`}
				>
					{w.login} {fmt(w.share)}%
				</div>
			))}
		</div>
	);
}

const PR_STATES = [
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

function Weights({ pbis }: { pbis: SchoolFlow["pbis"] }) {
	const colors = new Map<string, string>();
	for (const p of pbis)
		for (const w of [...p.weights, ...(p.start ?? [])])
			if (!colors.has(w.login))
				colors.set(w.login, SEGMENT_COLORS[colors.size % SEGMENT_COLORS.length]);
	return (
		<div
			class="grid gap-y-2 gap-x-4 items-center"
			style={{ gridTemplateColumns: "minmax(0,2fr) 3rem 5rem minmax(0,3fr)" }}
		>
			{pbis.map((p) => {
				const changed = p.start !== null && p.start.length > 0 && !sameWeights(p.start, p.weights);
				return (
					<div key={p.id} class="contents" data-pbi={p.ref ?? p.id}>
						<div class="text-sm text-text-base truncate" title={p.title}>
							{p.title}
						</div>
						<div class="text-xs text-text-muted text-right">
							{p.points === null ? "—" : `${fmt(p.points)} SP`}
						</div>
						<PrCounts prs={p.prs} />
						<div class="flex flex-col gap-1">
							<WeightBar weights={p.weights} colors={colors} />
							{changed && (
								<div class="flex items-center gap-2" data-start>
									<span class="text-[0.65rem] text-text-muted shrink-0">開始</span>
									<WeightBar weights={p.start ?? []} colors={colors} muted />
								</div>
							)}
						</div>
					</div>
				);
			})}
		</div>
	);
}

export function SchoolSprintView({ flow }: { flow: SchoolFlow }) {
	const rest = flow.now.remaining + flow.now.deferred;
	return (
		<section class="mt-8 p-5 bg-surface rounded-lg" aria-label={flow.sprint.title}>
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
			{flow.pbis.length > 0 && (
				<div class="mt-8">
					<h2 class="m-0 mb-3 text-base font-semibold text-text-base">重み</h2>
					<Weights pbis={flow.pbis} />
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
