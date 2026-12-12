// The sprint review's one-page summary (fork-only), opened from the school panel on the Sprints page.
// View-only: the sprint's PBIs (完了・進行中・見送り), SP and velocity, the hours burndown, and a filter
// by genre and person. Data: GET /api/school/scrum/flow and GET /api/school/scrum?sprint=N; names and
// icons from the daily's members when they load.
import { useEffect, useMemo, useState } from "preact/hooks";
import { apiFetch } from "../../utils/api-client";
import { Burndown, type SchoolFlow, Velocity } from "../scrum/SchoolSprintPanel";
import {
	applyFilter,
	type Filter,
	filterChoices,
	GROUP_LABEL,
	type Group,
	type ReviewRow,
	type ReviewSnapshot,
	reviewRows,
	reviewTotals,
} from "./model";

interface Person {
	name: string;
	avatar: string | null;
}
interface Props {
	workspaceSlug?: string;
}

const fmt = (n: number) => String(Math.round(n * 10) / 10);
const md = (d: string | null) => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : "");
const GROUPS: Group[] = ["done", "doing", "dropped"];

function readSprint(): number | undefined {
	if (typeof window === "undefined") return undefined;
	const n = Number(new URLSearchParams(window.location.search).get("sprint"));
	return Number.isInteger(n) && n > 0 ? n : undefined;
}

function Chip({
	on,
	onClick,
	children,
}: {
	on: boolean;
	onClick: () => void;
	children: preact.ComponentChildren;
}) {
	return (
		<button
			type="button"
			aria-pressed={on}
			onClick={onClick}
			class={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-sm border-0 cursor-pointer ${
				on ? "bg-accent text-on-accent" : "bg-surface text-text-base hover:bg-border"
			}`}
		>
			{children}
		</button>
	);
}

function Face({ person, login }: { person: Person | undefined; login: string }) {
	const name = person?.name ?? login;
	return person?.avatar ? (
		<img src={person.avatar} alt="" class="w-5 h-5 rounded-full" />
	) : (
		<span
			class="inline-flex items-center justify-center w-5 h-5 rounded-full bg-border text-[0.65rem]"
			aria-hidden="true"
		>
			{[...name][0]}
		</span>
	);
}

function Rows({ rows, people }: { rows: ReviewRow[]; people: Map<string, Person> }) {
	return (
		<ul class="m-0 p-0 list-none">
			{rows.map((r) => (
				<li
					key={r.item.id}
					data-pbi={r.item.ref ?? r.item.id}
					class="grid grid-cols-[5rem_1fr_auto_auto_3.5rem] items-center gap-3 py-2"
				>
					<span class="text-sm text-text-muted truncate">{r.item.ref ?? `#${r.item.id}`}</span>
					<span class="min-w-0">
						<span class="text-text-base">{r.item.title}</span>
						{r.group === "doing" && (
							<span class="ml-2 text-xs text-text-muted">
								{r.item.status}
								{r.tasks > 0 && ` ・ タスク ${r.tasksDone}/${r.tasks}`}
							</span>
						)}
					</span>
					<span class="text-xs text-text-muted">{r.item.genre ?? ""}</span>
					<span class="flex items-center gap-1">
						{r.item.assignees.map((a) => (
							<span key={a} title={people.get(a.toLowerCase())?.name ?? a}>
								<Face person={people.get(a.toLowerCase())} login={a} />
							</span>
						))}
					</span>
					<span class="text-right tabular-nums text-text-base">
						{typeof r.item.points === "number" ? `${fmt(r.item.points)} SP` : "—"}
					</span>
				</li>
			))}
		</ul>
	);
}

