import { useEffect, useState } from "preact/hooks";
import {
	ACCESS_REQUESTS_CHANGED_EVENT,
	type AccessRequestPage,
	listAccessRequestsPath,
} from "../utils/access-requests";
import { ApiError, apiFetch } from "../utils/api-client";
import { resolveWorkspaceSlug } from "../utils/workspace";

const POLL_MS = 30_000;

/**
 * Owner-only sidebar signal: a pending-access-request count linking to the
 * review tab in workspace settings. Non-owners (or workspaces with no pending
 * requests) see nothing.
 */
export default function AccessRequestsNavIndicator({ workspaceSlug }: { workspaceSlug?: string }) {
	const slug = resolveWorkspaceSlug(workspaceSlug);
	const [state, setState] = useState<{ count: number; more: boolean } | null>(null);

	useEffect(() => {
		if (!slug) {
			setState(null);
			return;
		}
		let cancelled = false;
		let stopped = false;
		let timer: number | undefined;
		const load = async () => {
			if (cancelled || stopped) return;
			try {
				const page = await apiFetch<AccessRequestPage>(listAccessRequestsPath(slug), {
					workspaceSlug: slug,
				});
				if (cancelled || stopped) return;
				setState({ count: page.items.length, more: Boolean(page.nextCursor) });
			} catch (e) {
				if (cancelled) return;
				if (e instanceof ApiError && (e.status === 403 || e.status === 404)) {
					stopped = true;
					setState(null);
				}
			}
		};
		const refresh = () => {
			if (document.visibilityState !== "hidden") void load();
		};
		void load();
		window.addEventListener(ACCESS_REQUESTS_CHANGED_EVENT, refresh);
		window.addEventListener("focus", refresh);
		document.addEventListener("visibilitychange", refresh);
		timer = window.setInterval(refresh, POLL_MS);
		return () => {
			cancelled = true;
			if (timer !== undefined) window.clearInterval(timer);
			window.removeEventListener(ACCESS_REQUESTS_CHANGED_EVENT, refresh);
			window.removeEventListener("focus", refresh);
			document.removeEventListener("visibilitychange", refresh);
		};
	}, [slug]);

	if (!slug || !state || state.count === 0) return null;
	const amount = state.more ? "100+" : String(state.count);
	const spoken = state.more ? "100 or more" : String(state.count);
	const noun = state.count === 1 && !state.more ? "request" : "requests";
	return (
		<a
			href="/settings/groups#access-requests"
			class="sidebar-link-badge"
			aria-label={`${spoken} pending access ${noun} — review`}
		>
			{amount}
		</a>
	);
}
