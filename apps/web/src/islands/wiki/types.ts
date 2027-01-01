import type { UiError } from "../../i18n";
import type { WikiPageLink } from "../../utils/markdown";
import type { useConfirm } from "../ui/useConfirm";

// PROJ-491 (R9): the create-form's template picker draws from list_wiki_templates.
export interface TemplateOption {
	id: string;
	slug: string;
	title: string;
}

// PROJ-489 (R7): computed/derived at read time, never stored — null when the page has
// no verify_interval/status frontmatter signal at all.
export interface WikiFreshness {
	state: "fresh" | "stale" | "unverified";
	staleSince: number | null;
}

export interface SearchResult {
	id: string;
	slug: string;
	title: string;
	project_id: string | null;
	excerpt: string | null;
	// PROJ-488 (R6): denormalized frontmatter metadata, surfaced as chips in search results.
	type: string | null;
	status: string | null;
	tags: string[];
	// PROJ-489 (R7): search demotes stale/deprecated results — surfaced here so the UI
	// can show why a result ranks low.
	freshness: WikiFreshness | null;
}

export interface WikiPageData {
	id: string;
	slug: string;
	title: string;
	content: string;
	// Where the page's [[Title]] links lead (undefined from older servers).
	links?: WikiPageLink[];
	// PROJ-809: revision pointer for exactly this content (undefined from older servers).
	revisionId?: string | null;
	parent_id: string | null;
	project_id?: string | null;
	updated_at: number;
	// PROJ-488 (R6): optional YAML frontmatter, denormalized on the API side.
	type: string | null;
	tags: string[];
	status: string | null;
	verified_at: number | null;
	verified_by: string | null;
	owners: string[];
	verify_interval: number | null;
	// PROJ-489 (R7): computed freshness, surfaced in the page header.
	freshness: WikiFreshness | null;
}

// PROJ-489 (R7): the list_stale_pages maintenance queue shape.
export interface StalePageItem {
	id: string;
	slug: string;
	title: string;
	freshness: WikiFreshness | null;
}

// PROJ-488: shape returned by GET /api/wiki (listWikiPages) — used for the sidebar's
// type/status/tags filtered browse view (WikiSidebar's flat list, distinct from the
// hierarchical tree shown when no filter is active).
export interface WikiListItem {
	id: string;
	slug: string;
	title: string;
	type: string | null;
	status: string | null;
	tags: string[];
}

export interface TreeNode {
	id: string;
	slug: string;
	title: string;
	type: string | null;
	children: TreeNode[];
}

export interface FlatEntry {
	id: string;
	slug: string;
	title: string;
	parentId: string | null;
}

export interface TocItem {
	level: number;
	text: string;
	id: string;
}

export interface WikiRevision {
	id: string;
	author_id: string | null;
	author_name: string | null;
	created_at: number;
	summary: string | null;
}

// PROJ-807: state for the "page moved to trash" toast shown after a delete, with an
// Undo action wired to the existing trash-undelete endpoint.
export interface UndoToast {
	message: string;
	/** The undo itself. Only a rejection here is reported as "Undo failed". Without it, the toast only informs. */
	undo?: () => Promise<string>;
	/**
	 * Best-effort follow-up once `undo` has succeeded (refresh the tree, go back to the
	 * page), given what `undo` resolved to. Its failures are swallowed: the page is
	 * already restored, so "Undo failed" would be false.
	 */
	afterUndo?: (result: string) => void | Promise<void>;
}

export interface Attachment {
	id: string;
	filename: string;
	contentType: string;
	size: number;
	createdAt: number;
}

// PROJ-495 (R13): shape of a saved server-side draft (services/wiki-drafts.ts#getWikiDraft).
export interface ServerDraft {
	title: string;
	content: string;
	baseRevisionId: string | null;
	updatedAt: number;
	// PROJ-797 (client-only): the page was saved by someone since this draft started.
	pageChangedSince?: boolean;
}

/** `at` is the revision being restored, or "delete". */
export type ActionError = { at: string; message: UiError };

// PROJ-492 (R10): one-click restore is a client-side convenience — it reads the old
// revision's content, then resubmits it through the SAME update_wiki_page write path as
// a normal edit (baseRevisionId + summary), so it gets ordinary optimistic-locking/
// frontmatter/FTS/link-reindex treatment for free and creates a new revision rather than
// rewriting history. No dedicated restore endpoint.
export type Ask = ReturnType<typeof useConfirm>["ask"];
