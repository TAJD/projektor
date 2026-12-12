// What every school screen shares: the genre / person filter (kept in the URL as ?genre= and
// ?who=, so it carries over between the Sprint page and the project's 今・予定・ひと), how a
// PBI's title is shortened to its subject, and how the importer's placeholder goal is hidden.
import { useEffect, useState } from "preact/hooks";

export const GENRES = ["ハッカソン", "アプリ", "発信", "その他"] as const;
export const GENRE_COLORS: Record<string, string> = {
	ハッカソン: "var(--color-chart-secondary)",
	アプリ: "var(--color-accent)",
	発信: "var(--color-status-done)",
	その他: "var(--color-text-muted)",
};

export interface SchoolFilter {
	genre: string | null;
	who: string | null;
}

const EVENT = "school-filter";

function readFilter(): SchoolFilter {
	if (typeof location === "undefined") return { genre: null, who: null };
	const q = new URLSearchParams(location.search);
	const genre = q.get("genre");
	return {
		genre: genre && (GENRES as readonly string[]).includes(genre) ? genre : null,
		who: q.get("who")?.toLowerCase() || null,
	};
}

/** The current filter; changing it rewrites the URL (no reload) and tells the other islands. */
export function useSchoolFilter(): [SchoolFilter, (next: SchoolFilter) => void] {
	const [filter, setFilter] = useState<SchoolFilter>(readFilter);
	useEffect(() => {
		const sync = () => setFilter(readFilter());
		addEventListener(EVENT, sync);
		addEventListener("popstate", sync);
		return () => {
			removeEventListener(EVENT, sync);
			removeEventListener("popstate", sync);
		};
	}, []);
	const set = (next: SchoolFilter) => {
		const url = new URL(location.href);
		for (const [k, v] of Object.entries(next))
			if (v) url.searchParams.set(k, v);
			else url.searchParams.delete(k);
		history.replaceState(history.state, "", url);
		dispatchEvent(new Event(EVENT));
	};
	return [filter, set];
}

/** Whether a PBI passes the filter: its genre, and anyone on it (assignees, Tasks', weights). */
export function passes(
	f: SchoolFilter,
	pbi: { genre?: string | null; people?: string[] }
): boolean {
	if (f.genre && (pbi.genre ?? null) !== f.genre) return false;
	if (f.who && !(pbi.people ?? []).includes(f.who)) return false;
	return true;
}

/** A PBI's subject: the part before the first "：" (the board's rule), else the whole title. */
export function subject(title: string): string {
	const m = /^(.{1,24}?)(?:：|: )/.exec(title || "");
	return m ? m[1] : title || "";
}

/**
 * A sprint goal without the importer's placeholder ("開始: … レビュー・デモ: …。 スプリント
 * 目標・デモする成果・対象Issueは未確定。"): the dates are shown elsewhere, and "未確定" says
 * nothing. Null when nothing else is left. The record keeps the text as it is.
 */
export function visibleGoal(goal: string | null | undefined): string | null {
	const rest = (goal ?? "")
		.split(/(?<=。)|\r?\n/)
		.map((s) => s.trim())
		.filter((s) => s && !/^(?:開始|レビュー(?:・デモ)?)\s*[:：]/.test(s) && !/は未確定。?$/.test(s))
		.join(" ");
	return rest || null;
}

export const nameOf = (names: Record<string, string>, login: string) =>
	names[login.toLowerCase()] ?? login;

/** Genre chips and the person picker. Buttons only: nothing to type. */
export function SchoolFilterBar({
	people,
	names,
}: {
	people: string[];
	names: Record<string, string>;
}) {
	const [f, set] = useSchoolFilter();
	const chip = (active: boolean) =>
		`px-2.5 py-1 rounded-full text-xs cursor-pointer border-0 ${
			active ? "bg-accent text-white" : "bg-surface text-text-muted hover:text-text-base"
		}`;
	return (
		<div class="flex flex-wrap items-center gap-2 mb-4" data-school-filter>
			<button type="button" class={chip(!f.genre)} onClick={() => set({ ...f, genre: null })}>
				すべて
			</button>
			{GENRES.map((g) => (
				<button
					key={g}
					type="button"
					class={chip(f.genre === g)}
					aria-pressed={f.genre === g}
					onClick={() => set({ ...f, genre: f.genre === g ? null : g })}
				>
					{g}
				</button>
			))}
			<span class="w-3" />
			<button type="button" class={chip(!f.who)} onClick={() => set({ ...f, who: null })}>
				全員
			</button>
			{people.map((login) => (
				<button
					key={login}
					type="button"
					class={chip(f.who === login)}
					aria-pressed={f.who === login}
					onClick={() => set({ ...f, who: f.who === login ? null : login })}
				>
					{nameOf(names, login)}
				</button>
			))}
		</div>
	);
}
