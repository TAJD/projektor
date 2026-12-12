// ひと: per person, what they hold in the current sprint (PBIs, Tasks done / all, hours left)
// and the PRs on that work. A Task's hours are split equally among its assignees (or the
// PBI's when the Task has none), the board's rule. No ranking or comparison between people.
import { nameOf, type SchoolFilter, subject } from "./filters";
import { complete, hours, type PbiView, type PrRef, type Snapshot, sprintPbis } from "./model";
import { PR_STATES } from "./SchoolSprintPanel";

const f1 = (n: number) => String(Math.round(n * 10) / 10);

interface Held {
	view: PbiView;
	tasks: number;
	done: number;
	left: number;
}
interface Person {
	login: string | null;
	total: number;
	left: number;
	pbis: Map<string | number, Held>;
	prs: Map<string, PrRef>;
}

export function people(snap: Snapshot, sprint: number, filter: SchoolFilter): Person[] {
	const rows = new Map<string | null, Person>();
	const row = (login: string | null) => {
		let r = rows.get(login);
		if (!r) {
			r = { login, total: 0, left: 0, pbis: new Map(), prs: new Map() };
			rows.set(login, r);
		}
		return r;
	};
	const addPrs = (r: Person, prs?: PrRef[]) => {
		for (const pr of prs ?? []) r.prs.set(`${pr.repo}#${pr.number}`, pr);
	};
	for (const view of sprintPbis(snap, sprint, { ...filter, who: null })) {
		const owners = view.pbi.assignees.map((l) => l.toLowerCase());
		for (const t of view.tasks) {
			const who = (t.assignees.length ? t.assignees.map((l) => l.toLowerCase()) : owners) as (
				| string
				| null
			)[];
			const share = hours(t) / Math.max(1, who.length);
			for (const login of who.length ? who : [null]) {
				const r = row(login);
				r.total += share;
				if (!complete(t)) r.left += share;
				const key = view.pbi.ref ?? view.pbi.id;
				const h = r.pbis.get(key) ?? { view, tasks: 0, done: 0, left: 0 };
				h.tasks++;
				if (complete(t)) h.done++;
				else h.left += share;
				r.pbis.set(key, h);
				addPrs(r, t.prs);
			}
		}
		for (const login of owners) {
			const r = row(login);
			const key = view.pbi.ref ?? view.pbi.id;
			if (!r.pbis.has(key)) r.pbis.set(key, { view, tasks: 0, done: 0, left: 0 });
			addPrs(r, view.pbi.prs);
		}
	}
	return [...rows.values()]
		.filter((r) => !filter.who || r.login === filter.who)
		.sort((a, b) => (!a.login ? 1 : !b.login ? -1 : a.login.localeCompare(b.login)));
}

const prColor = (s: PrRef["state"]) => PR_STATES.find((p) => p.key === s)?.color;

export function PeopleView({
	snap,
	sprint,
	filter,
	names,
}: {
	snap: Snapshot;
	sprint: number;
	filter: SchoolFilter;
	names: Record<string, string>;
}) {
	const list = people(snap, sprint, filter);
	if (!list.length) return <p class="m-0 text-sm text-text-muted">担当のある PBI はありません</p>;
	return (
		<div class="grid gap-4 grid-cols-[repeat(auto-fill,minmax(22rem,1fr))]" data-view="people">
			{list.map((r) => (
				<section
					key={r.login ?? "-"}
					class="p-5 bg-surface rounded-lg min-w-0"
					data-person={r.login ?? ""}
				>
					<div class="flex items-baseline gap-3">
						<h2 class="m-0 text-base font-semibold text-text-base">
							{r.login ? nameOf(names, r.login) : "担当なし"}
						</h2>
						<span class="ml-auto text-sm text-text-muted">残り {f1(r.left)}h</span>
					</div>
					<div
						class="mt-2 h-1.5 rounded-full bg-velocity-bar-bg overflow-hidden"
						role="img"
						aria-label={`済み ${f1(r.total - r.left)}h / ${f1(r.total)}h`}
					>
						<div
							class="h-full bg-status-done opacity-80"
							style={{ width: `${r.total ? ((r.total - r.left) / r.total) * 100 : 0}%` }}
						/>
					</div>
					<ul class="m-0 mt-3 p-0 list-none flex flex-col gap-1.5">
						{[...r.pbis.values()].map((h) => (
							<li key={h.view.pbi.id} class="flex items-center gap-2 text-sm min-w-0">
								<span class="truncate text-text-base">{subject(h.view.pbi.title)}</span>
								<span class="ml-auto shrink-0 text-xs text-text-muted">
									{h.tasks ? `Task ${h.done}/${h.tasks}　` : ""}
									{h.left ? `残り ${f1(h.left)}h` : h.tasks ? "済み" : ""}
								</span>
							</li>
						))}
					</ul>
					{r.prs.size > 0 && (
						<div class="mt-3 flex flex-wrap gap-x-3 gap-y-1" data-prs={r.prs.size}>
							{[...r.prs.values()].map((pr) => (
								<a
									key={`${pr.repo}#${pr.number}`}
									href={`https://github.com/${pr.repo}/pull/${pr.number}`}
									target="_blank"
									rel="noreferrer"
									class="inline-flex items-center gap-1 text-xs text-text-muted no-underline hover:underline"
								>
									<span
										class="inline-block w-2 h-2 rounded-full"
										style={{ background: prColor(pr.state) }}
									/>
									#{pr.number}
								</a>
							))}
						</div>
					)}
				</section>
			))}
		</div>
	);
}
