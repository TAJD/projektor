import { toMcpTool } from "../operations/define";
import { resourceLimitsOperations } from "../operations/resource-limits";

export const resourceLimitsTools = resourceLimitsOperations.map(toMcpTool);
