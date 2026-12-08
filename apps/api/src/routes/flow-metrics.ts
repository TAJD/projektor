import { operationsRouter } from "../operations/define";
import { flowMetricsOperations } from "../operations/flow-metrics";

// Base "/api": the project-scoped op mounts at /projects/:projectId/flow-metrics
// and the workspace-wide op at /flow-metrics. Mounted at "/api" in index.ts.
export const flowMetricsRouter = operationsRouter("/api", flowMetricsOperations);
