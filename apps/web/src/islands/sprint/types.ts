import type { SprintFieldValue } from "./fields";

export interface SprintRecord {
	id: string;
	number: number;
	name: string;
	goal: string | null;
	status: "planned" | "active" | "completed";
	// Unix seconds (API contract) — PROJ-875.
	startDate: number | null;
	endDate: number | null;
	projectId: string;
	customFields?: SprintFieldValue[];
}
