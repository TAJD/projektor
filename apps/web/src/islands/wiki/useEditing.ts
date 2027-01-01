import { useEffect, useRef, useState } from "preact/hooks";
import { messageRef, t, type UiError } from "../../i18n";
import { ApiError, apiFetch } from "../../utils/api-client";
import type { ServerDraft, WikiPageData } from "./types";

// PROJ-495 (R13): server-side per-user draft autosave, replacing the PROJ-227
// localStorage version so an in-progress edit survives a device switch, not just a
// same-browser crash. Same ~1s debounce cadence as before; debouncing stays entirely
// client-side (no server-side throttling) so this is just a plain PUT on a timer.
//
// PROJ-799: a draft is only written when the edit actually differs from the
// published page (so opening and cancelling never leaves a spurious "Restore unsaved
// draft?" behind), and reverting to the published text deletes the draft this
// session wrote. Autosave is paused while a save is in flight, and stays off until
// the existing server draft has been checked — if that check fails, autosave is
// disabled for the session rather than risk overwriting a draft from another device.
export type DraftStatus = "loading" | "ready" | "failed";

interface UseServerDraftAutosaveOptions {
	workspaceSlug: string | undefined;
	editing: boolean;
	editTitle: string;
	editContent: string;
	page: WikiPageData | null;
	draftBanner: ServerDraft | null;
	baseRevisionId: string | null | undefined;
	saving: boolean;
	draftStatus: DraftStatus;
}

export function differsFromPublished(
	page: Readonly<{ title: string; content: string }>,
	title: string,
	content: string
): boolean {
	return title !== page.title || content !== page.content;
}

function useServerDraftAutosave(options: UseServerDraftAutosaveOptions) {
	const {
		workspaceSlug,
		editing,
		editTitle,
		editContent,
		page,
		draftBanner,
		baseRevisionId,
		saving,
		draftStatus,
	} = options;
	// Latest edit state for the flush-on-leave effect below, since its cleanup
	// closure would otherwise only see the values from when `editing` last changed.
	const latestDraftStateRef = useRef(options);
	latestDraftStateRef.current = options;

	// save() clears the draft itself right before leaving edit mode; set this to
	// suppress the flush below so it doesn't resurrect the just-cleared draft.
	const skipLeaveFlushRef = useRef(false);
	// PROJ-799: whether a server draft for this page is known to exist (this session
	// wrote one, or the user restored the one found on open). Only then does reverting
	// to the published text issue a DELETE — never for a draft this session hasn't seen.
	const serverHasDraftRef = useRef(false);

	function persistDraft(
		p: WikiPageData,
		title: string,
		content: string,
		base: string | null | undefined
	) {
		const path = `/api/wiki/${encodeURIComponent(p.slug)}/draft`;
		// Best-effort: a failed autosave shouldn't interrupt editing or surface an
		// error — the explicit Save button remains the source of truth.
		if (differsFromPublished(p, title, content)) {
			serverHasDraftRef.current = true;
			apiFetch(path, {
				method: "PUT",
				workspaceSlug,
				body: { title, content, baseRevisionId: base ?? null },
			}).catch(() => {});
		} else if (serverHasDraftRef.current) {
			serverHasDraftRef.current = false;
			apiFetch(path, { method: "DELETE", workspaceSlug }).catch(() => {});
		}
	}

	function mayWrite(s: UseServerDraftAutosaveOptions): s is UseServerDraftAutosaveOptions & {
		page: WikiPageData;
	} {
		return !!s.page && !s.draftBanner && !s.saving && s.draftStatus === "ready";
	}

	useEffect(() => {
		const s = latestDraftStateRef.current;
		if (!editing || !mayWrite(s)) return;
		const timer = setTimeout(() => {
			persistDraft(s.page, editTitle, editContent, baseRevisionId);
		}, 1000);
		return () => clearTimeout(timer);
	}, [editing, editTitle, editContent, page, draftBanner, baseRevisionId, saving, draftStatus]);

	// Flush any not-yet-debounced edits when leaving edit mode via navigation (not
	// just Save/Cancel), so a quick click-away doesn't drop the last <1s of
	// keystrokes from the safety-net draft.
	useEffect(() => {
		const wasEditing = editing;
		return () => {
			if (!wasEditing) return;
			if (skipLeaveFlushRef.current) {
				skipLeaveFlushRef.current = false;
				return;
			}
			const s = latestDraftStateRef.current;
			if (!mayWrite(s)) return;
			persistDraft(s.page, s.editTitle, s.editContent, s.baseRevisionId);
		};
	}, [editing]);

	// PROJ-800: an explicit flush for callers about to clear page state in the same
	// batch as leaving edit mode (navigation). By the time the leave-flush cleanup
	// above runs, the ref already holds `page: null`, so it can't write — flush here
	// first, then suppress that now-redundant cleanup.
	function flushDraftNow() {
		const s = latestDraftStateRef.current;
		if (!s.editing) return;
		skipLeaveFlushRef.current = true;
		if (!mayWrite(s)) return;
		persistDraft(s.page, s.editTitle, s.editContent, s.baseRevisionId);
	}

	return { skipLeaveFlushRef, serverHasDraftRef, flushDraftNow };
}

