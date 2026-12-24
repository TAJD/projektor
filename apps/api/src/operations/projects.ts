import { z } from "zod";
import { authorizeProjectCreate, authorizeProjectUpdate } from "../auth/project-policies";
import {
	CreateProjectSchema,
	ListProjectAccessSchema,
	ProjectOrderBySchema,
	RemoveProjectAccessSchema,
	SetProjectAccessSchema,
	UpdateProjectSchema,
} from "../schemas/projects";
import {
	listProjectAccess,
	removeProjectAccess,
	setProjectAccess,
} from "../services/project-access";
import {
	createProject,
	deleteProject,
	getProject,
	getProjectBySlug,
	listProjects,
	updateProject,
} from "../services/projects";
import { defineOperation } from "./define";

const base = {
	domain: "projects",
	keywords: ["project", "board", "repo", "workstream", "archive", "key"],
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const projectOperations = [
	defineOperation({
		...base,
		id: "list_projects",
		method: "GET",
		path: "/api/workspaces/:slug/projects",
		tier: "read",
		summary: "List projects in the workspace. Archived projects are excluded by default.",
		input: z.object({
			includeArchived: z
				.boolean()
				.optional()
				.meta({ description: "Include archived projects in the results (default false)" }),
			writable: z.boolean().optional().meta({
				description:
					"Only projects you can write to (default false). Each row then carries your role there: member or admin",
			}),
			orderBy: ProjectOrderBySchema.optional().meta({
				description:
					"name (default), or recent: the projects you last opened in the web app first, then the rest by name",
			}),
		}),
		run: (ctx, input) => listProjects(ctx, input),
	}),
	defineOperation({
		...base,
		id: "create_project",
		method: "POST",
		path: "/api/projects",
		tier: "write",
		minRole: "viewer",
		status: 201,
		summary:
			"Create a new project in the workspace (workspace owner/admin or a member granted project creation). " +
			"A delegated creator gets an admin grant on the new project.",
		input: CreateProjectSchema,
		authorize: authorizeProjectCreate,
		run: (ctx, input) => createProject(ctx, input),
	}),
	defineOperation({
		...base,
		id: "get_project",
		method: "GET",
		path: "/api/projects/:id",
		tier: "read",
		summary: "Get a project by ID (or by its URL slug)",
		input: z.object({ id: z.string().meta({ description: "Project ID" }) }),
		run: (ctx, { id }) => (UUID_RE.test(id) ? getProject(ctx, id) : getProjectBySlug(ctx, id)),
	}),
	defineOperation({
		...base,
		id: "update_project",
		method: "PATCH",
		path: "/api/projects/:id",
		tier: "write",
		minRole: "viewer",
		summary:
			"Update a project name, description, color, archived state, or epic-closing behaviour (workspace owner/admin or project admin). Set archived: true to hide it from the default project list, false to restore it. " +
			"epicAutoClose: true closes an epic automatically when its last child is done/cancelled; false (default) makes update_issue/finish_work return parentReadyToClose:{ref} instead.",
		input: UpdateProjectSchema.extend({ id: z.string().meta({ description: "Project ID" }) }),
		authorize: authorizeProjectUpdate,
		run: (ctx, { id, ...fields }) => updateProject(ctx, id, fields),
	}),
	defineOperation({
		...base,
		id: "delete_project",
		method: "DELETE",
		path: "/api/projects/:id",
		tier: "destructive",
		minRole: "owner",
		summary: "Delete a project and all its issues (owner only)",
		input: z.object({ id: z.string().min(1).meta({ description: "Project ID" }) }),
		run: (ctx, { id }) => deleteProject(ctx, id),
	}),
	defineOperation({
		...base,
		id: "list_project_access",
		method: "GET",
		path: "/api/projects/:projectId/access",
		tier: "read",
		summary:
			"List the direct user grants on a project (workspace owner/admin or project admin). " +
			"Group grants are managed separately through the groups domain.",
		input: ListProjectAccessSchema,
		run: (ctx, input) => listProjectAccess(ctx, input),
	}),
	defineOperation({
		...base,
		id: "set_project_access",
		method: "PUT",
		path: "/api/projects/:projectId/access/:userId",
		tier: "write",
		minRole: "viewer",
		summary:
			"Grant or change a workspace member's direct role on a project (workspace owner/admin or project admin). " +
			"Independent of group grants; only applies to this project.",
		input: SetProjectAccessSchema,
		run: (ctx, input) => setProjectAccess(ctx, input),
	}),
	defineOperation({
		...base,
		id: "remove_project_access",
		method: "DELETE",
		path: "/api/projects/:projectId/access/:userId",
		tier: "destructive",
		minRole: "viewer",
		summary:
			"Remove a workspace member's direct grant on a project (workspace owner/admin or project admin). " +
			"Group grants and access through other projects are unaffected.",
		input: RemoveProjectAccessSchema,
		run: (ctx, input) => removeProjectAccess(ctx, input),
	}),
];
