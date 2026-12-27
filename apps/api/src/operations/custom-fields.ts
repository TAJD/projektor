import { z } from "zod";
import {
	AppliesToEnum,
	CreateCustomFieldDefSchema,
	UpdateCustomFieldDefFields,
} from "../schemas/custom-fields";
import {
	createCustomFieldDef,
	deleteCustomFieldDef,
	listCustomFieldDefs,
	updateCustomFieldDef,
} from "../services/custom-fields";
import { defineOperation } from "./define";

const base = {
	domain: "custom-fields",
	keywords: ["custom fields", "fields", "attributes", "metadata", "schema", "properties"],
};

const IdInput = z.object({ id: z.string().min(1) });

export const customFieldOperations = [
	defineOperation({
		...base,
		id: "list_custom_field_defs",
		method: "GET",
		path: "/api/custom-fields",
		tier: "read",
		summary:
			"List custom field definitions. Issue fields unless appliesTo is sprint, " +
			"when each also carries sprintCount (sprints with a value).",
		input: z.object({
			projectId: z.string().nullable().optional().meta({
				description:
					"Optional project ID to include project-scoped fields alongside workspace-wide fields; null for workspace-wide fields only",
			}),
			appliesTo: AppliesToEnum.optional().meta({
				description: "Which fields to list: issue (default) or sprint",
			}),
		}),
		run: (ctx, { projectId, appliesTo }) => listCustomFieldDefs(ctx, projectId, appliesTo),
	}),
	defineOperation({
		...base,
		id: "create_custom_field_def",
		method: "POST",
		path: "/api/custom-fields",
		tier: "write",
		minRole: "admin",
		status: 201,
		summary: "Create a custom field definition (owner/admin only)",
		input: CreateCustomFieldDefSchema,
		run: (ctx, input) => createCustomFieldDef(ctx, input),
	}),
	defineOperation({
		...base,
		id: "update_custom_field_def",
		method: "PATCH",
		path: "/api/custom-fields/:id",
		tier: "write",
		minRole: "admin",
		summary:
			"Update a custom field's label or options (owner/admin only). " +
			"renameOption renames one option and its values; an option that sprints use can't be removed.",
		input: UpdateCustomFieldDefFields.extend(IdInput.shape),
		run: (ctx, { id, ...fields }) => updateCustomFieldDef(ctx, id, fields),
	}),
	defineOperation({
		...base,
		id: "delete_custom_field_def",
		method: "DELETE",
		path: "/api/custom-fields/:id",
		tier: "destructive",
		minRole: "admin",
		summary:
			"Delete a custom field (owner/admin only). An issue field with values is refused; " +
			"a sprint field's values are deleted with it and counted in removedValues.",
		input: IdInput,
		run: (ctx, { id }) => deleteCustomFieldDef(ctx, id),
	}),
];