export function SprintReviewView({
	flow,
	snap,
	people,
}: {
	flow: SchoolFlow;
	snap: ReviewSnapshot;
	people: Map<string, Person>;
}) {
	const [filter, setFilter] = useState<Filter>({ genre: null, person: null });
	const all = useMemo(() => reviewRows(snap, flow.sprint.number), [snap, flow.sprint.number]);
	const rows = applyFilter(all, filter);
	const totals = reviewTotals(rows);
	const choices = filterChoices(all);
	const sprint = snap.sprints.find((s) => s.number === flow.sprint.number);
	const filtered = filter.genre !== null || filter.person !== null;
	return (
		<div class="max-w-6xl mx-auto px-6 py-8">
			<header class="flex items-baseline gap-3 flex-wrap">
				<h1 class="m-0 text-xl font-semibold text-text-base">{flow.sprint.title}</h1>
				<span class="text-sm text-text-muted">
					{md(flow.sprint.start)}〜{md(flow.sprint.review)}
				</span>
			</header>
			{sprint?.goal && <p class="mt-2 mb-0 text-text-base whitespace-pre-line">{sprint.goal}</p>}

			<dl class="mt-6 mb-0 flex flex-wrap gap-x-10 gap-y-3" data-totals>
				<div>
					<dt class="text-xs text-text-muted">完了 SP</dt>
					<dd class="m-0 text-2xl font-semibold tabular-nums text-text-base">
						{fmt(totals.done)}
						<span class="text-base font-normal text-text-muted"> / {fmt(totals.planned)}</span>
					</dd>
				</div>
				{!filtered && flow.velocity.average !== null && (
					<div>
						<dt class="text-xs text-text-muted">ベロシティの平均（直近 3）</dt>
						<dd class="m-0 text-2xl font-semibold tabular-nums text-text-base">
							{fmt(flow.velocity.average)}
						</dd>
					</div>
				)}
				{GROUPS.map((g) => (
					<div key={g}>
						<dt class="text-xs text-text-muted">{GROUP_LABEL[g]}</dt>
						<dd class="m-0 text-2xl font-semibold tabular-nums text-text-base" data-count={g}>
							{totals.count[g]}
						</dd>
					</div>
				))}
				{totals.unpointed > 0 && (
					<div>
						<dt class="text-xs text-text-muted">SP なし</dt>
						<dd class="m-0 text-2xl font-semibold tabular-nums text-text-muted">
							{totals.unpointed}
						</dd>
					</div>
				)}
			</dl>

			<div class="mt-8 grid gap-8 lg:grid-cols-[3fr_2fr]">
				<section class="min-w-0" aria-label="バーンダウン">
					<h2 class="m-0 mb-3 text-base font-semibold text-text-base">
						バーンダウン
						<span class="ml-3 text-sm font-normal text-text-muted">
							残り {fmt(flow.now.remaining + flow.now.deferred)}h
						</span>
					</h2>
					<Burndown days={flow.days} />
				</section>
				<section class="min-w-0" aria-label="ベロシティ">
					<h2 class="m-0 mb-3 text-base font-semibold text-text-base">ベロシティ</h2>
					<Velocity v={flow.velocity} current={flow.sprint.number} />
				</section>
			</div>

			{(choices.genres.length > 1 || choices.people.length > 1) && (
				<fieldset
					class="mt-8 m-0 p-0 border-0 flex flex-wrap items-center gap-2"
					aria-label="絞り込み"
				>
					{choices.genres.map((g) => (
						<Chip
							key={g}
							on={filter.genre === g}
							onClick={() => setFilter((f) => ({ ...f, genre: f.genre === g ? null : g }))}
						>
							{g}
						</Chip>
					))}
					{choices.genres.length > 0 && choices.people.length > 0 && <span class="w-3" />}
					{choices.people.map((p) => (
						<Chip
							key={p}
							on={filter.person === p}
							onClick={() => setFilter((f) => ({ ...f, person: f.person === p ? null : p }))}
						>
							<Face person={people.get(p.toLowerCase())} login={p} />
							{people.get(p.toLowerCase())?.name ?? p}
						</Chip>
					))}
				</fieldset>
			)}

			{GROUPS.map((g) => {
				const in_ = rows.filter((r) => r.group === g);
				if (!in_.length) return null;
				const sp = in_.reduce((a, r) => a + (r.item.points ?? 0), 0);
				return (
					<section key={g} class="mt-8" data-group={g}>
						<h2 class="m-0 mb-1 text-base font-semibold text-text-base">
							{GROUP_LABEL[g]}
							<span class="ml-3 text-sm font-normal text-text-muted">
								{in_.length}件 ・ {fmt(sp)} SP
							</span>
						</h2>
						<Rows rows={in_} people={people} />
					</section>
				);
			})}
			{rows.length === 0 && <p class="mt-8 text-text-muted">この Sprint の PBI はありません。</p>}
		</div>
	);
}

export default function SprintReview({ workspaceSlug }: Props) {
	const [data, setData] = useState<{ flow: SchoolFlow; snap: ReviewSnapshot } | null>(null);
	const [people, setPeople] = useState(new Map<string, Person>());
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		const n = readSprint();
		(async () => {
			const flow = await apiFetch<SchoolFlow>(`/api/school/scrum/flow${n ? `?sprint=${n}` : ""}`, {
				workspaceSlug,
			});
			const snap = await apiFetch<ReviewSnapshot>(
				`/api/school/scrum?sprint=${flow.sprint.number}`,
				{ workspaceSlug }
			);
			setData({ flow, snap });
		})().catch((e) => setError(e instanceof Error ? e.message : String(e)));
		apiFetch<{ members: { userId: string; name: string; avatar: string | null }[] }>(
			"/api/school/daily",
			{ workspaceSlug }
		)
			.then((d) =>
				setPeople(
					new Map(
						d.members
							.filter((m) => m.userId.startsWith("gh:"))
							.map((m) => [m.userId.slice(3).toLowerCase(), { name: m.name, avatar: m.avatar }])
					)
				)
			)
			.catch(() => undefined);
	}, [workspaceSlug]);
	if (error) return <p class="p-8 text-text-muted">{error}</p>;
	if (!data) return <div class="p-8" aria-busy="true" />;
	return <SprintReviewView flow={data.flow} snap={data.snap} people={people} />;
}
