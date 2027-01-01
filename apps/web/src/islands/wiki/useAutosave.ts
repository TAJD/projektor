import { useEffect, useRef, useState } from "preact/hooks";
import { ApiError, ApiOfflineError, apiFetch } from "../../utils/api-client";
import { clearLocalEdit, keepLocalEdit } from "./local-edit";
import type { ServerDraft, WikiPageData } from "./types";

const DRAFT_DELAY_MS = 1000;
/** Every publish stores a full copy of the page, so it waits for a real pause (PROJ-1334). */
const PUBLISH_DELAY_MS = 30_000;
const RETRY_MS = 15_000;

// Typing is always saved to the person's private draft. A page that isn't marked current
// then publishes it after a pause, or when they leave.
//
// PROJ-799: a draft is only written when the edit differs from the published page, and
// not until the existing server draft has been checked: if that check fails, autosave
// stays off rather than risk overwriting a draft from another device.
export type DraftStatus = "loading" | "ready" | "failed";

export interface EditState {
	editing: boolean;
	editTitle: string;
	editContent: string;
	page: WikiPageData | null;
	draftBanner: ServerDraft | null;
	baseRevisionId: string | null | undefined;
	saving: boolean;
	draftStatus: DraftStatus;
}

type OpenEdit = EditState & { page: WikiPageData };
type Problem =
	| { kind: "offline" | "signedOut" | "changedByOther" }
	| { kind: "failed"; error: string };
export type SaveState = Problem | { kind: "visible" | "saving" | "draft" | "unsaved" };
type Draft = Pick<ServerDraft, "title" | "content"> & { baseRevisionId: string | null | undefined };

export function differsFromPublished(
	page: Readonly<{ title: string; content: string }>,
	title: string,
	content: string
): boolean {
	return title !== page.title || content !== page.content;
}

const changed = (s: EditState) =>
	!!s.page && differsFromPublished(s.page, s.editTitle, s.editContent);

const draftOf = (s: EditState): Draft => ({
	title: s.editTitle,
	content: s.editContent,
	baseRevisionId: s.baseRevisionId,
});

const isStored = (stored: Draft | null, s: EditState) =>
	stored?.title === s.editTitle &&
	stored.content === s.editContent &&
	stored.baseRevisionId === s.baseRevisionId;

/** Readers of a page marked current only see an edit once someone presses Publish. */
export const needsPublishing = (page: WikiPageData | null) => page?.status === "current";

const mayWrite = (s: EditState): s is OpenEdit =>
	!!s.page && !s.draftBanner && !s.saving && s.draftStatus === "ready";

// Without a base the server can't tell that someone else changed the page.
const mayPublish = (s: EditState) =>
	mayWrite(s) && !needsPublishing(s.page) && s.baseRevisionId !== undefined && changed(s);

// PROJ-507: match the tail of apiFetch's message, not a bare "409": the request path is part
// of it, and slugs like "proj-409-notes" would otherwise read as conflicts.
export const isConflict = (e: unknown) => String(e).endsWith("failed: 409");

function problemOf(e: unknown): Problem {
	if (e instanceof ApiOfflineError) return { kind: "offline" };
	if (String(e).endsWith("failed: 401")) return { kind: "signedOut" };
	return { kind: "failed", error: e instanceof ApiError ? e.detail : String(e) };
}

interface Options {
	workspaceSlug: string | undefined;
	edit: EditState;
	/** The page as others now see it, after this edit was published. */
	onPublished: (page: WikiPageData) => void;
	/** The person left, and their last changes couldn't be published. */
	onLeftUnpublished: (page: WikiPageData) => void;
}

