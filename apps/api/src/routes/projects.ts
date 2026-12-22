import { serviceErrToResponse } from "../http/error-adapter";
import { operationsRouter } from "../operations/define";
import { projectOperations } from "../operations/projects";
import { recordProjectView } from "../services/projects";
import { ctxFromHono } from "../services/types";

const [list, ...rest] = projectOperations;

export const projectsRouter = operationsRouter("/api/projects", rest);
projectsRouter.post("/:id/view", async (c) => {
	try {
		await recordProjectView(ctxFromHono(c), c.req.param("id"));
		return c.body(null, 204);
	} catch (e) {
		return serviceErrToResponse(c, e);
	}
});
export const workspaceProjectsRouter = operationsRouter("/api/workspaces", [list]);
