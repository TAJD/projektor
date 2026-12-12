import { operationsRouter } from "../operations/define";
import { resourceLimitsOperations } from "../operations/resource-limits";

export const resourceLimitsRouter = operationsRouter("/api/admin", resourceLimitsOperations);
