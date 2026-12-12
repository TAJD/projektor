import { IDEMPOTENT_WRITE } from "../../mcp/annotations";
import { defineOperation } from "../../operations/define";
import { readBaseline, readFlow, readHistory } from "./flow";
import { pushPrs } from "./pr-sync";
import {
	ScrumBaselineSchema,
	ScrumFlowSchema,
	ScrumHistorySchema,
	ScrumPrsSchema,
	ScrumReadSchema,
	ScrumWriteSchema,
} from "./schema";
import { readScrum, writeScrum } from "./service";

const base = {
	domain: "school",
	keywords: ["scrum", "sprint", "pbi", "task", "school", "bot", "burndown", "velocity"],
};

/** The school scrum record: the same shape as ideaboost-whiteboard's /bot/scrum. */
export const schoolScrumOperations = [
	defineOperation({
		...base,
		id: "get_scrum",
		method: "GET",
		path: "/api/school/scrum",
		tier: "read",
		summary:
			"Read the school scrum record: sprints (number, title, start, review, goal), PBIs and Tasks " +
			"(ref, id, status word, points/estimate, revision) and each sprint's summary " +
			"(points, hours, done hours, unset counts; dropped items are left out)",
		input: ScrumReadSchema,
		run: (ctx, input) => readScrum(ctx, input),
	}),
	defineOperation({
		...base,
		id: "get_scrum_flow",
		method: "GET",
		path: "/api/school/scrum/flow",
		tier: "read",
		summary:
			"A sprint's hours burndown by school day (total = scope, done, remaining, unestimated, Tasks added/removed " +
			"since the day before; null for days not reached), velocity per sprint (points of PBIs closed as done, " +
			"average of the last 3 ended sprints) and each PBI's weights now and at sprint start. " +
			"Default sprint: the one running today",
		input: ScrumFlowSchema,
		run: (ctx, input) => readFlow(ctx, input),
	}),
	defineOperation({
		...base,
		id: "get_scrum_baseline",
		method: "GET",
		path: "/api/school/scrum/baseline",
		tier: "read",
		summary:
			"The first values of a sprint (PBI points and weights, Task estimates) as kept at its start. Null if none yet",
		input: ScrumBaselineSchema,
		run: (ctx, input) => readBaseline(ctx, input),
	}),
	defineOperation({
		...base,
		id: "get_scrum_history",
		method: "GET",
		path: "/api/school/scrum/history",
		tier: "read",
		summary:
			"The change log the hours burndown replays (Laminar's own changes and the board's history sent by the event op), oldest first",
		input: ScrumHistorySchema,
		run: (ctx, input) => readHistory(ctx, input),
	}),
	defineOperation({
		...base,
		id: "scrum_write",
		method: "POST",
		path: "/api/school/scrum",
		tier: "write",
		minRole: "member",
		annotations: IDEMPOTENT_WRITE,
		summary:
			"Write the school scrum record all-or-nothing. ops: sprint {number,title?,start?,review?,goal?}, " +
			"pbi {ref|id, sprint?, title?, body?, points?, status?, assignees?, genre?, size?, weights?, revision?}, " +
			"task {ref|id, pbi, sprint?, title?, body?, estimate?, status?, assignees?, revision?}, " +
			"close {ref|id, reason?}, reopen {ref|id}, order {sprint, pbis:[ref]}, baseline {sprint}, " +
			"days {days:[{date, school, event?}]} (the school calendar), " +
			"event {seq, at(ms), actor?, ref, sprint?, field, old?, new?} (one event of the board's history; same seq stored once), " +
			"plan {ref, lane, title, date | start+end}, unplan {ref}, " +
			"pr {repo, number, state: open|merged|closed, title?, refs:[ref]} (a GitHub PR and the PBIs/Tasks it is for; same repo+number replaces its links). " +
			"person {login, email | userId} (GitHub login → Laminar user; an email waits until that person signs in; reads show only login and linked), unperson {login}. " +
			"pbi.weights: up to 6 {login, share} adding up to 100 (null clears); the values at sprint start are kept " +
			"by baseline (taken automatically after the first day if not sent) and never replaced. " +
			"An item with an unknown ref is created; a known ref is updated and `changed` lists what moved. " +
			"status is one of 未整理・壁打ち中・着手可能・作業中・レビュー中・完了・見送り. " +
			"Use a new requestId per write: the same body again returns alreadyProcessed, another body is " +
			"request_id_reused. On result_unknown read the record before deciding to resend",
		input: ScrumWriteSchema,
		run: (ctx, input) => writeScrum(ctx, input),
	}),
	defineOperation({
		...base,
		id: "scrum_prs",
		method: "POST",
		path: "/api/school/scrum/prs",
		tier: "write",
		minRole: "member",
		annotations: IDEMPOTENT_WRITE,
		summary:
			"Bring in GitHub PRs as GET /repos/{repo}/pulls lists them (repos: [{repo, prs}]), for repositories the hourly " +
			"cron cannot read without a key. Kept like the cron's read (same repo+number is overwritten; bodies are only read " +
			"for issue numbers) and linked to PBIs / Tasks by the same guesses; a link set by the pr op always wins. " +
			"Returns per repository how many PRs there are and how many are linked",
		input: ScrumPrsSchema,
		run: (ctx, input) => pushPrs(ctx, input),
	}),
];
