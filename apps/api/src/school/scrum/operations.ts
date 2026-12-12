import { IDEMPOTENT_WRITE } from "../../mcp/annotations";
import { defineOperation } from "../../operations/define";
import { ScrumReadSchema, ScrumWriteSchema } from "./schema";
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
		id: "scrum_write",
		method: "POST",
		path: "/api/school/scrum",
		tier: "write",
		minRole: "member",
		annotations: IDEMPOTENT_WRITE,
		summary:
			"Write the school scrum record all-or-nothing. ops: sprint {number,title?,start?,review?,goal?}, " +
			"pbi {ref|id, sprint?, title?, body?, points?, status?, assignees?, genre?, size?, revision?}, " +
			"task {ref|id, pbi, sprint?, title?, body?, estimate?, status?, assignees?, revision?}, " +
			"close {ref|id, reason?}, reopen {ref|id}, order {sprint, pbis:[ref]}, baseline {sprint}. " +
			"An item with an unknown ref is created; a known ref is updated and `changed` lists what moved. " +
			"status is one of 未整理・壁打ち中・着手可能・作業中・レビュー中・完了・見送り. " +
			"Use a new requestId per write: the same body again returns alreadyProcessed, another body is " +
			"request_id_reused. On result_unknown read the record before deciding to resend",
		input: ScrumWriteSchema,
		run: (ctx, input) => writeScrum(ctx, input),
	}),
];
