import { slugify } from "../lib/slugify";

/**
 * Build the canonical pretty URL for an issue.
 * Falls back to the UUID-based URL when projectSlug is unavailable.
 */
export function issueUrl(
	projectSlug: string | null | undefined,
	issueNumber: number,
	title: string,
	fallbackId?: string
): string {
	if (!projectSlug) {
		return fallbackId ? `/issues/view?id=${fallbackId}` : "#";
	}
	return `/projects/${projectSlug}/issues/${issueNumber}/${slugify(title)}`;
}

/**
 * PROJ-1187: the sprint board's pretty URL. The name slug is decorative — the page
 * resolves the sprint from the key and number alone, so a rename never breaks a link.
 */
export function sprintBoardUrl(
	projectKey: string,
	sprint: { number: number; name: string }
): string {
	return `/projects/${projectKey}/sprints/${sprint.number}/${slugify(sprint.name)}`;
}

/** The project key and sprint number in a sprint board path, or null if it isn't one. */
export function parseSprintBoardPath(
	pathname: string
): { projectKey: string; number: number } | null {
	const m = pathname.match(/^\/projects\/([A-Za-z][A-Za-z0-9]*)\/sprints\/(\d{1,9})(?:\/|$)/);
	return m ? { projectKey: m[1].toUpperCase(), number: Number(m[2]) } : null;
}
