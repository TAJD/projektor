import { operationsRouter } from "../operations/define";
import { projectTagOperations } from "../operations/project-tags";

export const projectTagsRouter = operationsRouter("/api/projects", projectTagOperations);
