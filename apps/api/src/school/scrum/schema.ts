// The shape of a school scrum write (the same ops as ideaboost-whiteboard's POST /bot/scrum,
// ADR 032): one request carries a list of ops that either all apply or none do.
import { z } from "zod";

/** The school's seven statuses, as the team says them. */
export const STATUS_LABELS = [
	"未整理",
	"壁打ち中",
	"着手可能",
	"作業中",
	"レビュー中",
	"完了",
	"見送り",
] as const;
export type StatusLabel = (typeof STATUS_LABELS)[number];

export const GENRES = ["ハッカソン", "アプリ", "発信", "その他"] as const;
export const SIZES = ["S", "M", "L", "XL"] as const;

const Ref = z
	.string()
	.regex(/^[A-Za-z0-9][A-Za-z0-9:_.\-/#]{0,79}$/, "ref: 1-80 chars [A-Za-z0-9:_.-/#]");
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date: YYYY-MM-DD");
const Login = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/);
const Title = z.string().trim().min(1).max(200);
const Body = z.string().max(20_000);
const SprintNumber = z.number().int().min(1).max(999);
const Revision = z.number().int().min(0);
/** An item is addressed by the bot's own ref, or by the record's short number. */
const Target = { ref: Ref.optional(), id: z.number().int().min(1).optional() };

const SprintOp = z
	.object({
		op: z.literal("sprint"),
		number: SprintNumber,
		title: Title.optional(),
		start: Day.nullable().optional(),
		review: Day.nullable().optional(),
		goal: z.string().max(2000).optional(),
	})
	.strict();

const PbiOp = z
	.object({
		op: z.literal("pbi"),
		...Target,
		sprint: SprintNumber.nullable().optional(),
		title: Title.optional(),
		body: Body.optional(),
		points: z.number().min(0).max(100).nullable().optional(),
		status: z.enum(STATUS_LABELS).optional(),
		assignees: z.array(Login).max(12).optional(),
		genre: z.enum(GENRES).nullable().optional(),
		size: z.enum(SIZES).nullable().optional(),
		revision: Revision.optional(),
	})
	.strict();

const TaskOp = z
	.object({
		op: z.literal("task"),
		...Target,
		pbi: Ref.optional(),
		sprint: SprintNumber.nullable().optional(),
		title: Title.optional(),
		body: Body.optional(),
		estimate: z.number().min(0).max(1000).nullable().optional(),
		status: z.enum(STATUS_LABELS).optional(),
		assignees: z.array(Login).max(12).optional(),
		revision: Revision.optional(),
	})
	.strict();

const CloseOp = z
	.object({
		op: z.literal("close"),
		...Target,
		reason: z.enum(["completed", "not_planned"]).optional(),
		revision: Revision.optional(),
	})
	.strict();

const ReopenOp = z
	.object({ op: z.literal("reopen"), ...Target, revision: Revision.optional() })
	.strict();

const OrderOp = z
	.object({ op: z.literal("order"), sprint: SprintNumber, pbis: z.array(Ref).min(1).max(200) })
	.strict();

const BaselineOp = z.object({ op: z.literal("baseline"), sprint: SprintNumber }).strict();

export const ScrumOpSchema = z.discriminatedUnion("op", [
	SprintOp,
	PbiOp,
	TaskOp,
	CloseOp,
	ReopenOp,
	OrderOp,
	BaselineOp,
]);
export type ScrumOp = z.infer<typeof ScrumOpSchema>;

export const ScrumReadSchema = z.object({
	sprint: z.coerce
		.number()
		.int()
		.min(1)
		.max(999)
		.optional()
		.meta({ description: "Only this sprint's PBIs and Tasks" }),
	body: z
		.union([z.boolean(), z.enum(["0", "1"]).transform((v) => v === "1")])
		.optional()
		.meta({ description: "Include PBI/Task bodies (default false)" }),
});

export const ScrumWriteSchema = z.object({
	requestId: z
		.string()
		.regex(/^[A-Za-z0-9_.:-]{12,80}$/)
		.meta({
			description:
				"New for every write (12-80 chars). Resending the same body returns the first result",
		}),
	ops: z.array(z.unknown()).min(1).max(200).meta({
		description:
			"Ops applied all-or-nothing: sprint, pbi, task, close, reopen, order, baseline (see docs/SCRUM-BOT.md in ideaboost-whiteboard)",
	}),
	read: ScrumReadSchema.optional().meta({ description: "Also return the record after writing" }),
});
