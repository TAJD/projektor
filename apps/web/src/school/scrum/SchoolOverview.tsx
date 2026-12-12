// The school project's first screen (project SCRUM only), above Projektor's Overview:
// 今 (the sprint's state in a colour and one sentence), 予定 (the master schedule) and ひと
// (each person's work and PRs). View-only. The tab is kept in the URL as ?school=.
import { useEffect, useState } from "preact/hooks";
import { currentProject } from "../../lib/project-context";
import { apiFetch } from "../../utils/api-client";
import { SchoolFilterBar, useSchoolFilter } from "./filters";
import type { SchoolData, Snapshot } from "./model";
import { NowView } from "./NowView";
import { PeopleView } from "./PeopleView";
import { PlanView } from "./PlanView";
import { SCHOOL_PROJECT_KEY, type SchoolFlow } from "./SchoolSprintPanel";

const TABS = [
	["now", "今"],
	["plan", "予定"],
	["people", "ひと"],
] as const;
type Tab = (typeof TABS)[number][0];

/** Today in Japan (the school's calendar), as YYYY-MM-DD. */
export const jstToday = (ms = Date.now()) =>
	new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10);

function readTab(): Tab {
	if (typeof location === "undefined") return "now";
	const t = new URLSearchParams(location.search).get("school");
	return TABS.some(([k]) => k === t) ? (t as Tab) : "now";
}

export function SchoolOverviewView({ data, today }: { data: SchoolData; today: string }) {
	const [tab, setTab] = useState<Tab>(readTab);
	const [filter] = useSchoolFilter();
	const names = data.flow.names ?? {};
	const people = [...new Set(data.flow.pbis.flatMap((p) => p.people ?? []))].sort();
	const pick = (t: Tab) => {
		setTab(t);
		const url = new URL(location.href);
		if (t === "now") url.searchParams.delete("school");
		else url.searchParams.set("school", t);
		history.replaceState(history.state, "", url);
	};
	return (
		<section class="mb-8" aria-label="学校のスクラム">
			<div class="flex items-center gap-1 mb-4" role="tablist">
				{TABS.map(([k, label]) => (
					<button
						key={k}
						type="button"
						role="tab"
						aria-selected={tab === k}
						onClick={() => pick(k)}
						class={`px-3 py-1 rounded-md text-sm border-0 cursor-pointer ${tab === k ? "bg-surface text-text-base font-semibold" : "bg-transparent text-text-muted hover:text-text-base"}`}
					>
						{label}
					</button>
				))}
			</div>
			<SchoolFilterBar people={people} names={names} />
			{tab === "now" && <NowView data={data} filter={filter} today={today} />}
			{tab === "plan" && (
				<PlanView
					snap={data.snap}
					filter={filter}
					today={today}
					current={data.flow.sprint.number}
				/>
			)}
			{tab === "people" && (
				<PeopleView
					snap={data.snap}
					sprint={data.flow.sprint.number}
					filter={filter}
					names={names}
					loose={data.flow.loose}
				/>
			)}
		</section>
	);
}

/** Loads the school record for project SCRUM; renders nothing for other projects. */
export default function SchoolOverview({ workspaceSlug }: { workspaceSlug?: string }) {
	const key = currentProject.value?.key;
	const [data, setData] = useState<SchoolData | null>(null);
	useEffect(() => {
		setData(null);
		if (key !== SCHOOL_PROJECT_KEY) return;
		let live = true;
		Promise.all([
			apiFetch<Snapshot>("/api/school/scrum", { workspaceSlug }),
			apiFetch<SchoolFlow>("/api/school/scrum/flow", { workspaceSlug }),
		])
			.then(([snap, flow]) => live && setData({ snap, flow }))
			.catch(() => undefined);
		return () => {
			live = false;
		};
	}, [key, workspaceSlug]);
	return data ? <SchoolOverviewView data={data} today={jstToday()} /> : null;
}
