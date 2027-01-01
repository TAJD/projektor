import type { RefObject } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { safeDecodeURIComponent } from "../../lib/urls";
import { hydrateLinkCards } from "../../utils/link-cards";
import { renderMermaidDiagrams } from "../../utils/markdown";
import type { TocItem, WikiPageData } from "./types";

// PROJ-804: pure and exported so it's unit-testable without mounting WikiPage. Turns
// heading text into a URL-safe id and de-duplicates within one pass over the page's
// headings — repeated text (two "Overview" headings) gets `-1`, `-2`, … suffixes
// instead of two headings sharing an id (which broke the second TOC entry's link and
// its React/Preact list key). A heading whose text produces an empty slug (e.g. all
// punctuation, or a script `[^a-z0-9]` strips entirely) falls back to `section-N`
// (1-based, N = that heading's position) rather than `id=""`.
//
// Uniqueness is checked against every id handed out so far, not a per-base counter:
// ["Overview", "Overview", "Overview 1"] must not give `overview-1` twice, so a suffix
// is only taken once it's actually free. An id the author wrote (`<h2 id="install">`,
// which DOMPurify keeps) is reserved up front and left as-is — links elsewhere point
// at it — and generated ids steer around it. Only a *repeated* authored id is
// re-suffixed, since two elements can't share it either. Because kept ids are left
// alone, running this again over headings it already labelled is a no-op.
export function assignHeadingIds(
	headings: ReadonlyArray<{ text: string; id?: string | null }>
): string[] {
	const used = new Set<string>();
	const result: (string | null)[] = headings.map((h) => {
		const authored = h.id?.trim();
		if (!authored || used.has(authored)) return null;
		used.add(authored);
		return authored;
	});
	return headings.map((h, index) => {
		const kept = result[index];
		if (kept !== null) return kept;
		const slug = h.text
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-|-$/g, "");
		const base = h.id?.trim() || slug || `section-${index + 1}`;
		let candidate = base;
		for (let n = 1; used.has(candidate); n++) candidate = `${base}-${n}`;
		used.add(candidate);
		return candidate;
	});
}

const TOC_LINK_BASE_CLASS =
	"block py-[0.2rem] no-underline border-l-2 transition-[color,border-color] duration-150";

const TOC_LINK_ACTIVE_CLASS = "text-accent border-accent font-medium";

const TOC_LINK_INACTIVE_CLASS =
	"text-text-muted border-border hover:text-accent hover:border-accent";

export function TocList({
	toc,
	activeHeadingId,
	onClick,
}: {
	toc: TocItem[];
	activeHeadingId: string;
	onClick?: () => void;
}) {
	return (
		<>
			{toc.map((item) => {
				const isTocActive = activeHeadingId === item.id;
				return (
					<a
						key={item.id}
						href={`#${item.id}`}
						class={`${TOC_LINK_BASE_CLASS} ${isTocActive ? TOC_LINK_ACTIVE_CLASS : TOC_LINK_INACTIVE_CLASS}`}
						style={{ paddingLeft: `${(item.level - 1) * 0.75 + 0.5}rem` }}
						onClick={onClick}
					>
						{item.text}
					</a>
				);
			})}
		</>
	);
}

