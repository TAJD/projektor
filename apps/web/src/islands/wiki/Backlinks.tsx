import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { t } from "../../i18n";
import { apiFetch } from "../../utils/api-client";
import { Button } from "../ui/Button";

interface Backlink {
	pageId: string;
	slug: string;
	title: string;
	url: string;
	snippet: string | null;
}

const SHOWN = 10;

function onePerPage(links: Backlink[], ownPageId: string): Backlink[] {
	const byPage = new Map<string, Backlink>();
	for (const link of links) {
		if (link.pageId !== ownPageId && !byPage.get(link.pageId)?.snippet)
			byPage.set(link.pageId, link);
	}
	return [...byPage.values()].sort((a, b) => a.title.localeCompare(b.title));
}

/** Key by page: a new page starts empty, and a late reply for the old one has nowhere to go. */
export function Backlinks({
	workspaceSlug,
	pageId,
	pageSlug,
	onNavigate,
}: {
	workspaceSlug: string | undefined;
	pageId: string;
	pageSlug: string;
	onNavigate: (slug: string) => void;
}) {
	const [links, setLinks] = useState<Backlink[]>([]);
	const [showAll, setShowAll] = useState(false);
	const firstRevealed = useRef<HTMLAnchorElement>(null);

	useEffect(() => {
		apiFetch<Backlink[]>(`/api/wiki/${encodeURIComponent(pageSlug)}/backlinks`, { workspaceSlug })
			.then((data) => setLinks(onePerPage(data, pageId)))
			.catch(() => {});
	}, [workspaceSlug, pageId, pageSlug]);

	// The pressed button is gone.
	useLayoutEffect(() => {
		if (showAll) firstRevealed.current?.focus();
	}, [showAll]);

	if (links.length === 0) return null;
	return (
		<div class="mt-8">
			<h3 class="subsection-title mb-3 pb-2 border-b border-border">{t("wiki.linkedFrom")}</h3>
			<ul class="m-0 p-0 list-none flex flex-col gap-2">
				{(showAll ? links : links.slice(0, SHOWN)).map((link, i) => (
					<li key={link.pageId} class="[overflow-wrap:anywhere]">
						<a
							ref={i === SHOWN ? firstRevealed : undefined}
							href={link.url}
							class="flex items-center text-sm text-accent no-underline hover:underline pointer-coarse:min-h-11 max-[640px]:min-h-11"
							onClick={(e) => {
								if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
								e.preventDefault();
								onNavigate(link.slug);
							}}
						>
							{link.title}
						</a>
						{link.snippet && <p class="m-0 text-xs text-text-muted">{link.snippet}</p>}
					</li>
				))}
			</ul>
			{!showAll && links.length > SHOWN && (
				<Button variant="outline" class="mt-2 text-text-muted" onClick={() => setShowAll(true)}>
					{t("wiki.showAllLinks", { count: links.length })}
				</Button>
			)}
		</div>
	);
}
