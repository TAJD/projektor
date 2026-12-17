import { toMcpTool } from "../operations/define";
import { projectTagOperations } from "../operations/project-tags";

export const projectTagsTools = projectTagOperations.map(toMcpTool);
