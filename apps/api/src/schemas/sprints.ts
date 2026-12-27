import { z } from "zod";
import { IssueIdOrRefSchema } from "./common";

/** PROJ-1187: a sprint ref is its project key plus its per-project number, e.g. "PROJ/sprint/12". */
export const SPRINT_REF_PATTERN = /^([A-Z][A-Z0-9]*)\/sprint\/(\d{1,9})$/;

export const SprintIdOrRefSchema = z
	.string()
	.refine((v) => z.string().uuid().safeParse(v).success || SPRINT_REF_PATTERN.test(v), {
		message: 'must be a sprint UUID or a ref like "PROJ/sprint/12"',
	});

export const SPRINT_DATE_ORDER_MESSAGE = "End date can't be before the start date";

const END_DATE_META = { description: "Unix timestamp for sprint end; may not be before startDate" };

const SprintStatusEnum = z.enum(["planned", "active", "completed"]);

export const ListSprintsSchema = z.object({
	projectId: z.string().uuid().optional().meta({
		description:
			"Project UUID. Omit for a workspace-wide list across every project visible to the caller.",
	}),
});

export const CreateSprintSchema = z.object({
	projectId: z.string().uuid(),
	name: z.string().min(1).max(255),
	goal: z.string().max(2000).optional().meta({ description: "Sprint goal description" }),
	startDate: z.number().int().optional().meta({ description: "Unix timestamp for sprint start" }),
	endDate: z.number().int().optional().meta(END_DATE_META),
});

export const UpdateSprintFields = z.object({
	name: z.string().min(1).max(255).optional(),
	goal: z.string().max(2000).nullable().optional(),
	status: SprintStatusEnum.optional(),
	startDate: z.number().int().nullable().optional(),
	endDate: z.number().int().nullable().optional().meta(END_DATE_META),
});

export const UpdateSprintSchema = UpdateSprintFields.refine((obj) => Object.keys(obj).length > 0, {
	message: "Nothing to update",
});

export const MoveIssuesToSprintSchema = z.object({
	issueIds: z
		.array(IssueIdOrRefSchema)
		.min(1)
		.max(500)
		.meta({ description: "Issue UUIDs or refs like PROJ-42, may be mixed (max 500)" }),
	sprintId: z.string().uuid().meta({ description: "Target sprint UUID" }),
});
