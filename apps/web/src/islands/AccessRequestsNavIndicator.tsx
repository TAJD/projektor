import { useEffect, useState } from "preact/hooks";
import {
	ACCESS_REQUESTS_CHANGED_EVENT,
	type AccessRequestCountResponse,
	accessRequestCountPath,
} from "../utils/access-requests";
import { ApiError, apiFetch } from "../utils/api-client";
import { resolveWorkspaceSlug } from "../utils/workspace";

/**
 * Owner-only sidebar signal: a cheap pending-access-request count linking to the
 * review tab in workspace settings. It refreshes on page load, focus/visibility and
 * the access-requests-changed event, and never fetches the full request list.
 * Non-owners (or workspaces with no pending requests) see nothing.
 */
export default function AccessRequestsNavIndicator({ workspaceSlug }: { workspaceSlug?: string }) {
	const slug = resolveWorkspaceSlug(workspaceSlug);
	const [count, setCount] = useState<number | null>(null);

	useEffect(() => {
		if (!slug) {
			setCount(null);
			return;
		}
		let cancelled = false;
		let stopped = false;
		const load = async () => {
			if (cancelled || stopped) return;
			try {
				const response = await apiFetch<AccessRequestCountResponse>(accessRequestCountPath(slug), {
					workspaceSlug: slug,
				});
				if (cancelled || stopped) return;
				setCount(typeof response.count === "number" ? response.count : 0);
			} catch (e) {
				if (cancelled) return;
				if (e instanceof ApiError && (e.status === 403 || e.status === 404)) {
					stopped = true;
					setCount(null);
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
		return () => {
			cancelled = true;
			window.removeEventListener(ACCESS_REQUESTS_CHANGED_EVENT, refresh);
			window.removeEventListener("focus", refresh);
			document.removeEventListener("visibilitychange", refresh);
		};
	}, [slug]);

	if (!slug || count === null || count === 0) return null;
	const amount = count > 99 ? "99+" : String(count);
	const noun = count === 1 ? "request" : "requests";
	return (
		<a
			href="/settings/groups#access-requests"
			class="sidebar-link-badge"
			aria-label={`${count} pending access ${noun} — review`}
		>
			{amount}
		</a>
	);
}
