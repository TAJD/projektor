import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { setDocumentMetaText, setDocumentTitle } from "../../i18n";
import { safeDecodeURIComponent } from "../../lib/urls";
import { apiFetch } from "../../utils/api-client";
import { getBrandName } from "../../utils/brand";
import {
	renderMdWithWikilinks,
	stripFrontmatter,
	stripLeadingTitle,
	type WikiPageLink,
} from "../../utils/markdown";
import type { WikiPageData, WikiRevision } from "./types";

// PROJ-487: /wiki/:slug is now the canonical path. `slugProp` covers the astro
// dynamic route (dev server); `view.astro` (the production pretty-URL shell served
// via the Worker fallback, see apps/api/src/index.ts) has no such param, so this
// also falls back to parsing the slug straight out of the path, matching the
// convention IssueDetail already uses for /projects/:key/issues/:n/*.
export function slugFromPathname(pathname: string): string {
	const match = /^\/wiki\/([^/]+)\/?$/.exec(pathname);
	if (!match) return "";
	const decoded = safeDecodeURIComponent(match[1]);
	return decoded ?? "";
}

export function useWikiUrlState(slugProp: string | undefined) {
	const [slug, setSlug] = useState(slugProp ?? "");

	useEffect(() => {
		if (!slugProp) {
			const params = new URLSearchParams(window.location.search);
			// ?slug= is the legacy PROJ-307 query form. Kept as a fallback (not just for
			// the redirect below) so an old bookmark/link still resolves even if the
			// redirect effect hasn't run yet.
			setSlug(params.get("slug") || slugFromPathname(window.location.pathname));
		}
	}, [slugProp]);

	return { slug, setSlug };
}

// PROJ-795: navigateTo pushes history entries, so Back/Forward must switch the page too
// (the slug used to be read only on mount — the URL changed but the old page stayed).
export function usePopstateNavigation(showSlug: (s: string) => void) {
	const showSlugRef = useRef(showSlug);
	showSlugRef.current = showSlug;
	useEffect(() => {
		const onPopState = () => {
			const params = new URLSearchParams(window.location.search);
			showSlugRef.current(params.get("slug") || slugFromPathname(window.location.pathname));
		};
		window.addEventListener("popstate", onPopState);
		return () => window.removeEventListener("popstate", onPopState);
	}, []);
}

// PROJ-487: /wiki?slug=X (and stale slugs that PROJ-483 redirects) get sent to the
// canonical /wiki/:slug path client-side — this build is static output (no per-request
// server rendering, see AGENTS.md's release-artifact constraint), so a real HTTP 301
// isn't available here; this is the closest equivalent. `fetchedSlug` is the page's
// *current* slug from the API response, so a rename redirects straight to the new
// canonical path instead of chaining through the old one.
export function useLegacyQuerySlugRedirect(fetchedSlug: string | undefined, requestedSlug: string) {
	useEffect(() => {
		if (!fetchedSlug) return;
		const params = new URLSearchParams(window.location.search);
		const hasLegacyQuery = params.has("slug");
		const onCanonicalPath = window.location.pathname === `/wiki/${encodeURIComponent(fetchedSlug)}`;
		if ((hasLegacyQuery || fetchedSlug !== requestedSlug) && !onCanonicalPath) {
			window.location.replace(`/wiki/${encodeURIComponent(fetchedSlug)}`);
		}
	}, [fetchedSlug, requestedSlug]);
}

function takeSsrHandoff(requested: string, workspaceSlug: string | undefined): WikiPageData | null {
	const el = document.getElementById("wiki-ssr-handoff");
	if (!el) return null;
	el.remove();
	try {
		const handoff = JSON.parse(el.textContent ?? "") as {
			requested?: string;
			workspaceSlug?: string;
			page?: WikiPageData;
		};
		const expectedWorkspace = workspaceSlug ?? window.location.hostname.split(".")[0];
		if (handoff.requested !== requested || handoff.workspaceSlug !== expectedWorkspace) return null;
		return handoff.page ?? null;
	} catch {
		return null;
	}
}

