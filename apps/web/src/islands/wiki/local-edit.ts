import { clearDraft, draftKey, loadDraft, saveDraft } from "../../utils/drafts";
import type { ServerDraft, WikiPageData } from "./types";

// PROJ-1334: this browser's copy of an edit, kept only until the server has the text, so
// that a closed tab, a lost connection or a lost session costs nothing.

type PageId = Pick<WikiPageData, "id">;

const keyOf = (workspaceSlug: string | undefined, page: PageId) =>
	draftKey(workspaceSlug, `wiki:${page.id}`, "edit");

export function loadLocalEdit(workspaceSlug: string | undefined, page: PageId): ServerDraft | null {
	try {
		return JSON.parse(loadDraft(keyOf(workspaceSlug, page)) ?? "null");
	} catch {
		return null;
	}
}

/** False if the browser wouldn't store it. */
export function keepLocalEdit(
	workspaceSlug: string | undefined,
	page: PageId,
	edit: Omit<ServerDraft, "updatedAt">
): boolean {
	const key = keyOf(workspaceSlug, page);
	const value = JSON.stringify({ ...edit, updatedAt: Math.floor(Date.now() / 1000) });
	saveDraft(key, value);
	return loadDraft(key) === value;
}

export const clearLocalEdit = (workspaceSlug: string | undefined, page: PageId) =>
	clearDraft(keyOf(workspaceSlug, page));
