// The sprint review's one-page summary (fork-only), opened from the school panel on the Sprints page.
// The sprint's PBIs (完了・進行中・見送り), SP and velocity, the hours burndown (the Sprints page's
// Burndown), a filter by genre and person, each PBI's demo goal (from its body), the Tasks left with
// their reasons, the reflection (good / change: the bot copies it, or a person writes it once at the
// review) and one copy for the slides. Data: GET /api/school/scrum/flow, GET /api/school/scrum?sprint=N
// &body=1 and GET /api/school/review/notes; names and icons from the daily's members when they load.
import { useEffect, useMemo, useState } from "preact/hooks";
import { apiFetch } from "../../utils/api-client";
import { Burndown } from "../scrum/Burndown";
import { type SchoolFlow, Velocity } from "../scrum/SchoolSprintPanel";
import { Trail } from "../scrum/trail";
import { copyReview, REFLECTION } from "./copy";
import { demoGoals, plainChecks } from "./goals";
import {
	applyFilter,
	type Filter,
	filterChoices,
	GROUP_LABEL,
	type Group,
	pbiKey,
	type ReviewRow,
	type ReviewSnapshot,
	remainingTasks,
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
export interface Notes {
	notes: Record<string, { text: string; revision: string }>;
	canWrite: boolean;
}

/** One reflection field: the text, or for a member a plain box saved when they leave it. */
function Reflection({
	field,
	label,
	notes,
	save,
}: {
	field: string;
	label: string;
	notes: Notes | null;
	save?: (field: string, text: string) => void;
}) {
	const text = notes?.notes[field]?.text ?? "";
	return (
		<div class="min-w-0">
			<h3 class="m-0 mb-2 text-sm font-semibold text-text-base">{label}</h3>
			{notes?.canWrite && save ? (
				<textarea
					key={notes.notes[field]?.revision ?? "0"}
					class="w-full min-h-24 p-3 rounded-lg bg-surface text-text-base border-0 resize-y font-[inherit]"
					aria-label={label}
					defaultValue={text}
					onBlur={(e) => {
						const v = (e.target as HTMLTextAreaElement).value;
						if (v !== text) save(field, v);
					}}
				/>
			) : (
				<p class="m-0 whitespace-pre-line text-text-base">{text}</p>
			)}
		</div>
	);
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

function Rows({
	rows,
	people,
	trail,
}: {
	rows: ReviewRow[];
	people: Map<string, Person>;
	/** The PBI's PRs (its own and its Tasks') from the flow, by PBI number. */
	trail: Map<number, SchoolFlow["pbis"][number]>;
}) {
	return (
		<ul class="m-0 p-0 list-none">
			{rows.map((r) => (
				<li
					key={r.item.id}
					data-pbi={r.item.ref ?? r.item.id}
					class="grid grid-cols-[5rem_1fr_auto_auto_6rem_3.5rem] items-center gap-3 py-2"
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
					<Trail prs={trail.get(r.item.id)?.prs} tasks={r.tasks} />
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
	notes = null,
	save,
}: {
	flow: SchoolFlow;
	snap: ReviewSnapshot;
	people: Map<string, Person>;
	notes?: Notes | null;
	save?: (field: string, text: string) => void;
}) {
	const [copied, setCopied] = useState("");
	const [filter, setFilter] = useState<Filter>({ genre: null, person: null });
	const all = useMemo(() => reviewRows(snap, flow.sprint.number), [snap, flow.sprint.number]);
	const rows = applyFilter(all, filter);
	const totals = reviewTotals(rows);
	const choices = filterChoices(all);
	const sprint = snap.sprints.find((s) => s.number === flow.sprint.number);
	const filtered = filter.genre !== null || filter.person !== null;
	const goals = new Map(all.map((r) => [pbiKey(r.item), demoGoals(r.item.body)]));
	const left = remainingTasks(snap, rows);
	const nameOf = (login: string) => people.get(login.toLowerCase())?.name ?? login;
	const copy = async () => {
		const allTotals = reviewTotals(all);
		const ok = await copyReview({
			title: flow.sprint.title,
			period: `${md(flow.sprint.start)}〜${md(flow.sprint.review)}`,
			goal: sprint?.goal ?? "",
			done: allTotals.done,
			planned: allTotals.planned,
			average: flow.velocity.average,
			rows: all,
			nameOf,
			goals,
			left: remainingTasks(snap, all),
			notes: Object.fromEntries(Object.entries(notes?.notes ?? {}).map(([k, v]) => [k, v.text])),
		});
		setCopied(ok ? "コピーしました" : "コピーできませんでした");
	};
	const withGoals = rows.filter((r) => r.group !== "dropped" && goals.get(pbiKey(r.item))?.length);
	const trail = useMemo(() => new Map(flow.pbis.map((p) => [p.id, p])), [flow.pbis]);
	return (
		<div class="max-w-6xl mx-auto px-6 py-8">
			<header class="flex items-baseline gap-3 flex-wrap">
				<h1 class="m-0 text-xl font-semibold text-text-base">{flow.sprint.title}</h1>
				<span class="text-sm text-text-muted">
					{md(flow.sprint.start)}〜{md(flow.sprint.review)}
				</span>
				<span class="ml-auto flex items-center gap-3">
					<span role="status" class="text-sm text-text-muted">
						{copied}
					</span>
					<button type="button" class="btn btn-sm btn-outline" onClick={copy}>
						スライド用にコピー
					</button>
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
						<Rows rows={in_} people={people} trail={trail} />
					</section>
				);
			})}
			{rows.length === 0 && <p class="mt-8 text-text-muted">この Sprint の PBI はありません。</p>}

			{withGoals.length > 0 && (
				<section class="mt-10" aria-label="デモゴール">
					<h2 class="m-0 mb-3 text-base font-semibold text-text-base">デモゴール</h2>
					<div class="grid gap-6 lg:grid-cols-2">
						{withGoals.map((r) => (
							<div key={r.item.id} class="min-w-0" data-goal={pbiKey(r.item)}>
								<h3 class="m-0 mb-1 text-sm font-semibold text-text-base">{r.item.title}</h3>
								{(goals.get(pbiKey(r.item)) ?? []).map((g) => (
									<div key={g.heading} class="mt-1">
										{g.heading && <div class="text-xs text-text-muted">{g.heading}</div>}
										<p class="m-0 whitespace-pre-line text-sm text-text-base">
											{plainChecks(g.text)}
										</p>
									</div>
								))}
							</div>
						))}
					</div>
				</section>
			)}

			{left.size > 0 && (
				<section class="mt-10" aria-label="残ったタスク">
					<h2 class="m-0 mb-3 text-base font-semibold text-text-base">残ったタスク</h2>
					<ul class="m-0 p-0 list-none">
						{[...left.values()].flat().map((t) => {
							const reason = notes?.notes[`reason:${t.ref ?? t.id}`]?.text;
							return (
								<li key={t.id} class="py-1 text-sm text-text-base">
									{t.title}
									<span class="ml-2 text-text-muted">{t.status}</span>
									{reason && <span class="ml-2 text-text-muted">— {reason}</span>}
								</li>
							);
						})}
					</ul>
				</section>
			)}

			<section class="mt-10 grid gap-6 lg:grid-cols-2" aria-label="反省">
				{REFLECTION.map(([field, label]) => (
					<Reflection key={field} field={field} label={label} notes={notes} save={save} />
				))}
			</section>
		</div>
	);
}

export default function SprintReview({ workspaceSlug }: Props) {
	const [data, setData] = useState<{ flow: SchoolFlow; snap: ReviewSnapshot } | null>(null);
	const [notes, setNotes] = useState<Notes | null>(null);
	const [people, setPeople] = useState(new Map<string, Person>());
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		const n = readSprint();
		(async () => {
			const flow = await apiFetch<SchoolFlow>(`/api/school/scrum/flow${n ? `?sprint=${n}` : ""}`, {
				workspaceSlug,
			});
			const snap = await apiFetch<ReviewSnapshot>(
				`/api/school/scrum?sprint=${flow.sprint.number}&body=1`,
				{ workspaceSlug }
			);
			setData({ flow, snap });
			setNotes(await readNotes(flow.sprint.number));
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
	const readNotes = (sprint: number) =>
		apiFetch<Notes>(`/api/school/review/notes?sprint=${sprint}`, { workspaceSlug })
			.then((n) => (n && typeof n.notes === "object" && n.notes ? n : null))
			.catch(() => null);
	/** Save one field on the revision this screen read; if someone else wrote first, show theirs. */
	const save = async (field: string, text: string) => {
		if (!data) return;
		const sprint = data.flow.sprint.number;
		const revision = notes?.notes[field]?.revision ?? "0";
		try {
			await apiFetch("/api/school/review/notes", {
				workspaceSlug,
				method: "POST",
				body: { ops: [{ op: "note", sprint, field, text, revision }] },
			});
		} catch {}
		setNotes(await readNotes(sprint));
	};
	if (error) return <p class="p-8 text-text-muted">{error}</p>;
	if (!data) return <div class="p-8" aria-busy="true" />;
	return (
		<SprintReviewView flow={data.flow} snap={data.snap} people={people} notes={notes} save={save} />
	);
}