export function useWikiPageData(workspaceSlug: string | undefined, slug: string) {
	const [page, setPage] = useState<WikiPageData | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [revisions, setRevisions] = useState<WikiRevision[]>([]);
	// PROJ-507: whether `revisions` reflects a completed fetch for this page. An empty
	// list means two very different things to the optimistic lock — "this page has never
	// been revised" (baseRevisionId: null) vs "we don't know yet" — and conflating them
	// makes a legitimate save look like a conflict.
	const [revisionsLoaded, setRevisionsLoaded] = useState(false);
	const [showHistory, setShowHistory] = useState(false);
	const contentRef = useRef<HTMLDivElement>(null);
	// PROJ-803: the content div only mounts when `!editing` (PageArticle), so Cancel
	// edit / Verify / Move — anything that flips `editing` or otherwise remounts that
	// div without page.content changing — used to leave the TOC pointing at detached
	// nodes and mermaid blocks unrendered, because the post-render effects keyed only
	// on content. A callback ref bumps this token on every mount so those effects can
	// key on "the DOM actually changed" instead, composing with PROJ-860's HTML memo
	// (effects now depend on [renderedHtml, contentMountToken] — either changing means
	// there's new DOM to process).
	//
	// Why a counter and not the node itself in state: Preact recycles the same <div>
	// across Edit → Cancel (it morphs the article div into MarkdownEditor's root and
	// back, resetting innerHTML on the way), so the ref is called again with the
	// *identical* node and a [node] dependency would never change — the original bug. It
	// can also deliver the old mount's `null` after the new node. A bump on every non-null
	// call survives both. The cost is one extra run of these effects on first mount (the
	// bump lands in the commit after the HTML does).
	const [contentMountToken, setContentMountToken] = useState(0);
	const setContentRef = useCallback((node: HTMLDivElement | null) => {
		contentRef.current = node;
		if (node) setContentMountToken((t) => t + 1);
	}, []);

	// PROJ-801: every fetch takes a ticket, and only the latest ticket's response is
	// applied. Clicking A then B used to let A's slower response land last — showing A
	// under B's URL (and tripping the canonical-slug redirect to /wiki/A), or pairing
	// B's page with A's revisions so the next save sent the wrong baseRevisionId (409).
	const pageRequestRef = useRef(0);
	const revisionsRequestRef = useRef(0);

	const fetchPage = useCallback(
		async (s: string) => {
			if (!s) return;
			const ticket = ++pageRequestRef.current;
			const isCurrent = () => ticket === pageRequestRef.current;
			const handoff = takeSsrHandoff(s, workspaceSlug);
			if (handoff) {
				setPage(handoff);
				setError(null);
				setLoading(false);
				return;
			}
			setLoading(true);
			setError(null);
			try {
				const data = await apiFetch<WikiPageData>(`/api/wiki/${encodeURIComponent(s)}`, {
					workspaceSlug,
				});
				if (isCurrent()) setPage(data);
			} catch (e) {
				if (isCurrent()) setError(String(e));
			} finally {
				if (isCurrent()) setLoading(false);
			}
		},
		[workspaceSlug]
	);

	const fetchRevisions = useCallback(
		async (s: string) => {
			const ticket = ++revisionsRequestRef.current;
			try {
				const data = await apiFetch<WikiRevision[]>(
					`/api/wiki/${encodeURIComponent(s)}/revisions`,
					{
						workspaceSlug,
					}
				);
				if (ticket !== revisionsRequestRef.current) return;
				setRevisions(Array.isArray(data) ? data : []);
				setRevisionsLoaded(true);
			} catch {
				// non-fatal
			}
		},
		[workspaceSlug]
	);

	// Revisions belong to the page the `slug` prop points at, so they're reset when it
	// changes — not on every fetchPage(), which also runs as a same-page refresh (after
	// a save or a move) and would leave the list empty until something refetched it.
	useEffect(() => {
		setRevisions([]);
		setRevisionsLoaded(false);
		setShowHistory(false);
		if (slug) {
			fetchPage(slug);
			fetchRevisions(slug);
		}
	}, [slug, fetchPage, fetchRevisions]);

	return {
		page,
		setPage,
		loading,
		error,
		setError,
		revisions,
		revisionsLoaded,
		fetchRevisions,
		showHistory,
		setShowHistory,
		contentRef,
		setContentRef,
		contentMountToken,
		fetchPage,
	};
}

function excerptOf(content: string, maxLength = 200): string {
	// PROJ-488: never let a page's frontmatter YAML become its og:description.
	const plain = stripFrontmatter(content)
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/[#*_>`[\]()!-]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	return plain.length > maxLength ? `${plain.slice(0, maxLength).trimEnd()}…` : plain;
}

// PROJ-487: the static build (see AGENTS.md) can't render per-page <title>/OG tags
// on the server — there's no per-request render step to do it in — so this updates
// them client-side once the page has loaded, the closest approximation available.
export function useWikiPageMeta(page: WikiPageData | null) {
	useEffect(() => {
		if (!page) return;
		setDocumentTitle("pages.wikiTitle", { title: page.title, brand: getBrandName() });
		setDocumentMetaText("og:title", page.title);
		setDocumentMetaText("og:description", excerptOf(page.content));
		setDocumentMetaText(
			"og:url",
			`${window.location.origin}/wiki/${encodeURIComponent(page.slug)}`
		);
	}, [page]);
}

// PROJ-860: takes the already-memoised rendered HTML string, not `page`, so these
// post-render effects re-run exactly when the DOM they inspect actually changed —
// not on every WikiPage re-render.
// PROJ-860: marked + wikilink resolution + DOMPurify is the single most expensive
// thing WikiPage does (561 ms self time on a 187 KB page) — it used to run inline in
// JSX on *every* render, including unrelated ones (a sidebar search keystroke, a
// filter change, activeHeadingId ticking from the scroll observer). `wikiPages` must
// itself be a stable array identity (see the `useMemo` around `Object.values(pageMap)`
// in useWikiPageState) or this memo would recompute just as often as before.
//
// Keyed on the title map's *contents*, not the array's identity: every fetchTree()
// (after a save, a move, a create, or an empty tree landing after the page) builds a
// new array, and re-parsing an unchanged body for an unchanged title map is exactly the
// waste this exists to avoid. A real change to any title or slug still re-renders.
export function useRenderedPageHtml(
	content: string | undefined,
	wikiPages: ReadonlyArray<{ title: string; slug: string }>,
	title?: string,
	links?: readonly WikiPageLink[]
): string {
	const titleMapKey = useMemo(
		() =>
			wikiPages
				.map((p) => `${p.title.toLowerCase()}\u0000${p.slug}`)
				.sort()
				.join("\u0001"),
		[wikiPages]
	);
	const pagesRef = useRef(wikiPages);
	pagesRef.current = wikiPages;
	const linksKey = JSON.stringify(links?.map((l) => [l.text, l.slug]));
	const linksRef = useRef(links);
	linksRef.current = links;
	// titleMapKey stands in for wikiPages as the dependency (see above); the ref only
	// carries the matching array into the parse.
	return useMemo(() => {
		if (content === undefined) return "";
		return renderMdWithWikilinks(
			stripLeadingTitle(stripFrontmatter(content), title),
			pagesRef.current,
			linksRef.current
		);
	}, [content, titleMapKey, linksKey, title]);
}
