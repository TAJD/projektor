import { z } from "zod";

const RatingScaleEnum = z.enum(["thumbs", "five_star"]);
const FeedbackStatusEnum = z.enum(["new", "reviewed", "actioned", "resolved", "declined"]);

export const SubmitFeedbackSchema = z
	.object({
		rating: z.number().int().optional(),
		ratingScale: RatingScaleEnum.optional(),
		body: z.string().min(1).max(10000).optional(),
		submitterLabel: z.string().max(200).optional(),
		sourceUrl: z.string().max(2000).optional(),
		appVersion: z.string().max(100).optional(),
	})
	.refine((d) => d.rating !== undefined || d.body !== undefined, {
		message: "At least one of rating or body must be provided",
	})
	.refine((d) => (d.rating === undefined) === (d.ratingScale === undefined), {
		message: "ratingScale is required when rating is present, and forbidden otherwise",
	})
	.refine(
		(d) => {
			if (d.rating === undefined || d.ratingScale === undefined) return true;
			if (d.ratingScale === "thumbs") return d.rating === -1 || d.rating === 1;
			return d.rating >= 1 && d.rating <= 5;
		},
		{ message: "rating must be -1 or 1 for thumbs, or an integer 1-5 for five_star" }
	);

/** The origin a browser would send for `entry`, or null when it isn't an http(s) URL. */
export function canonicalOrigin(entry: string): string | null {
	try {
		const url = new URL(entry);
		return /^https?:$/.test(url.protocol) ? url.origin : null;
	} catch {
		return null;
	}
}

const AllowedOrigins = z
	.array(
		z
			.string()
			.max(2000)
			.refine((entry) => canonicalOrigin(entry) !== null, {
				message: "Enter each origin as a full http(s) URL, e.g. https://app.example.com",
			})
	)
	.max(50);

export const CreateFeedbackSourceSchema = z.object({
	projectId: z
		.string()
		.min(1, "projectId is required")
		.meta({ description: "UUID of the project this source belongs to" }),
	name: z.string().min(1).max(100),
	description: z.string().max(500).optional(),
	allowedOrigins: AllowedOrigins.optional().meta({
		description:
			"Origins allowed to submit from a browser, as http(s) URLs (stored as scheme, host and port); omit for no restriction",
	}),
});

export const ListFeedbackSourcesSchema = z.object({
	projectId: z.string().min(1, "projectId is required"),
});

// Workspace-wide variant: no project — every source in the workspace.
// Service-level input: projectId optional; the project route supplies it from
// the path, the workspace route omits it.
export const ListWorkspaceFeedbackSourcesSchema = z.object({});

export const ListFeedbackSourcesServiceSchema = z.object({
	projectId: z.string().min(1).optional(),
});

export const GetFeedbackSourceSchema = z.object({
	sourceId: z.string().min(1, "sourceId is required"),
});

const ScopeProjectId = z.string().min(1).optional().meta({
	description: "Optional UUID of the project to restrict the lookup to (default: workspace-wide)",
});

export const UpdateFeedbackSourceSchema = z
	.object({
		sourceId: z.string(),
		// Optional: REST routes always pass the URL path's projectId (scoping the
		// lookup to that project); MCP tools omit it and stay workspace-scoped.
		projectId: ScopeProjectId,
		name: z.string().min(1).max(100).optional(),
		description: z.string().max(500).nullable().optional(),
		isActive: z.boolean().optional(),
		allowedOrigins: AllowedOrigins.nullable().optional().meta({
			description:
				"Replace the origins allowed to submit; null or an empty list removes the restriction",
		}),
	})
	.refine(
		(d) =>
			d.name !== undefined ||
			d.description !== undefined ||
			d.isActive !== undefined ||
			d.allowedOrigins !== undefined,
		{ message: "At least one of name, description, isActive, or allowedOrigins must be provided" }
	);

export const RotateFeedbackSourceSchema = z.object({
	sourceId: z.string(),
	projectId: ScopeProjectId,
});
export const RevokeFeedbackSourceSchema = z.object({
	sourceId: z.string(),
	projectId: ScopeProjectId,
});

export const ListFeedbackSchema = z.object({
	projectId: z.string().min(1, "projectId is required"),
	status: FeedbackStatusEnum.optional(),
	sourceId: z.string().optional(),
});

export const UpdateFeedbackSchema = z.object({
	// Optional: REST routes always pass the URL path's projectId (scoping the
	// lookup to that project); MCP tools omit it and resolve it from the feedback row.
	projectId: ScopeProjectId,
	feedbackId: z.string(),
	status: FeedbackStatusEnum,
});

export const ConvertFeedbackSchema = z.object({
	projectId: ScopeProjectId,
	feedbackId: z.string(),
});

export const BulkFeedbackIdsSchema = z.object({
	projectId: z.string().min(1, "projectId is required"),
	feedbackIds: z.array(z.string().min(1)).min(1, "At least one feedbackId is required").max(500),
});