export function useTableOfContents(
	page: WikiPageData | null,
	contentRef: RefObject<HTMLDivElement>,
	renderedHtml: string,
	// PROJ-803: bumped by the content div's callback ref every time it mounts, so
	// Cancel/Verify/Move (which remount the div without page.content changing) still
	// re-run these effects against the new DOM node.
	contentMountToken: number,
	workspaceSlug: string | undefined
) {
	const [toc, setToc] = useState<TocItem[]>([]);
	const [activeHeadingId, setActiveHeadingId] = useState("");

	// PROJ-113: build ToC after content renders
	useEffect(() => {
		const container = contentRef.current;
		if (!container || !page) {
			setToc([]);
			return;
		}
		const headings = Array.from(container.querySelectorAll("h1, h2, h3")) as HTMLElement[];
		// PROJ-804: one pass over every heading on the page, so de-duplication sees them
		// all. Existing ids are passed in: authored ones (raw `<h2 id>` in the markdown)
		// are kept, and ids this already assigned to the same DOM are left unchanged.
		const ids = assignHeadingIds(
			headings.map((h) => ({ text: h.textContent ?? "", id: h.getAttribute("id") }))
		);
		headings.forEach((h, i) => {
			h.id = ids[i];
		});
		setToc(
			headings.map((h, i) => ({
				level: parseInt(h.tagName[1], 10),
				text: h.textContent ?? "",
				id: ids[i],
			}))
		);
	}, [renderedHtml, contentMountToken]);

	// Hydrate ```mermaid code blocks into rendered diagrams
	useEffect(() => {
		const container = contentRef.current;
		if (!container || !page) return;
		void renderMermaidDiagrams(container);
		void hydrateLinkCards(container, workspaceSlug);
	}, [renderedHtml, contentMountToken, workspaceSlug]);

	// PROJ-113: IntersectionObserver for active heading
	useEffect(() => {
		if (toc.length < 3) return;
		const container = contentRef.current;
		if (!container) return;
		const observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (entry.isIntersecting) {
						setActiveHeadingId(entry.target.id);
						break;
					}
				}
			},
			{ rootMargin: "-10% 0% -70% 0%", threshold: 0 }
		);
		const headings = container.querySelectorAll("h1[id], h2[id], h3[id]");
		headings.forEach((h) => {
			observer.observe(h);
		});
		return () => observer.disconnect();
	}, [toc]);

	return { toc, setToc, activeHeadingId };
}

// PROJ-802: heading ids are only assigned once the content has rendered (the effects
// above), so a link like /wiki/foo#setup used to always open at the top of the page —
// nothing ever re-checked location.hash once the target id actually existed. `toc`
// changing covers first load and in-app navigation (navigateTo/showSlug rebuild the
// page and its TOC); hashchange covers clicking a same-page #anchor (including a TOC
// link) without a full navigation; popstate covers Back/Forward.
//
// A TOC rebuild is *not* a navigation, though: Cancel edit, Verify, Move and a late tree
// load all rebuild it on the same page and hash. Re-scrolling on each of those yanked the
// reader back to the anchor and stole focus from whatever they were doing, so each
// page-slug + hash pair is handled once; only hashchange/popstate (a real navigation,
// even back to the same hash) clear that and allow another scroll.
function findInContent(container: HTMLElement, id: string): HTMLElement | null {
	// Only the rendered page body counts — an id elsewhere (the sidebar's
	// `wiki-page-tree`, the TOC nav, …) must not hijack the anchor. Matched by property
	// rather than a `#id` selector so ids needing CSS escaping still work.
	for (const el of container.querySelectorAll<HTMLElement>("[id]")) {
		if (el.id === id) return el;
	}
	return null;
}

export function useHashScroll(
	toc: readonly TocItem[],
	contentRef: RefObject<HTMLDivElement>,
	pageSlug: string | undefined
) {
	const handledRef = useRef<string | null>(null);
	const slugRef = useRef(pageSlug);
	slugRef.current = pageSlug;

	const scrollToHash = useCallback(() => {
		// PROJ-802: some call sites (and this file's own tests, see PROJ-487) swap
		// `window.location` for a partial stand-in that may not define `hash` at all.
		const raw = (window.location.hash ?? "").slice(1);
		if (!raw) return;
		const key = `${slugRef.current ?? ""}#${raw}`;
		if (handledRef.current === key) return;
		const container = contentRef.current;
		if (!container) return;
		const heading = findInContent(container, safeDecodeURIComponent(raw) ?? raw);
		// Not rendered yet (or not on this page) — leave it unhandled so the next TOC
		// build, once the target exists, can still scroll to it.
		if (!heading) return;
		handledRef.current = key;
		heading.scrollIntoView();
		// Headings aren't focusable by default — tabindex=-1 lets focus() target them
		// programmatically (screen reader users land there too) without adding them to
		// the normal Tab order.
		heading.setAttribute("tabindex", "-1");
		heading.focus({ preventScroll: true });
	}, [contentRef]);

	useEffect(() => {
		scrollToHash();
	}, [toc, scrollToHash]);

	useEffect(() => {
		function onNavigate() {
			handledRef.current = null;
			scrollToHash();
		}
		window.addEventListener("hashchange", onNavigate);
		window.addEventListener("popstate", onNavigate);
		return () => {
			window.removeEventListener("hashchange", onNavigate);
			window.removeEventListener("popstate", onNavigate);
		};
	}, [scrollToHash]);
}
