import { z } from "zod";

export const TAG_NAME_MAX = 50;
export const MAX_LABELS = 20;

export function trimTagName(name: string): string {
	return name.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
}

export function parseJsonArray(value: string): unknown[] | undefined {
	const trimmed = value.trim();
	if (!trimmed.startsWith("[")) return undefined;
	try {
		const parsed = JSON.parse(trimmed);
		return Array.isArray(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

export const LabelsInputSchema = z
	.union([z.array(z.string()), z.string()])
	.transform((value, ctx) => {
		if (typeof value === "string" && trimTagName(value) === "") {
			ctx.addIssue({
				code: "custom",
				message: "labels can't be an empty string; pass [] to clear the labels",
			});
			return z.NEVER;
		}
		const list = typeof value === "string" ? (parseJsonArray(value) ?? [value]) : value;
		const names: string[] = [];
		for (const item of list) {
			if (typeof item !== "string") {
				ctx.addIssue({ code: "custom", message: "Every label must be a string" });
				return z.NEVER;
			}
			if (parseJsonArray(item)) {
				ctx.addIssue({
					code: "custom",
					message: `A label can't be a JSON array (${item.slice(0, 60)}); pass the labels as an array of strings`,
				});
				return z.NEVER;
			}
			const name = trimTagName(item);
			if (name) names.push(name);
		}
		return names;
	})
	.pipe(z.array(z.string().max(TAG_NAME_MAX)).max(MAX_LABELS))
	.meta({
		description:
			"Tag names (max 20, 50 chars each), matched case-insensitively against the issue's project tags. " +
			"A name the project doesn't have yet becomes a new tag. A string holding a JSON array is parsed",
	});

const TagNameSchema = z.string().overwrite(trimTagName).min(1).max(TAG_NAME_MAX);

const TagColorSchema = z
	.string()
	.regex(/^#[0-9a-fA-F]{6}$/, "Expected a hex colour like #0090ff")
	.meta({ description: "Hex colour like #0090ff" });

const ProjectParam = z.string().min(1).meta({ description: "Project UUID or key (e.g. PROJ)" });

export const ListProjectTagsSchema = z.object({ projectId: ProjectParam }).strict();

export const CreateProjectTagSchema = z
	.object({
		projectId: ProjectParam,
		name: TagNameSchema,
		color: TagColorSchema.optional().meta({
			description: "Hex colour like #0090ff; omitted picks the next palette colour",
		}),
	})
	.strict();

export const UpdateProjectTagSchema = z
	.object({
		projectId: ProjectParam,
		tagId: z.string().min(1),
		name: TagNameSchema.optional().meta({
			description: "New name. Renaming onto another tag's name merges this tag into that one",
		}),
		color: TagColorSchema.optional(),
	})
	.strict()
	.refine((v) => v.name !== undefined || v.color !== undefined, {
		message: "Pass name or color",
	});

export const DeleteProjectTagSchema = z
	.object({ projectId: ProjectParam, tagId: z.string().min(1) })
	.strict();
