import type { RefObject } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { messageRef, type UiError } from "../../i18n";
import { ApiError, ApiOfflineError, apiFetch } from "../../utils/api-client";
import { useCanWriteProject } from "../../utils/project-write";
import { findTaskLine, setTask } from "../../utils/tasks";
import { useIsWorkspaceAdmin } from "../../utils/workspace-role";
import type { WikiPageData } from "./types";

const SEND_DELAY_MS = 1500;
const BOX_RE = /<input[^>]*class="task-box"[^>]*>/g;

/** Ticks sent together, each with the box it was made on. */
interface Batch {
	page: WikiPageData;
	base: string | null;
	ticks: Map<number, { index: number; checked: boolean }>;
}

interface Options {
	workspaceSlug: string | undefined;
	page: WikiPageData | null;
	renderedHtml: string;
	contentRef: RefObject<HTMLDivElement>;
	contentMountToken: number;
	latestRevisionId: string | null | undefined;
	setPage: (update: (page: WikiPageData | null) => WikiPageData | null) => void;
	fetchRevisions: (s: string) => Promise<void>;
	/** Ticks failed after the person had moved on from their page. */
	onLost: (page: WikiPageData) => void;
}

const boxesIn = (container: HTMLElement | null) =>
	Array.from(container?.querySelectorAll<HTMLInputElement>("input.task-box") ?? []);

function nameOf(box: HTMLInputElement): string {
	const item = box.closest("li")?.cloneNode(true) as HTMLElement | undefined;
	for (const extra of item?.querySelectorAll("ul, ol, .code-bar") ?? []) extra.remove();
	return item?.textContent?.trim() ?? "";
}

function failureOf(e: unknown): UiError {
	if (e instanceof ApiOfflineError) return messageRef("wiki.tickOffline");
	if (e instanceof ApiError && e.status === 409) return messageRef("wiki.tickConflict");
	return messageRef("wiki.tickFailed", { error: e instanceof ApiError ? e.detail : String(e) });
}

/** Ticking a page's checklists while reading it. */
export function useWikiTicks(options: Options) {
	const { workspaceSlug, page, renderedHtml, contentRef, contentMountToken } = options;
	const canWriteProject = useCanWriteProject(page?.project_id, workspaceSlug);
	// A page with no project is writable by workspace admins only.
	const isAdmin = useIsWorkspaceAdmin(workspaceSlug);
	const editable = page?.project_id ? canWriteProject : !!page && isAdmin === true;
	// The page is only replaced when something other than a tick changes, so that ticking
	// keeps focus, drawn diagrams and the scroll position.
	const shape = renderedHtml.replace(BOX_RE, (box) => box.replace(' checked=""', ""));
	const html = useMemo(() => renderedHtml, [shape]);
	const [error, setError] = useState<{ pageId: string; message: UiError } | null>(null);
	const [settledCount, setSettledCount] = useState(0);
	const latest = useRef(options);
	latest.current = options;
	const pending = useRef<Batch | null>(null);
	const sending = useRef(new Set<Batch>());
	const queue = useRef<Promise<WikiPageData | undefined>>(Promise.resolve(undefined));
	const timer = useRef<ReturnType<typeof setTimeout>>();

	useLayoutEffect(() => {
		const states = (renderedHtml.match(BOX_RE) ?? []).map((box) => box.includes(' checked=""'));
		const unsettled = [...sending.current, pending.current].flatMap((batch) =>
			batch && batch.page.id === page?.id ? [...batch.ticks.values()] : []
		);
		boxesIn(contentRef.current).forEach((box, i) => {
			box.disabled = !editable;
			box.checked = unsettled.findLast((t) => t.index === i)?.checked ?? states[i];
			box.setAttribute("aria-label", nameOf(box));
		});
	}, [renderedHtml, html, contentMountToken, editable, settledCount]);

	async function send(batch: Batch, keepalive = false): Promise<WikiPageData | undefined> {
		const url = `/api/wiki/${encodeURIComponent(batch.page.slug)}`;
		const isShown = () => latest.current.page?.id === batch.page.id;
		sending.current.add(batch);
		let failure: UiError | null = null;
		try {
			await apiFetch(url, {
				method: "PATCH",
				workspaceSlug,
				keepalive,
				on401: "throw",
				body: {
					op: "set_tasks",
					baseRevisionId: batch.base,
					tasks: Array.from(batch.ticks, ([line, { checked }]) => ({ line, checked })),
				},
			});
		} catch (e) {
			failure = failureOf(e);
			// Ticks made on a page that has since changed would be refused too.
			if (e instanceof ApiError && e.status === 409) pending.current = null;
		}
		// Read back whole: others may have ticked too, and the revision has to match the text.
		const current = await apiFetch<WikiPageData>(url, { workspaceSlug, on401: "throw" }).catch(
			() => undefined
		);
		sending.current.delete(batch);
		latest.current.setPage((shown) => {
			if (shown?.id !== batch.page.id) return shown;
			if (current) return current;
			if (failure) return shown;
			let { content } = shown;
			for (const [line, { checked }] of batch.ticks) content = setTask(content, line, checked);
			return { ...shown, content };
		});
		if (isShown()) {
			if (failure) setError({ pageId: batch.page.id, message: failure });
			void latest.current.fetchRevisions(batch.page.slug);
		} else if (failure) latest.current.onLost(batch.page);
		setSettledCount((n) => n + 1);
		return current;
	}

	/** Sends what is waiting. Resolves to the page as it is once everything has arrived. */
	function flush(): Promise<WikiPageData | undefined> {
		clearTimeout(timer.current);
		const batch = pending.current;
		pending.current = null;
		if (batch) queue.current = queue.current.then(() => send(batch));
		return queue.current;
	}

	/** For a page that may not live to see the queue. */
	function sendNow() {
		clearTimeout(timer.current);
		const batch = pending.current;
		pending.current = null;
		if (!batch) return;
		const sent = send(batch, true);
		queue.current = queue.current.then(() => sent);
	}

	function tick(box: HTMLInputElement) {
		const { page: shown, latestRevisionId } = latest.current;
		if (!shown) return;
		const index = boxesIn(contentRef.current).indexOf(box);
		const line = findTaskLine(shown.content, shown.title, index);
		if (line === null) {
			box.checked = !box.checked;
			setError({ pageId: shown.id, message: messageRef("wiki.tickUnmatched") });
			return;
		}
		setError(null);
		pending.current ??= {
			page: shown,
			base: shown.revisionId !== undefined ? shown.revisionId : (latestRevisionId ?? null),
			ticks: new Map(),
		};
		pending.current.ticks.set(line, { index, checked: box.checked });
		clearTimeout(timer.current);
		timer.current = setTimeout(flush, SEND_DELAY_MS);
	}

	useEffect(() => {
		const container = contentRef.current;
		const onChange = (e: Event) => {
			const box = e.target as HTMLInputElement;
			if (box.matches("input.task-box")) tick(box);
		};
		container?.addEventListener("change", onChange);
		return () => container?.removeEventListener("change", onChange);
	}, [contentMountToken]);

	useEffect(() => {
		const onHidden = () => {
			if (document.visibilityState === "hidden") sendNow();
		};
		document.addEventListener("visibilitychange", onHidden);
		window.addEventListener("pagehide", sendNow);
		return () => {
			document.removeEventListener("visibilitychange", onHidden);
			window.removeEventListener("pagehide", sendNow);
			void flush();
		};
	}, []);

	return {
		html,
		error: error && error.pageId === page?.id ? error.message : null,
		busy: () => !!pending.current || sending.current.size > 0,
		flush,
	};
}
