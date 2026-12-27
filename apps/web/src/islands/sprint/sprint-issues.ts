import { fetchAllIssues } from "../../utils/paginate";
import type { CustomFieldValue } from "../board-utils";

export interface SprintIssue {
	id: string;
	title: string;
	number: number;
	status_category: string | null;
	project_key: string | null;
	customFields: CustomFieldValue[];
}

export function getStoryPoints(issue: SprintIssue): number {
	const cf = issue.customFields?.find((f) => f.key === "story_points");
	if (!cf) return 0;
	const n = parseFloat(cf.value);
	return Number.isNaN(n) ? 0 : n;
}

export async function fetchSprintIssues(
	sprintId: string,
	workspaceSlug: string | undefined
): Promise<SprintIssue[]> {
	return fetchAllIssues<SprintIssue>({ sprintId }, workspaceSlug).catch(() => []);
}
