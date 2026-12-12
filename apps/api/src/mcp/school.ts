import { toMcpTool } from "../operations/define";
import { schoolScrumOperations } from "../school/scrum/operations";

export const schoolTools = schoolScrumOperations.map(toMcpTool);
