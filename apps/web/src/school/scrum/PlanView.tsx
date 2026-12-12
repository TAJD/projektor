// 予定: the master schedule on one time axis, from the current sprint's start to 2/8 (or the
// last plan entry): sprint periods, the plan's bands and milestones per genre, and today.
// The board's 予定 screen (ideaboost-whiteboard web/views.js viewPlan).
import { GENRE_COLORS, GENRES, type SchoolFilter, subject } from "./filters";
import { dropped, type Snapshot } from "./model";

export const PLAN_END = "2027-02-08";
const dayNum = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const ROW = 28;
/** The plan's lane for the sprint calendar (school_plan.lane). */
const SPRINT = "スプリント";

interface Band {
	start: string;
	end: string;
	label: string;
	title: string;
	/** A sprint that is not the current one: drawn faint. */
	faint?: boolean;
	row?: number;
}

export function PlanView({
	snap,
	filter,
	today,
	current,
}: {
	snap: Snapshot;
	filter: SchoolFilter;
	today: string;
	current: number | null;
}) {
	const sprints = snap.sprints.filter((s) => s.start && s.review) as {
		number: number;
		title: string;
		start: string;
		review: string;
	}[];
	const now = sprints.find((s) => s.number === current);
	const from = now?.start ?? today;
	const last = [PLAN_END, ...snap.plan.map((e) => e.end ?? e.start)].sort().at(-1) as string;
	const span = Math.max(14, dayNum(last) - dayNum(from) + 3);
	const pc = (d: string) => ((dayNum(d) - dayNum(from)) / span) * 100;
	const inside = (d: string) => dayNum(d) >= dayNum(from) && dayNum(d) <= dayNum(from) + span;
	const clip = (d: string) => (d < from ? from : d);

	const months: [string, string][] = [];
	for (let n = dayNum(from); n <= dayNum(from) + span; n++) {
		const d = new Date(n * 86_400_000).toISOString().slice(0, 10);
		if (d.endsWith("-01") || !months.length) months.push([d, `${Number(d.slice(5, 7))}月`]);
	}

	const lanes = [SPRINT, ...GENRES.filter((g) => !filter.genre || g === filter.genre)];
	return (
		<div
			class="p-5 bg-surface rounded-lg"
			data-view="plan"
			role="img"
			aria-label={`予定 ${md(from)}〜${md(last)}`}
		>
			<div class="grid grid-cols-[7rem_1fr] mb-1">
				<span />
				<div class="relative h-5">
					{months.map(([d, t]) => (
						<b
							key={d}
							class="absolute text-xs font-medium text-text-muted"
							style={{ left: `${pc(d)}%` }}
						>
							{t}
						</b>
					))}
				</div>
			</div>
			{lanes.map((lane) => {
				const bands: Band[] = [];
				const marks = snap.plan.filter((e) => e.lane === lane && !e.end && inside(e.start));
				if (lane === SPRINT) {
					// The last sprint ends on the day this one starts (its review is our planning day):
					// leave it out rather than draw a one-day stub that pushes this sprint down a row.
					for (const s of sprints)
						if (s.review > from)
							bands.push({
								start: clip(s.start),
								end: s.review,
								label: s.title.replace(/^Sprint\s*/i, "S"),
								title: s.title,
								faint: s !== now,
							});
				} else {
					const ys = snap.pbis.filter(
						(p) => p.sprint === current && p.genre === lane && !dropped(p)
					);
					if (now && ys.length)
						bands.push({
							start: now.start,
							end: now.review,
							label: `${ys.length} 件`,
							title: ys.map((p) => subject(p.title)).join("・"),
						});
				}
				for (const e of snap.plan)
					if (e.lane === lane && e.end && e.end >= from)
						bands.push({ start: clip(e.start), end: e.end, label: e.title, title: e.title });
				const rows: string[] = [];
				for (const b of bands.sort((a, b) => a.start.localeCompare(b.start))) {
					let r = rows.findIndex((end) => end < b.start);
					if (r < 0) r = rows.push("") - 1;
					rows[r] = b.end;
					b.row = r;
				}
				const height = Math.max(1, rows.length) * ROW + (marks.length ? 22 : 8);
				const color = lane === SPRINT ? "var(--color-accent)" : GENRE_COLORS[lane];
				return (
					<div key={lane} class="grid grid-cols-[7rem_1fr] items-start" data-lane={lane}>
						<span class="pt-1.5 text-sm text-text-base inline-flex items-center gap-2">
							{lane !== SPRINT && (
								<span class="inline-block w-2 h-2 rounded-full" style={{ background: color }} />
							)}
							{lane}
						</span>
						<div class="relative" style={{ height: `${height}px` }}>
							{bands.map((b) => {
								const left = pc(b.start);
								const width = Math.max(0.6, pc(b.end) - left + 100 / span);
								const fits = width * 12 >= [...b.label].length * 12 + 16;
								const top = 4 + (b.row ?? 0) * ROW;
								return (
									<>
										<div
											key={`${b.start}${b.title}`}
											class="absolute h-5 rounded text-[0.7rem] leading-5 px-1.5 overflow-hidden whitespace-nowrap"
											style={{
												left: `${left}%`,
												width: `${width}%`,
												top: `${top}px`,
												background: color,
												opacity: b.faint ? 0.35 : 0.85,
												color: "white",
											}}
											title={`${b.title}（${md(b.start)}〜${md(b.end)}）`}
										>
											{fits ? b.label : ""}
										</div>
										{!fits && (
											<span
												class="absolute text-[0.7rem] leading-5 text-text-muted whitespace-nowrap"
												style={{ left: `calc(${left + width}% + 6px)`, top: `${top}px` }}
											>
												{b.label}
											</span>
										)}
									</>
								);
							})}
							{marks.map((e) => (
								<div
									key={e.ref}
									class="absolute flex items-center gap-1 text-[0.7rem] text-text-base whitespace-nowrap"
									style={{ left: `${pc(e.start) + 50 / span}%`, bottom: "2px" }}
									data-milestone
								>
									<i class="inline-block w-2 h-2 rotate-45" style={{ background: color }} />
									{e.title} {md(e.start)}
								</div>
							))}
							{inside(today) && (
								<u
									class="absolute top-0 bottom-0 w-px bg-danger-text no-underline"
									style={{
										left: `${pc(today) + 50 / span}%`,
										background: "var(--color-danger-text, #dc2626)",
									}}
									aria-hidden="true"
								/>
							)}
						</div>
					</div>
				);
			})}
		</div>
	);
}
