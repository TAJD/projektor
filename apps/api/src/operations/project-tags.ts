import {
	CreateProjectTagSchema,
	DeleteProjectTagSchema,
	ListProjectTagsSchema,
	UpdateProjectTagSchema,
} from "../schemas/project-tags";
import {
	createProjectTag,
	deleteProjectTag,
	listProjectTags,
	updateProjectTag,
} from "../services/project-tags";
import { defineOperation } from "./define";

const base = {
	domain: "project-tags",
	keywords: ["tags", "labels", "project tags", "categories"],
};

export const projectTagOperations = [
	defineOperation({
		...base,
		id: "list_project_tags",
		method: "GET",
		path: "/api/projects/:projectId/tags",
		tier: "read",
		summary:
			"List a project's tags as {items: [{id, name, color, usageCount}]}, sorted by name. " +
			"Issue `labels` are these tags' names.",
		input: ListProjectTagsSchema,
		run: (ctx, input) => listProjectTags(ctx, input),
	}),
	defineOperation({
		...base,
		id: "create_project_tag",
		method: "POST",
		path: "/api/projects/:projectId/tags",
		tier: "write",
		minRole: "viewer",
		status: 201,
		summary:
			"Create a tag in a project (project admin). Names are unique per project, ignoring case. " +
			"Issues also create tags just by using a new label.",
		input: CreateProjectTagSchema,
		run: (ctx, input) => createProjectTag(ctx, input),
	}),
	defineOperation({
		...base,
		id: "update_project_tag",
		method: "PATCH",
		path: "/api/projects/:projectId/tags/:tagId",
		tier: "write",
		minRole: "viewer",
		summary:
			"Rename or recolour a project tag (project admin); its issues show the change at once. " +
			"Renaming onto another tag's name merges this tag into that one and returns it with `mergedFrom`.",
		input: UpdateProjectTagSchema,
		run: (ctx, input) => updateProjectTag(ctx, input),
	}),
	defineOperation({
		...base,
		id: "delete_project_tag",
		method: "DELETE",
		path: "/api/projects/:projectId/tags/:tagId",
		tier: "destructive",
		minRole: "viewer",
		summary:
			"Delete a project tag and remove it from every issue that carries it (project admin). " +
			"Returns how many issues it was removed from as `removedFromIssues`.",
		input: DeleteProjectTagSchema,
		run: (ctx, input) => deleteProjectTag(ctx, input),
	}),
];