export function useAutosave({ workspaceSlug, edit, onPublished, onLeftUnpublished }: Options) {
	const latest = useRef(edit);
	latest.current = edit;
	const [stored, setStored] = useState<Draft | null>(null);
	const [saveProblem, setSaveProblem] = useState<Problem | null>(null);
	const [publishProblem, setPublishProblem] = useState<Problem | null>(null);
	const storedRef = useRef(stored);
	// PROJ-799: whether a server draft is known to exist. Only then does going back to the
	// published text delete it.
	const serverHasDraft = useRef(false);
	// Saving and cancelling leave edit mode having dealt with the draft themselves.
	const skipLeave = useRef(false);
	// Content sent for publishing that the server hasn't answered for. If the answer was
	// lost, the page may already have it.
	const unanswered = useRef<{ pageId: string; content: string } | null>(null);
	const published = useRef<{ from: string | null | undefined; page: WikiPageData } | null>(null);
	// One request at a time, or a late draft could land after the publish that replaced it.
	const queue = useRef<Promise<unknown>>(Promise.resolve());

	function enqueue<T>(job: () => Promise<T>): Promise<T> {
		const result = queue.current.then(job);
		queue.current = result.catch(() => {});
		return result;
	}

	const urlOf = (page: WikiPageData) => `/api/wiki/${encodeURIComponent(page.slug)}`;

	function markStored(draft: Draft | null) {
		storedRef.current = draft;
		setStored(draft);
	}

	/** An edit queued while a publish was running continues from what that published. */
	function rebased<S extends EditState>(s: S): S {
		const last = published.current;
		return last && last.page.id === s.page?.id && last.from === s.baseRevisionId
			? { ...s, page: last.page, baseRevisionId: last.page.revisionId }
			: s;
	}

	const keepLocal = (s: EditState) =>
		!!s.page &&
		keepLocalEdit(workspaceSlug, s.page, {
			title: s.editTitle,
			content: s.editContent,
			baseRevisionId: s.baseRevisionId ?? null,
		});

	function dropLocal(s: OpenEdit) {
		const now = latest.current;
		const typedSince = now.editing && now.page?.id === s.page.id && !sameText(now, s);
		if (!typedSince) clearLocalEdit(workspaceSlug, s.page);
	}

	async function deleteDraft(page: WikiPageData) {
		serverHasDraft.current = false;
		await apiFetch(`${urlOf(page)}/draft`, {
			method: "DELETE",
			workspaceSlug,
			on401: "throw",
		}).catch(() => {});
	}

	async function storeDraft(s: OpenEdit): Promise<boolean> {
		if (!changed(s)) {
			markStored(null);
			dropLocal(s);
			if (serverHasDraft.current) await deleteDraft(s.page);
			return true;
		}
		serverHasDraft.current = true;
		try {
			await apiFetch(`${urlOf(s.page)}/draft`, {
				method: "PUT",
				workspaceSlug,
				on401: "throw",
				body: { ...draftOf(s), baseRevisionId: s.baseRevisionId ?? null },
			});
			markStored(draftOf(s));
			setSaveProblem(null);
			dropLocal(s);
			return true;
		} catch (e) {
			setSaveProblem(problemOf(e));
			return false;
		}
	}

	function persist(s: OpenEdit) {
		if (changed(s)) keepLocal(s);
		return enqueue(() => storeDraft(rebased(s)));
	}

	async function send(
		s: OpenEdit,
		options: { merge?: boolean; keepalive?: boolean; on401?: "reload" | "throw" }
	): Promise<WikiPageData> {
		const { merge, keepalive, on401 = "throw" } = options;
		unanswered.current = { pageId: s.page.id, content: s.editContent };
		let revisionId: string | null | undefined;
		try {
			const answer = await apiFetch<{ revisionId?: string | null }>(urlOf(s.page), {
				method: "PUT",
				workspaceSlug,
				keepalive,
				on401,
				body: {
					// Sent only if changed here, or it would undo someone else's rename.
					...(s.editTitle !== s.page.title ? { title: s.editTitle } : {}),
					content: s.editContent,
					baseRevisionId: s.baseRevisionId,
					...(merge ? { merge: true } : {}),
				},
			});
			revisionId = answer?.revisionId;
			unanswered.current = null;
		} catch (e) {
			if (!(e instanceof ApiOfflineError)) unanswered.current = null;
			throw e;
		}
		return { ...s.page, title: s.editTitle, content: s.editContent, revisionId };
	}

	/** Finds out whether a publish whose answer was lost did reach the page. */
	async function settle<S extends OpenEdit>(s: S): Promise<S> {
		const sent = unanswered.current;
		if (sent?.pageId !== s.page.id) return s;
		const current = await apiFetch<WikiPageData>(urlOf(s.page), { workspaceSlug, on401: "throw" });
		unanswered.current = null;
		if (current.content !== sent.content) return s;
		adopt(s, current);
		return rebased(s);
	}

	function adopt(s: OpenEdit, page: WikiPageData) {
		published.current = { from: s.baseRevisionId, page };
		if (latest.current.page?.id === page.id) onPublished(page);
	}

	async function publishAfterPause(queued: OpenEdit) {
		let s = rebased(queued);
		try {
			s = await settle(s);
			if (changed(s)) {
				const sent = await send(s, {});
				// Read back for what the server works out, such as the page's status and links.
				const current = await apiFetch<WikiPageData>(urlOf(s.page), {
					workspaceSlug,
					on401: "throw",
				}).catch(() => null);
				adopt(s, current && current.revisionId === sent.revisionId ? current : sent);
			}
			// The server clears a draft that matches what was published.
			if (serverHasDraft.current && !isStored(storedRef.current, queued)) await deleteDraft(s.page);
			serverHasDraft.current = false;
			markStored(null);
			setSaveProblem(null);
			setPublishProblem(null);
			dropLocal(s);
		} catch (e) {
			setPublishProblem(isConflict(e) ? { kind: "changedByOther" } : problemOf(e));
		}
	}

	function leave(s: EditState) {
		if (!mayWrite(s)) {
			if (changed(s) && !s.draftBanner && !s.saving) keepLocal(s);
			return;
		}
		if (!isStored(storedRef.current, s)) persist(s);
		if (!mayPublish(s)) return;
		enqueue(async () => {
			try {
				const settled = await settle(rebased(s));
				if (changed(settled)) {
					const page = await send(settled, { merge: true });
					published.current = { from: settled.baseRevisionId, page };
				}
				dropLocal(s);
				if (latest.current.page?.id === s.page.id && !latest.current.editing) {
					onPublished(await apiFetch<WikiPageData>(urlOf(s.page), { workspaceSlug }));
				}
			} catch {
				onLeftUnpublished(s.page);
			}
		});
	}

	const {
		editing,
		editTitle,
		editContent,
		page,
		draftBanner,
		baseRevisionId,
		saving,
		draftStatus,
	} = edit;
	const inputs = [editing, editTitle, editContent, page, draftBanner, baseRevisionId, saving];

	useEffect(() => {
		if (!editing || !mayWrite(latest.current)) return;
		const timer = setTimeout(() => {
			const s = latest.current;
			if (!mayWrite(s) || isStored(storedRef.current, s)) return;
			persist(s);
			// Something new to publish is worth another try.
			setPublishProblem((was) => (was?.kind === "failed" ? null : was));
		}, DRAFT_DELAY_MS);
		return () => clearTimeout(timer);
	}, [...inputs, draftStatus]);

	const blocked = !!saveProblem || !!publishProblem;
	useEffect(() => {
		if (!editing || blocked || !mayPublish(latest.current)) return;
		const timer = setTimeout(() => {
			const s = latest.current;
			if (mayPublish(s) && mayWrite(s)) enqueue(() => publishAfterPause(s));
		}, PUBLISH_DELAY_MS);
		return () => clearTimeout(timer);
	}, [...inputs, draftStatus, blocked]);

	const retrying =
		editing &&
		(!!saveProblem || publishProblem?.kind === "offline" || publishProblem?.kind === "signedOut");
	useEffect(() => {
		if (!retrying) return;
		const retry = () => {
			const s = latest.current;
			if (!mayWrite(s)) return;
			enqueue(() => storeDraft(rebased(s))).then((saved) => {
				if (saved) setPublishProblem((was) => (was?.kind === "changedByOther" ? was : null));
			});
		};
		const timer = setInterval(retry, RETRY_MS);
		window.addEventListener("online", retry);
		return () => {
			clearInterval(timer);
			window.removeEventListener("online", retry);
		};
	}, [retrying]);

	// Leaving edit mode any way but Save, such as starting a new page.
	useEffect(() => {
		if (!editing) return;
		return () => {
			if (!skipLeave.current) leave(latest.current);
			skipLeave.current = false;
		};
	}, [editing]);

	// PROJ-800: for callers about to clear the page in the same step as leaving edit mode.
	// By the time the effect above cleans up, the page is gone.
	function leaveNow() {
		if (!latest.current.editing) return;
		leave(latest.current);
		skipLeave.current = true;
	}

	useEffect(() => {
		if (!editing) return;
		// Phones can end a background tab without another event.
		const onHidden = () => {
			const s = latest.current;
			if (document.visibilityState !== "hidden" || !mayWrite(s) || !changed(s)) return;
			if (!isStored(storedRef.current, s)) persist(s);
		};
		const onPageHide = () => {
			const s = latest.current;
			if (!mayWrite(s) || !changed(s)) return;
			if (!isStored(storedRef.current, s)) keepLocal(s);
			if (!mayPublish(s) || unanswered.current?.content === s.editContent) return;
			const sending = send(rebased(s), { merge: true, keepalive: true });
			// Still to be confirmed if the browser brings this page back.
			const { current } = unanswered;
			sending
				.catch(() => {})
				.then(() => {
					unanswered.current = current;
				});
		};
		const onBeforeUnload = (e: BeforeUnloadEvent) => {
			const s = latest.current;
			if (!changed(s) || isStored(storedRef.current, s)) return;
			if (!s.draftBanner && s.draftStatus !== "loading" && keepLocal(s)) return;
			e.preventDefault();
			// Legacy browsers only show the prompt when returnValue is set.
			e.returnValue = "";
		};
		document.addEventListener("visibilitychange", onHidden);
		window.addEventListener("pagehide", onPageHide);
		window.addEventListener("beforeunload", onBeforeUnload);
		return () => {
			document.removeEventListener("visibilitychange", onHidden);
			window.removeEventListener("pagehide", onPageHide);
			window.removeEventListener("beforeunload", onBeforeUnload);
		};
	}, [editing]);

	/** Publishes now, combined with what others changed. False if there was nothing to publish. */
	function publishNow(base: string | null | undefined) {
		const queued = latest.current;
		if (changed(queued) && !queued.draftBanner) keepLocal(queued);
		return enqueue(async () => {
			const s = rebased(queued);
			if (!s.page) return false;
			const settled =
				base === undefined ? await settle(s as OpenEdit) : { ...s, baseRevisionId: base };
			if (base === undefined && !changed(settled)) {
				if (!s.draftBanner) await storeDraft(settled as OpenEdit);
				return false;
			}
			await send(settled as OpenEdit, { merge: true, on401: "reload" });
			await deleteDraft(s.page);
			clearLocalEdit(workspaceSlug, s.page);
			return true;
		});
	}

	function begin() {
		serverHasDraft.current = false;
		published.current = null;
		markStored(null);
		setSaveProblem(null);
		setPublishProblem(null);
	}

	let state: SaveState;
	if (!changed(edit)) state = { kind: "visible" };
	else if (draftBanner || draftStatus === "failed") state = { kind: "unsaved" };
	else if (saveProblem) state = saveProblem;
	else if (!isStored(stored, edit)) state = { kind: "saving" };
	else state = publishProblem ?? { kind: "draft" };

	return { state, serverHasDraft, skipLeave, begin, leaveNow, publishNow };
}

const sameText = (a: EditState, b: EditState) =>
	a.editTitle === b.editTitle && a.editContent === b.editContent;