// PROJ-800: closing or reloading the tab mid-edit asks first when there are unsaved
// changes — a debounced draft can't be flushed from an unloading page reliably.
function useUnsavedChangesGuard(
	editing: boolean,
	page: WikiPageData | null,
	editTitle: string,
	editContent: string
) {
	const dirty = editing && !!page && differsFromPublished(page, editTitle, editContent);
	useEffect(() => {
		if (!dirty) return;
		const onBeforeUnload = (e: BeforeUnloadEvent) => {
			e.preventDefault();
			// Legacy browsers only show the prompt when returnValue is set.
			e.returnValue = "";
		};
		window.addEventListener("beforeunload", onBeforeUnload);
		return () => window.removeEventListener("beforeunload", onBeforeUnload);
	}, [dirty]);
}

async function saveWikiPageEdit(
	params: Readonly<{
		workspaceSlug: string | undefined;
		page: WikiPageData;
		editTitle: string;
		editContent: string;
		baseRevisionId: string | null | undefined;
		fetchPage: (s: string) => Promise<void>;
		fetchRevisions: (s: string) => Promise<void>;
	}>
): Promise<void> {
	const { workspaceSlug, page, editTitle, editContent, baseRevisionId, fetchPage, fetchRevisions } =
		params;
	await apiFetch(`/api/wiki/${encodeURIComponent(page.slug)}`, {
		method: "PUT",
		workspaceSlug,
		body: {
			// Sent only if changed here, or it would undo someone else's rename.
			...(editTitle !== page.title ? { title: editTitle } : {}),
			content: editContent,
			baseRevisionId,
			merge: true,
		},
	});
	try {
		await apiFetch(`/api/wiki/${encodeURIComponent(page.slug)}/draft`, {
			method: "DELETE",
			workspaceSlug,
		});
	} catch {
		// non-fatal
	}
	await fetchPage(page.slug);
	await fetchRevisions(page.slug);
}

// PROJ-507: a 409 means someone else saved this page after we loaded it (PROJ-484's
// optimistic lock rejected our stale baseRevisionId) — surface that distinctly rather
// than the generic failure message, so the user knows to reload instead of retrying the
// same save. Match the tail of apiFetch's message, not a bare "409" — the request path is
// part of it, and slugs like "proj-409-notes" would otherwise read as conflicts.
function isWikiSaveConflict(e: unknown): boolean {
	return String(e).endsWith("failed: 409");
}

/** The start of each block that someone else changed too. */
function clashingBlocks(e: unknown): string[] {
	const body = e instanceof ApiError ? (e.body as { clashes?: { text: string }[] } | null) : null;
	return (body?.clashes ?? []).map((c) => c.text);
}

function wikiSaveErrorMessage(e: unknown): UiError {
	if (isWikiSaveConflict(e)) {
		return messageRef("wiki.saveConflict");
	}
	return messageRef("wiki.saveFailed", { error: String(e) });
}

