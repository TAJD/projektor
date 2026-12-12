import { operationsRouter } from "../../operations/define";
import { schoolScrumOperations } from "./operations";

/** Mounted at both /api/school/scrum and /bot/scrum (the board bot's address). */
export const schoolScrumRouter = operationsRouter("/api/school/scrum", schoolScrumOperations);
