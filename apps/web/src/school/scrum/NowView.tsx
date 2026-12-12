// 今: the sprint's state in one colour and one sentence, then where each genre stands and
// what needs a look (waiting for an answer, not started). The board's 今 screen.

import type { SchoolFilter } from "./filters";
import { GENRE_COLORS, GENRES, nameOf, subject } from "./filters";
import {
	elapsed,
	HEALTH,
	health,
	outlook,
	type PbiView,
	type SchoolData,
	sprintPbis,
} from "./model";

const f1 = (n: number) => String(Math.round(n * 10) / 10);

export function NowView({
	data,
	filter,
	today,
}: {
	data: SchoolData;
	filter: SchoolFilter;
	today: string;
}) {
	const { snap, flow } = data;
	const names = flow.names ?? {};
	const pbis = sprintPbis(snap, flow.sprint.number, filter);
	const total = pbis.reduce((a, p) => a + p.total, 0);
	const left = pbis.reduce((a, p) => a + p.left, 0);
	const el = elapsed(flow.days, today);
	const h = health(total, left, el);
	const say = outlook(total, left, el);
	const finished = pbis.filter((p) => p.finished).length;
	const waiting = pbis.filter((p) => p.waiting.length && !p.finished);
	const untouched = pbis.filter((p) => !p.started && !p.finished);
	const who = (p: PbiView) => p.people.map((l) => nameOf(names, l)).join("・");
	return (
		<div class="grid gap-6 lg:grid-cols-[3fr_2fr]" data-view="now">
			<div class="flex flex-col gap-6 min-w-0">
				<section class="p-5 bg-surface rounded-lg">
					<div class="flex items-center gap-3">
						{h && (
							<span
								class="inline-flex items-center gap-2 text-base font-semibold"
								style={{ color: HEALTH[h].color }}
								data-health={h}
							>
								<span
									class="inline-block w-3 h-3 rounded-full"
									style={{ background: HEALTH[h].color }}
								/>
								{HEALTH[h].label}
							</span>
						)}
						<span class="text-sm text-text-muted">
							{flow.sprint.title}
							{el ? `　${Math.min(el.done + 1, el.total)} 日目 / ${el.total}` : ""}
						</span>
					</div>
					{el && (
						<div class="flex gap-1 mt-3" aria-hidden="true">
							{Array.from({ length: el.total }, (_, i) => (
								<i
									key={i}
									class={`h-1.5 flex-1 rounded-full ${i < el.done ? "bg-accent" : i === el.done ? "bg-accent opacity-40" : "bg-velocity-bar-bg"}`}
								/>
							))}
						</div>
					)}
					{say && (
						<p class="mt-3 mb-0 text-base text-text-base" data-say>
							{say}
						</p>
					)}
					<div class="mt-4 grid grid-cols-4 gap-4">
						{[
							[el ? `${Math.max(0, el.total - el.done)} 日` : "—", "残り日数"],
							[`${f1(left)}h`, `残り時間（全体 ${f1(total)}h）`],
							[`${finished} / ${pbis.length}`, "終わった PBI"],
							[String(waiting.length), "返事待ちの PBI"],
						].map(([v, k]) => (
							<div key={k}>
								<div class="text-xl font-semibold text-text-base">{v}</div>
								<div class="text-xs text-text-muted">{k}</div>
							</div>
						))}
					</div>
				</section>
				<section class="p-5 bg-surface rounded-lg">
					<h2 class="m-0 mb-3 text-base font-semibold text-text-base">ジャンルごとの進み</h2>
					<div class="flex flex-col gap-3">
						{[...GENRES, null].map((g) => {
							const ys = pbis.filter((p) => (p.pbi.genre ?? null) === g);
							if (!ys.length) return null;
							const t = ys.reduce((a, p) => a + p.total, 0);
							const l = ys.reduce((a, p) => a + p.left, 0);
							return (
								<div key={g ?? "none"} class="grid grid-cols-[6rem_1fr_6rem] items-center gap-3">
									<span class="text-sm text-text-base inline-flex items-center gap-2">
										<span
											class="inline-block w-2 h-2 rounded-full"
											style={{ background: g ? GENRE_COLORS[g] : "var(--color-border)" }}
										/>
										{g ?? "未設定"}
									</span>
									<div class="h-2 rounded-full bg-velocity-bar-bg overflow-hidden">
										<div
											class="h-full bg-status-done opacity-80"
											style={{ width: `${t ? ((t - l) / t) * 100 : 0}%` }}
										/>
									</div>
									<span class="text-xs text-text-muted text-right">残り {f1(l)}h</span>
								</div>
							);
						})}
					</div>
				</section>
			</div>
			<section class="p-5 bg-surface rounded-lg min-w-0 self-start">
				<h2 class="m-0 mb-3 text-base font-semibold text-text-base">
					見てほしい物
					{waiting.length + untouched.length ? `（${waiting.length + untouched.length}）` : ""}
				</h2>
				{waiting.length + untouched.length === 0 ? (
					<p class="m-0 text-sm text-text-muted">ありません</p>
				) : (
					<ul class="m-0 p-0 list-none flex flex-col gap-2" data-attention>
						{waiting.map((p) => (
							<li key={p.pbi.id} class="text-sm">
								<b class="font-semibold">{subject(p.pbi.title)}</b>：返事待ち
								<div class="text-xs text-text-muted">
									{who(p)} ／ 残り {f1(p.left)}h
								</div>
							</li>
						))}
						{untouched.map((p) => (
							<li key={p.pbi.id} class="text-sm">
								<b class="font-semibold">{subject(p.pbi.title)}</b>：まだ手が付いていない
								<div class="text-xs text-text-muted">
									{who(p)} ／ {f1(p.left)}h
								</div>
							</li>
						))}
					</ul>
				)}
			</section>
		</div>
	);
}