export function useWikiEditing(
	workspaceSlug: string | undefined,
	page: WikiPageData | null,
	fetchPage: (s: string) => Promise<void>,
	fetchRevisions: (s: string) => Promise<void>,
	latestRevisionId: string | null | undefined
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

	const [draftStatus, setDraftStatus] = useState<DraftStatus>("loading");

	const { skipLeaveFlushRef, serverHasDraftRef, flushDraftNow } = useServerDraftAutosave({
		workspaceSlug,
		editing,
		editTitle,
		editContent,
		page,
		draftBanner,
		baseRevisionId,
		saving,
		draftStatus,
	});
	useUnsavedChangesGuard(editing, page, editTitle, editContent);

	// PROJ-495: draft is fetched from the server (not just a local check) so it
	// restores across devices, not only after a same-browser crash. Editing opens
	// immediately with the published content; the restore banner appears once the
	// fetch resolves, matching the R10 diff/choice pattern of offering rather than
	// silently applying.
	async function startEdit() {
		if (!page) return;
		setSaveError(null);
		setDraftBanner(null);
		setDraftStatus("loading");
		serverHasDraftRef.current = false;
		// PROJ-809: prefer the revision read together with this content; the separately
		// fetched revisions list can already include a save that the content predates.
		setBaseRevisionId(page.revisionId !== undefined ? page.revisionId : latestRevisionId);
		setEditTitle(page.title);
		setEditContent(page.content);
		setEditing(true);
		try {
			const draft = await apiFetch<ServerDraft | null>(
				`/api/wiki/${encodeURIComponent(page.slug)}/draft`,
				{ workspaceSlug }
			);
			// PROJ-797: offer any draft that differs from what's published, regardless
			// of timestamp order — a publish by someone else after the last autosave
			// used to hide the user's draft silently. The banner notes when the page
			// has changed since the draft was started.
			if (draft && (draft.content !== page.content || draft.title !== page.title)) {
				const pageChangedSince =
					page.revisionId !== undefined
						? draft.baseRevisionId !== page.revisionId
						: draft.updatedAt <= page.updated_at;
				setDraftBanner({ ...draft, pageChangedSince });
			}
			// A draft identical to the published page is still a row we may delete if
			// the user types and then reverts.
			serverHasDraftRef.current = !!draft;
			setDraftStatus("ready");
		} catch {
			// PROJ-799: we can't tell whether a draft from another device exists, so
			// autosaving now could silently overwrite it. Keep editing, but don't autosave.
			setDraftStatus("failed");
		}
	}

	function restoreDraft() {
		if (!draftBanner) return;
		setEditTitle(draftBanner.title);
		setEditContent(draftBanner.content);
		setBaseRevisionId(draftBanner.baseRevisionId);
		setDraftBanner(null);
		serverHasDraftRef.current = true;
	}

	async function discardDraft() {
		if (!page) return;
		setEditTitle(page.title);
		setEditContent(page.content);
		setDraftBanner(null);
		serverHasDraftRef.current = false;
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
		if (draftBanner) skipLeaveFlushRef.current = true;
		setEditing(false);
		setSaveError(null);
		setConflict(false);
		setDraftBanner(null);
	}

	// Wired straight to onClick, so it must not take the event as an argument.
	function save() {
		return saveWithBase(undefined);
	}

	async function saveWithBase(baseOverride: string | null | undefined) {
		if (!page) return;
		setSaving(true);
		setSaveError(null);
		setConflict(false);
		try {
			await saveWikiPageEdit({
				workspaceSlug,
				page,
				editTitle,
				editContent,
				baseRevisionId: baseOverride !== undefined ? baseOverride : baseRevisionId,
				fetchPage,
				fetchRevisions,
			});
			serverHasDraftRef.current = false;
			skipLeaveFlushRef.current = true;
			setEditing(false);
		} catch (e) {
			setSaveError(wikiSaveErrorMessage(e));
			setConflict(isWikiSaveConflict(e));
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
		flushDraftNow,
		startEdit,
		restoreDraft,
		discardDraft,
		cancelEdit,
		save,
	};
}
