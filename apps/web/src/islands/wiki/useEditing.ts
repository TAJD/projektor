import { useState } from "preact/hooks";
import { messageRef, t, type UiError } from "../../i18n";
import { ApiError, apiFetch } from "../../utils/api-client";
import { clearLocalEdit, loadLocalEdit } from "./local-edit";
import type { Ask, ServerDraft, WikiPageData } from "./types";
import { type DraftStatus, isConflict, needsPublishing, useAutosave } from "./useAutosave";

/** The start of each block that someone else changed too. */
function clashingBlocks(e: unknown): string[] {
	const body = e instanceof ApiError ? (e.body as { clashes?: { text: string }[] } | null) : null;
	return (body?.clashes ?? []).map((c) => c.text);
}

function wikiSaveErrorMessage(e: unknown): UiError {
	if (isConflict(e)) {
		return messageRef("wiki.saveConflict");
	}
	return messageRef("wiki.saveFailed", { error: String(e) });
}

export function useWikiEditing(
	workspaceSlug: string | undefined,
	page: WikiPageData | null,
	fetchPage: (s: string) => Promise<void>,
	fetchRevisions: (s: string) => Promise<void>,
	latestRevisionId: string | null | undefined,
	setPage: (update: (page: WikiPageData | null) => WikiPageData | null) => void,
	onLeftUnpublished: (page: WikiPageData) => void,
	ask: Ask
) {
	const [editing, setEditing] = useState(false);
	const [editTitle, setEditTitle] = useState("");
	const [editContent, setEditContent] = useState("");
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<UiError | null>(null);
	// PROJ-797: the last save hit a 409 (someone else saved first).
	const [conflict, setConflict] = useState(false);
	const [clashes, setClashes] = useState<string[]>([]);
	const [draftBanner, setDraftBanner] = useState<ServerDraft | null>(null);
	// PROJ-507: the revision id of the content the user actually started editing,
	// frozen at startEdit() time — sent back as baseRevisionId so the server can
	// detect a concurrent edit landing between load and save (PROJ-484's optimistic
	// lock). Using the live `latestRevisionId` at save time instead would defeat the
	// check, since it tracks whatever the page's latest revision is *right now*.
	// `undefined` (revisions not loaded when editing started) omits the field, which
	// the server treats as the transitional last-write-wins path — sending `null` there
	// would instead assert "this page has no revisions" and fail every save.
	// PROJ-495: this same value is what the draft autosave stamps as its own
	// baseRevisionId, and restoring a draft snaps it back to the draft's own
	// baseRevisionId — so publishing a restored draft conflict-checks against what the
	// draft actually started from, not whatever the page's latest revision happens to
	// be now.
	const [baseRevisionId, setBaseRevisionId] = useState<string | null | undefined>(undefined);

	const [askingToDiscard, setAskingToDiscard] = useState(false);
	const [draftStatus, setDraftStatus] = useState<DraftStatus>("loading");

	const { state, serverHasDraft, skipLeave, begin, leaveNow, publishNow } = useAutosave({
		workspaceSlug,
		edit: {
			editing,
			editTitle,
			editContent,
			page,
			draftBanner,
			baseRevisionId,
			saving: saving || askingToDiscard,
			draftStatus,
		},
		onPublished: (next) => {
			setPage((current) => (current?.id === next.id ? next : current));
			if (editing) setBaseRevisionId(next.revisionId);
			fetchRevisions(next.slug);
		},
		onLeftUnpublished,
	});

	// PROJ-495: draft is fetched from the server (not just a local check) so it
	// restores across devices, not only after a same-browser crash. Editing opens
	// immediately with the published content; the restore banner appears once the
	// fetch resolves, matching the R10 diff/choice pattern of offering rather than
	// silently applying.
	/** `from` is newer than `page` when something was saved on the way here. */
	async function startEdit(from = page) {
		if (!from) return;
		setSaveError(null);
		setDraftBanner(null);
		setDraftStatus("loading");
		begin();
		// PROJ-809: prefer the revision read together with this content; the separately
		// fetched revisions list can already include a save that the content predates.
		setBaseRevisionId(from.revisionId !== undefined ? from.revisionId : latestRevisionId);
		setEditTitle(from.title);
		setEditContent(from.content);
		setEditing(true);
		const local = loadLocalEdit(workspaceSlug, from);
		let draft = local;
		try {
			const onServer = await apiFetch<ServerDraft | null>(
				`/api/wiki/${encodeURIComponent(from.slug)}/draft`,
				{ workspaceSlug }
			);
			serverHasDraft.current = !!onServer;
			if (onServer && (!local || onServer.updatedAt > local.updatedAt)) draft = onServer;
			setDraftStatus("ready");
		} catch {
			// PROJ-799: we can't tell whether a draft from another device exists, so
			// autosaving now could silently overwrite it. Keep editing, but don't autosave.
			setDraftStatus("failed");
		}
		// PROJ-797: offer any draft that differs from what's published, regardless
		// of timestamp order — a publish by someone else after the last autosave
		// used to hide the user's draft silently. The banner notes when the page
		// has changed since the draft was started.
		if (draft && (draft.content !== from.content || draft.title !== from.title)) {
			const pageChangedSince =
				from.revisionId !== undefined
					? draft.baseRevisionId !== from.revisionId
					: draft.updatedAt <= from.updated_at;
			setDraftBanner({ ...draft, pageChangedSince });
		} else if (local) clearLocalEdit(workspaceSlug, from);
	}

	function restoreDraft() {
		if (!draftBanner) return;
		setEditTitle(draftBanner.title);
		setEditContent(draftBanner.content);
		setBaseRevisionId(draftBanner.baseRevisionId);
		setDraftBanner(null);
		serverHasDraft.current = true;
	}

	async function discardDraft() {
		if (!page) return;
		setEditTitle(page.title);
		setEditContent(page.content);
		setDraftBanner(null);
		serverHasDraft.current = false;
		clearLocalEdit(workspaceSlug, page);
		try {
			await apiFetch(`/api/wiki/${encodeURIComponent(page.slug)}/draft`, {
				method: "DELETE",
				workspaceSlug,
			});
		} catch {
			// non-fatal
		}
	}

	function cancelEdit() {
		// PROJ-796: while the restore banner is unresolved, the server draft is the
		// user's unsaved work from elsewhere — leaving must not overwrite it with the
		// published text the editor was opened with.
		if (draftBanner) skipLeave.current = true;
		setEditing(false);
		setSaveError(null);
		setConflict(false);
		setDraftBanner(null);
	}

	/** Leaves with the page as others see it. */
	async function discardChanges() {
		// Nothing may be published while the question is open.
		setAskingToDiscard(true);
		const ok = await ask({
			title: t("wiki.discardChangesTitle"),
			confirmLabel: t("wiki.discard"),
			message: t("wiki.discardChangesMessage"),
		});
		setAskingToDiscard(false);
		if (!ok) return;
		if (!draftBanner) await discardDraft();
		skipLeave.current = true;
		cancelEdit();
	}

	// Wired straight to onClick, so it must not take the event as an argument.
	function save() {
		if (state.kind === "visible") return cancelEdit();
		return saveWithBase(undefined);
	}

	async function saveWithBase(baseOverride: string | null | undefined) {
		if (!page) return;
		setSaving(true);
		setSaveError(null);
		setConflict(false);
		try {
			if (await publishNow(baseOverride)) {
				await fetchPage(page.slug);
				await fetchRevisions(page.slug);
			}
			serverHasDraft.current = false;
			skipLeave.current = true;
			setEditing(false);
		} catch (e) {
			setSaveError(wikiSaveErrorMessage(e));
			setConflict(isConflict(e));
			setClashes(clashingBlocks(e));
		} finally {
			setSaving(false);
		}
	}

	// PROJ-797: after a 409 the user is never stuck — this re-reads the page's current
	// revision and saves their text on top of it (a deliberate overwrite). Their text
	// stays in the editor either way, so they can also copy it out instead.
	async function overwriteWithMine() {
		if (!page) return;
		try {
			const current = await apiFetch<WikiPageData>(`/api/wiki/${encodeURIComponent(page.slug)}`, {
				workspaceSlug,
			});
			const base = current.revisionId !== undefined ? current.revisionId : undefined;
			setBaseRevisionId(base);
			// null is a real base ("page has no revisions"); undefined means "server
			// predates revisionId", which falls back to last-write-wins.
			await saveWithBase(base === undefined ? null : base);
		} catch (e) {
			setSaveError(wikiSaveErrorMessage(e));
		}
	}

	return {
		editing,
		setEditing,
		editTitle,
		setEditTitle,
		editContent,
		setEditContent,
		saving,
		saveError,
		overwriteWithMine: conflict ? overwriteWithMine : null,
		clashes: conflict ? clashes : [],
		draftBanner,
		draftWarning: editing && draftStatus === "failed" ? t("wiki.draftCheckFailed") : null,
		leaveNow,
		saveState: state,
		unpublished: state.kind !== "visible",
		needsPublishing: needsPublishing(page),
		discardChanges,
		startEdit,
		restoreDraft,
		discardDraft,
		cancelEdit,
		save,
	};
}
