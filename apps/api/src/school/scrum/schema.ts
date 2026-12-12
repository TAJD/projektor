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
/**
 * How a PBI's work is shared: up to 6 people, each a login and a share (percent), adding up
 * to 100. The values at sprint start are kept apart (baseline) and never overwritten.
 */
export const WEIGHT_PEOPLE_MAX = 6;
const Weights = z
	.array(z.object({ login: Login, share: z.number().min(0).max(100) }).strict())
	.max(WEIGHT_PEOPLE_MAX)
	.superRefine((ws, ctx) => {
		if (ws.length === 0) return;
		const total = ws.reduce((a, w) => a + w.share, 0);
		if (Math.abs(total - 100) > 0.01)
			ctx.addIssue({ code: "custom", message: `weights: shares add up to ${total}, not 100` });
		const seen = new Set(ws.map((w) => w.login.toLowerCase()));
		if (seen.size !== ws.length)
			ctx.addIssue({ code: "custom", message: "weights: a login twice" });
	});
export type Weight = { login: string; share: number };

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
		weights: Weights.nullable().optional(),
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

// No `replace`: the first values of a sprint are never overwritten (unlike the board's op).
const BaselineOp = z.object({ op: z.literal("baseline"), sprint: SprintNumber }).strict();

/** The school calendar (school_days, shared with the daily): school = false for a day off. */
const DaysOp = z
	.object({
		op: z.literal("days"),
		days: z
			.array(
				z
					.object({
						date: Day,
						school: z.boolean(),
						event: z.string().trim().max(24).nullable().optional(),
					})
					.strict()
			)
			.min(1)
			.max(400),
	})
	.strict();

/**
 * One event of the board's history (ideaboost-whiteboard, GET /bot/scrum/history), as the
 * board keeps it, with the item named by its ref (ideaboost_ref) instead of the board's id.
 * Only what the hours burndown replays is stored (create, pbi, sprint, estimate, points,
 * status, state, reason, delete); other fields are accepted and skipped. `seq` is the
 * board's: the same seq is stored once, so sending the history again adds nothing.
 * `at` is unix milliseconds (the board's clock).
 */
const EventOp = z
	.object({
		op: z.literal("event"),
		seq: z.number().int().min(1),
		at: z.number().int().min(0),
		actor: z.string().max(80).nullable().optional(),
		ref: Ref.nullable(),
		sprint: z.number().int().nullable().optional(),
		field: z.string().min(1).max(40),
		old: z.unknown().optional(),
		new: z.unknown().optional(),
	})
	.strict();

/** The plan (予定): a milestone (date) or a band (start..end) on a lane. Same ref overwrites. */
export const PLAN_LANES = ["スプリント", ...GENRES] as const;
const PlanOp = z
	.object({
		op: z.literal("plan"),
		ref: Ref,
		lane: z.enum(PLAN_LANES),
		title: z.string().trim().min(1).max(40),
		date: Day.optional(),
		start: Day.optional(),
		end: Day.optional(),
	})
	.strict()
	.refine(
		(p) =>
			p.date !== undefined
				? p.start === undefined && p.end === undefined
				: p.start !== undefined && p.end !== undefined && p.start <= p.end,
		"plan: date for a milestone, or start <= end for a band"
	);
const UnplanOp = z.object({ op: z.literal("unplan"), ref: Ref }).strict();

/**
 * A GitHub PR and the PBIs / Tasks it is for (their refs). The same repo + number is one PR:
 * sending it again updates its state and replaces its links. Refs Laminar doesn't have are
 * skipped. Written by the bot, so no webhook secret is needed.
 */
const PrOp = z
	.object({
		op: z.literal("pr"),
		repo: z.string().regex(/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/, "repo: owner/name"),
		number: z.number().int().min(1),
		state: z.enum(["open", "merged", "closed"]),
		title: z.string().trim().max(200).optional(),
		refs: z.array(Ref).max(20),
	})
	.strict();

/**
 * GitHub login → Laminar user (school_people). By the user's id, or by email: an email with
 * no Laminar user yet is kept and joined once that person has signed in. The email stays in
 * D1 only; reads return the login and whether it is joined.
 */
const PersonOp = z
	.object({
		op: z.literal("person"),
		login: Login,
		email: z.string().trim().toLowerCase().email().max(254).optional(),
		userId: z.string().min(1).max(64).optional(),
	})
	.strict()
	.refine(
		(p) => (p.email === undefined) !== (p.userId === undefined),
		"person: email or userId, one of them"
	);
const UnpersonOp = z.object({ op: z.literal("unperson"), login: Login }).strict();

export const ScrumOpSchema = z.discriminatedUnion("op", [
	SprintOp,
	PbiOp,
	TaskOp,
	CloseOp,
	ReopenOp,
	OrderOp,
	BaselineOp,
	DaysOp,
	EventOp,
	PlanOp,
	UnplanOp,
	PrOp,
	PersonOp,
	UnpersonOp,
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
			"Ops applied all-or-nothing: sprint, pbi, task, close, reopen, order, baseline, days, event, plan, unplan, pr, person, unperson (docs/SCHOOL-SCRUM.md)",
	}),
	read: ScrumReadSchema.optional().meta({ description: "Also return the record after writing" }),
});

const SprintRef = {
	sprint: z.coerce.number().int().min(1).max(999).optional().meta({ description: "Sprint number" }),
	sprintId: z
		.string()
		.uuid()
		.optional()
		.meta({ description: "Sprint UUID (instead of the number)" }),
};
export const ScrumFlowSchema = z.object(SprintRef);
export const ScrumHistorySchema = z.object({
	since: z.coerce
		.number()
		.int()
		.min(0)
		.optional()
		.meta({ description: "Only events after this seq" }),
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(5000)
		.optional()
		.meta({ description: "At most this many (default 2000)" }),
});
export const ScrumBaselineSchema = z.object({
	sprint: z.coerce.number().int().min(1).max(999).meta({ description: "Sprint number" }),
});

/**
 * PRs as GitHub's REST API lists them (GET /repos/{repo}/pulls), pushed by the mini for the
 * repositories the cron cannot read without a key. Only these fields are read; the body is used
 * for the issue numbers in it and not kept.
 */
const GithubPrSchema = z.object({
	number: z.number().int().min(1),
	state: z.enum(["open", "closed"]),
	title: z.string().max(1000),
	body: z
		.string()
		.max(65_536)
		.nullable()
		.optional()
		.transform((v) => v ?? null),
	user: z.object({ login: z.string().max(100), type: z.string().max(40) }).nullable(),
	head: z
		.object({ ref: z.string().max(300) })
		.nullable()
		.optional()
		.transform((v) => v ?? null),
	created_at: z.string().max(40),
	closed_at: z
		.string()
		.max(40)
		.nullable()
		.optional()
		.transform((v) => v ?? null),
	merged_at: z
		.string()
		.max(40)
		.nullable()
		.optional()
		.transform((v) => v ?? null),
});
export const ScrumPrsSchema = z.object({
	repos: z
		.array(
			z.object({
				repo: z
					.string()
					.regex(/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/, "repo: owner/name"),
				prs: z.array(GithubPrSchema).max(500),
			})
		)
		.min(1)
		.max(10),
});
