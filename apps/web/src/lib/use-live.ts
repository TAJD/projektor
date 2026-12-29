import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { apiFetch } from "../utils/api-client";
import { PUBLIC_VIEWER_EMAIL } from "../utils/public-viewer";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { type LiveEvent, type LiveFilter, subscribeLive } from "./live";

export interface UseLiveOptions extends LiveFilter {
	workspaceSlug?: string;
	/** Skip the subscription entirely until the view knows what it is looking at. */
	enabled?: boolean;
	onEvent: (event: LiveEvent) => void;
	/** Reread authoritative state after the hub acknowledges a subscribe/reconnect. */
	onResync?: () => void;
}

/**
 * Subscribe a view to the tab's shared live connection. Handlers are kept in refs so a
 * re-render never tears down the subscription; only the filter contents matter.
 */
export function useLive(options: UseLiveOptions): void {
	const { workspaceSlug, enabled = true } = options;
	const onEventRef = useRef(options.onEvent);
	onEventRef.current = options.onEvent;
	const onResyncRef = useRef(options.onResync);
	onResyncRef.current = options.onResync;

	const projectsKey = JSON.stringify(options.projects ?? null);
	const eventTypesKey = JSON.stringify(options.eventTypes ?? null);

	useEffect(() => {
		if (!enabled) return;
		const projects = projectsKey === "null" ? undefined : (JSON.parse(projectsKey) as string[]);
		const eventTypes =
			eventTypesKey === "null" ? undefined : (JSON.parse(eventTypesKey) as string[]);
		return subscribeLive(
			{
				projects,
				eventTypes,
				onEvent: (event) => onEventRef.current(event),
				onResync: () => onResyncRef.current?.(),
			},
			resolveWorkspaceSlug(workspaceSlug)
		);
	}, [enabled, workspaceSlug, projectsKey, eventTypesKey]);
}

/**
 * Coalesce a burst of hints into one callback. A burst of comments or a batch of
 * status changes should produce one authoritative reread, not one per event.
 */
export function useLiveBurst(callback: () => void, delayMs = 80): () => void {
	const callbackRef = useRef(callback);
	callbackRef.current = callback;
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(
		() => () => {
			if (timerRef.current !== null) {
				clearTimeout(timerRef.current);
				timerRef.current = null;
			}
		},
		[]
	);

	return useCallback(() => {
		if (timerRef.current !== null) clearTimeout(timerRef.current);
		timerRef.current = setTimeout(() => {
			timerRef.current = null;
			callbackRef.current();
		}, delayMs);
	}, [delayMs]);
}

export interface LiveViewerGate {
	/** Whether the identity check has answered; live sockets stay closed until then. */
	ready: boolean;
	isPublicViewer: boolean;
}

/**
 * Identify the shared public viewer before opening a live socket. The API refuses
 * realtime upgrades for that account, so subscribing before the `/auth/me` answer would
 * open a connection only to have it rejected. The read is deduped by apiFetch when
 * another island already asked for the same path.
 */
export function useViewerGate(workspaceSlug: string | undefined): LiveViewerGate {
	const [gate, setGate] = useState<LiveViewerGate>({ ready: false, isPublicViewer: false });

	useEffect(() => {
		let cancelled = false;
		setGate({ ready: false, isPublicViewer: false });
		apiFetch<{ user?: { email?: string } }>("/auth/me", { workspaceSlug, on401: "throw" })
			.then((data) => {
				if (cancelled) return;
				setGate({ ready: true, isPublicViewer: data?.user?.email === PUBLIC_VIEWER_EMAIL });
			})
			.catch(() => {
				if (!cancelled) setGate({ ready: true, isPublicViewer: false });
			});
		return () => {
			cancelled = true;
		};
	}, [workspaceSlug]);

	return gate;
}
