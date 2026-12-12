import { z } from "zod";

// No input: the endpoint reports the current deployment's resource usage and
// the Free-plan limits for those resources.
export const GetResourceLimitsSchema = z.object({});
