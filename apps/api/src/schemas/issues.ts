import { z } from "zod";
import { BooleanQueryParam, PriorityEnum, StatusEnum, TaxonomyIdSchema } from "./common";
import { CustomFieldFilterSchema } from "./custom-fields";
import { LabelsInputSchema, parseJsonArray, trimTagName } from "./project-tags";

export const LinkTypeInputEnum = z.enum([
	"blocks",
	"blocked_by",
	"relates_to",
	"duplicates",
	"follows_from",
]);

const CommentBodySchema = z.string().min(1).max(10000);

// PROJ-254: completion report an agent (or human) submits when entering review /
// before an issue can be marked done. Exported (PROJ-929) so finish_work's schema can
// reuse it rather than duplicating the shape.
export const CompletionReportSchema = z
	.object({
		summary: z.string().min(1),
		verification: z.string().min(1),
		prLink: z
			.string()
			.transform((val) => (z.string().url().safeParse(val).success ? val : undefined))
			.optional(),
		// PROJ-961: what is NOT done. When the issue is marked done, a follow-up issue
		// (same parent, same labels, linked follows_from) is created carrying this text.
		remainder: z.preprocess(
			(v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
			z
				.string()
				.trim()
				.max(20000)
				.optional()
				.meta({
					description:
						"What is NOT done. Only acted on in the call that moves the issue to done (ignored for in_review/other updates; it is still recorded in the report comment). When it is, a follow-up issue is created " +
						"under the same parent with the same labels, linked follows_from this one; its " +
						"ref is returned as followUp.ref",
				})
		),
	})
	.strict();

export const NewIssueLinkSchema = z
	.object({
		type: LinkTypeInputEnum.meta({ description: "Relationship from the new issue's side" }),
		target: z
			.string()
			.min(1)
			.meta({ description: "The other issue: a ref like PROJ-42 or a UUID" }),
	})
	.strict();

export const CreateIssueSchema = z
	.object({
		projectId: z.string(),
		title: z.string().min(1).max(500),
		body: z.string().max(50000).optional(),
		status: StatusEnum.optional(),
		statusId: TaxonomyIdSchema.nullable().optional(),
		priority: PriorityEnum.optional(),
		assigneeId: z.string().uuid().optional(),
		// Multiple assignees (Dec 2026): the full set, in display order. When
		// present it governs — a lone assigneeId is treated as a one-element set.
		assigneeIds: z
			.array(z.string().uuid())
			.max(20)
			.optional()
			.meta({ description: "UUIDs of the users to assign, in display order (max 20)" }),
		sprintId: z.string().uuid().optional(),
		type: z.string().min(1).optional(),
		labels: LabelsInputSchema.optional(),
		parentId: z.string().nullable().optional(),
		typeId: TaxonomyIdSchema.nullable().optional(),
		customFields: z.record(z.string(), z.unknown()).optional(),
		agentSessionId: z.string().uuid().optional(),
		completionReport: CompletionReportSchema.optional(),
		comment: CommentBodySchema.optional(),
		links: z.array(NewIssueLinkSchema).min(1).max(50).optional(),
	})
	.strict();

export const CreateIssuesSchema = z
	.object({
		projectId: z.string().min(1),
		items: z
			.array(CreateIssueSchema.omit({ projectId: true }))
			.min(1)
			.max(50),
	})
	.strict();

export const UpdateIssueSchema = z
	.object({
		title: z.string().min(1).max(500).optional(),
		body: z.string().max(50000).optional(),
		appendBody: z.string().min(1).max(50000).optional().meta({
			description:
				"Text to add to the end of the current body (joined with a blank line). Not with `body`",
		}),
		bodyEdits: z
			.array(z.object({ find: z.string().min(1), replace: z.string() }).strict())
			.min(1)
			.max(50)
			.optional()
			.meta({
				description:
					"Find/replace edits applied to the current body in order; each `find` must match exactly once, or nothing is written. Not with `body`",
			}),
		status: StatusEnum.optional(),
		statusId: TaxonomyIdSchema.nullable().optional(),
		priority: PriorityEnum.optional(),
		assigneeId: z.string().uuid().nullable().optional(),
		// Multiple assignees (Dec 2026): replaces the whole set when present (an
		// empty array clears all assignees); a lone assigneeId is treated as a
		// one-element set. issues.assignee_id is kept as the first element.
		assigneeIds: z
			.array(z.string().uuid())
			.max(20)
			.optional()
			.meta({ description: "UUIDs of the users to assign, in display order (max 20); [] clears" }),
		sprintId: z.string().uuid().nullable().optional(),
		labels: LabelsInputSchema.optional(),
		parentId: z.string().nullable().optional(),
		typeId: TaxonomyIdSchema.nullable().optional(),
		customFields: z.record(z.string(), z.unknown()).optional(),
		agentSessionId: z.string().uuid().optional(),
		completionReport: CompletionReportSchema.optional(),
		comment: CommentBodySchema.optional(),
	})
	.strict()
	.refine(
		(obj) =>
			obj.body === undefined || (obj.appendBody === undefined && obj.bodyEdits === undefined),
		{ message: "body cannot be combined with appendBody or bodyEdits", path: ["body"] }
	)
	.refine(
		(obj) =>
			obj.comment === undefined
				? Object.keys(obj).length > 0
				: Object.keys(obj).some((k) => k !== "comment" && k !== "agentSessionId"),
		{ message: "Nothing to update (use add_comment for a comment alone)" }
	);

const CREATED_CURSOR = /^\d+(?::[A-Za-z0-9-]+)?$/;
// PROJ-1188: "<rank>:<id>" of the last row. The next page starts after that rank, or after
// the row's current rank once a rebalance has moved it to another bucket; the id orders
// unranked ('') rows.
const RANK_CURSOR = /^((?:[012]\|[0-9A-Za-z]+)?):([A-Za-z0-9-]+)$/;

export const IssueListCursorInput = z.union([
	z.number().int().nonnegative(),
	z.string().regex(CREATED_CURSOR),
	z.string().regex(RANK_CURSOR),
]);

export const IssueListOrderEnum = z.enum(["created", "rank"]);
export type IssueListOrder = z.infer<typeof IssueListOrderEnum>;

export type IssueListCursor =
	| { kind: "created"; createdAt: number; id?: string }
	| { kind: "rank"; rank: string; id: string };

export function issueListCursor(
	row: Record<string, unknown>,
	orderBy: IssueListOrder = "created"
): string {
	return orderBy === "rank" ? `${row.rank}:${row.id}` : `${row.created_at}:${row.id}`;
}

export function parseIssueListCursor(
	v: z.infer<typeof IssueListCursorInput>,
	orderBy: IssueListOrder
): IssueListCursor | null {
	if (orderBy === "rank") {
		const m = typeof v === "string" ? RANK_CURSOR.exec(v) : null;
		return m ? { kind: "rank", rank: m[1], id: m[2] } : null;
	}
	if (typeof v === "number") return { kind: "created", createdAt: v };
	if (!CREATED_CURSOR.test(v)) return null;
	const [createdAt, id] = v.split(":");
	return { kind: "created", createdAt: Number(createdAt), id };
}

// PROJ-931: accepts either a real array (MCP JSON) or a comma-separated string
// (REST query param), same convention as the existing statusIds/excludeTypeIds filters.
const CommaOrArraySchema = z
	.union([z.string(), z.array(z.string())])
	.transform((v) => (Array.isArray(v) ? v : v.split(",")).map((s) => s.trim()).filter(Boolean));

const LabelFilterSchema = z
	.union([z.string(), z.array(z.string())])
	.transform((v, ctx) => {
		const list = Array.isArray(v) ? v : (parseJsonArray(v) ?? v.split(","));
		if (list.some((item) => typeof item !== "string")) {
			ctx.addIssue({ code: "custom", message: "Every label must be a string" });
			return z.NEVER;
		}
		return (list as string[]).map(trimTagName).filter(Boolean);
	})
	.pipe(z.array(z.string().max(50)).max(20));
const LabelsModeSchema = z.enum(["all", "any"]);

export const ListIssuesSchema = z
	.object({
		status: StatusEnum.optional(),
		statusId: TaxonomyIdSchema.optional(),
		statusIds: z.string().optional(),
		category: z.enum(["todo", "in_progress", "done", "cancelled"]).optional(),
		open: BooleanQueryParam.optional(),
		priority: PriorityEnum.optional(),
		priorities: z.string().optional(),
		projectId: z.string().optional(),
		// PROJ-444: "me" is a sentinel the service resolves to ctx.userId — kept visible in
		// the schema (rather than folded silently into z.string()) so both surfaces document it.
		assignee: z.union([z.literal("me"), z.string()]).optional(),
		parentId: z.string().optional(),
		noParent: BooleanQueryParam.optional(),
		typeId: TaxonomyIdSchema.optional(),
		excludeTypeIds: z.string().optional(),
		sprintId: z.string().uuid().optional(),
		// PROJ-960: all-of by default (every label must be present); labelsMode:"any" matches
		// issues carrying at least one. An empty list is no filter.
		labels: LabelFilterSchema.optional(),
		labelsMode: LabelsModeSchema.optional(),
		...CustomFieldFilterSchema.shape,
		// Date-range filters (PROJ-212), epoch seconds; inclusive bounds.
		completedAfter: z.coerce.number().optional(),
		completedBefore: z.coerce.number().optional(),
		updatedAfter: z.coerce.number().optional(),
		updatedBefore: z.coerce.number().optional(),
		// PROJ-375: surface agent-initiated done-closures whose evidence wasn't
		// externally checkable, for periodic human audit.
		needsAudit: BooleanQueryParam.optional(),
		// PROJ-441: compute child rollups for the returned page in one grouped query
		// (see computeChildRollupsForParents in services/issues.ts) instead of the
		// frontend fanning out a getIssue call per row.
		includeRollups: BooleanQueryParam.optional(),
		// PROJ-442: list items omit `body` by default (it's rarely needed and can be
		// large); set this to restore it.
		includeBody: BooleanQueryParam.optional(),
		// PROJ-857: `<created_at>:<id>` — created_at alone (1 s precision) skipped rows
		// created in the same second across a page boundary. A bare number (the old
		// format) is still accepted from clients holding a pre-upgrade cursor.
		cursor: IssueListCursorInput.optional(),
		limit: z.coerce.number().min(1).max(100).default(30),
		orderBy: IssueListOrderEnum.optional(),
	})
	.strict();

export const RankIssueSchema = z
	.object({
		beforeId: z.string().min(1).optional(),
		afterId: z.string().min(1).optional(),
	})
	.strict()
	.refine((o) => (o.beforeId === undefined) !== (o.afterId === undefined), {
		message: "Provide exactly one of beforeId or afterId",
	});

export const GetIssueSchema = z
	.object({
		id: z.string().optional(),
		ref: z.string().optional(),
	})
	.strict()
	.refine((obj) => obj.id || obj.ref, { message: "Provide either id or ref" });

export const GetIssuesBatchSchema = z
	.object({
		refs: CommaOrArraySchema.optional(),
		ids: CommaOrArraySchema.optional(),
		includeBody: BooleanQueryParam.optional(),
	})
	.strict()
	.refine((obj) => (obj.refs?.length ?? 0) + (obj.ids?.length ?? 0) > 0, {
		message: "Provide refs or ids",
	})
	.refine((obj) => (obj.refs?.length ?? 0) + (obj.ids?.length ?? 0) <= 50, {
		message: "At most 50 issues per call (refs + ids combined)",
	});

export const SearchIssuesInputSchema = z
	.object({
		query: z.string().min(1),
		projectId: z.string().optional(),
		// PROJ-960: narrow the keyword hits to issues carrying these labels (see ListIssuesSchema).
		labels: LabelFilterSchema.optional(),
		labelsMode: LabelsModeSchema.optional(),
		limit: z.number().int().min(1).max(50).optional().default(20),
		includeBody: BooleanQueryParam.optional(),
		titlePrefix: BooleanQueryParam.optional(),
	})
	.strict();

export const LinkTypeStoredEnum = z.enum(["blocks", "relates_to", "duplicates", "follows_from"]);
// PROJ-961: what list_issue_links reports from the viewing issue's side; "followed_by" is the
// inverse of follows_from and is output-only.
export const LinkTypeEffectiveEnum = z.enum([
	"blocks",
	"blocked_by",
	"relates_to",
	"duplicates",
	"follows_from",
	"followed_by",
]);

export const CreateIssueLinkSchema = z
	.object({
		sourceIssueId: z
			.string()
			.meta({ description: "UUID of the source issue, or a ref like PROJ-42" }),
		targetIssueId: z
			.string()
			.meta({ description: "UUID of the target issue, or a ref like PROJ-42" }),
		type: LinkTypeInputEnum.meta({
			description: "Relationship type from the source issue's perspective",
		}),
	})
	.strict();

export const CreateIssueLinksSchema = z
	.object({
		links: z
			.array(
				z
					.object({
						source: z
							.string()
							.min(1)
							.meta({ description: "UUID of the source issue, or a ref like PROJ-42" }),
						target: z
							.string()
							.min(1)
							.meta({ description: "UUID of the target issue, or a ref like PROJ-42" }),
						type: LinkTypeInputEnum.meta({
							description: "Relationship type from the source issue's perspective",
						}),
					})
					.strict()
			)
			.min(1)
			.max(100),
	})
	.strict();

export const DeleteIssueLinkFields = z.object({
	id: z.string().uuid().meta({ description: "UUID of the link to delete" }),
});

export const DeleteIssueLinkSchema = DeleteIssueLinkFields.strict();

export const ListIssueLinksSchema = z
	.object({
		issueId: z.string().meta({ description: "UUID of the issue, or a ref like PROJ-42" }),
	})
	.strict();
