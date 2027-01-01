import { t } from "../../i18n";
import { EmptyState } from "../ui/EmptyState";
import { Loading } from "../ui/Loading";
import { TagChips, WikiFreshnessBadge, WikiStatusPill } from "./MetadataCard";
import type { SearchResult, StalePageItem, TreeNode, WikiListItem } from "./types";

const TREE_ITEM_BASE_CLASS = [
	"block w-full text-left py-[0.375rem] px-2 rounded-sm border-none cursor-pointer text-sm",
	"bg-transparent text-text-base hover:bg-border",
].join(" ");

function TreeNodeItem({
	node,
	currentSlug,
	depth,
	onNavigate,
}: {
	node: TreeNode;
	currentSlug: string;
	depth: number;
	onNavigate: (slug: string) => void;
}) {
	const isActive = currentSlug === node.slug;
	return (
		<li>
			<button
				type="button"
				class={`${TREE_ITEM_BASE_CLASS} ${isActive ? "!bg-accent !text-on-accent font-semibold" : ""}`}
				style={{ paddingLeft: `${0.5 + depth * 1}rem` }}
				onClick={() => onNavigate(node.slug)}
				aria-current={isActive ? "page" : undefined}
			>
				{depth > 0 && <span class="text-text-muted mr-1">{"›"}</span>}
				{node.title}
			</button>
			{node.children.length > 0 && (
				<ul class="list-none m-0 p-0">
					{node.children.map((child) => (
						<TreeNodeItem
							key={child.id}
							node={child}
							currentSlug={currentSlug}
							depth={depth + 1}
							onNavigate={onNavigate}
						/>
					))}
				</ul>
			)}
		</li>
	);
}

// PROJ-486: search excerpts come back with `**match**` markers from the
// backend's FTS5 snippet() highlighting — split and render as <mark> instead
// of showing the literal asterisks.
function renderHighlightedExcerpt(excerpt: string) {
	const parts = excerpt.split(/(\*\*[^*]*\*\*)/g).filter((part) => part !== "");
	return parts.map((part, i) =>
		part.startsWith("**") && part.endsWith("**") ? (
			<mark key={i} class="bg-accent-soft text-inherit rounded-xs">
				{part.slice(2, -2)}
			</mark>
		) : (
			<span key={i}>{part}</span>
		)
	);
}

const SEARCH_RESULT_BUTTON_CLASS = [
	"block w-full text-left py-[0.375rem] px-2 rounded-sm border-none cursor-pointer text-sm",
	"bg-transparent text-text-base hover:bg-border",
].join(" ");

function SearchResultMetaLine({ r }: { r: SearchResult }) {
	const isStale = r.freshness && r.freshness.state !== "fresh";
	const show = r.type || r.status || (r.tags?.length ?? 0) > 0 || isStale;
	if (!show) return null;
	return (
		<span class="block mt-[0.15rem]">
			{r.status && <WikiStatusPill status={r.status} />}
			{isStale && r.freshness && <WikiFreshnessBadge state={r.freshness.state} />}
			<TagChips tags={r.tags} />
		</span>
	);
}

function SearchResultButton({
	r,
	onSelect,
}: {
	r: SearchResult;
	onSelect: (slug: string) => void;
}) {
	return (
		<button type="button" class={SEARCH_RESULT_BUTTON_CLASS} onClick={() => onSelect(r.slug)}>
			<span class="font-medium">{r.title}</span>
			<SearchResultMetaLine r={r} />
			{r.excerpt && (
				<span class="block text-xs text-text-muted truncate">
					{renderHighlightedExcerpt(r.excerpt)}
				</span>
			)}
		</button>
	);
}

export function SearchResultsList({
	loading,
	results,
	onSelect,
}: {
	loading: boolean;
	results: SearchResult[];
	onSelect: (slug: string) => void;
}) {
	if (loading) return <p class="text-ui text-text-muted m-0">{t("wiki.searching")}</p>;
	if (results.length === 0) return <p class="text-ui text-text-muted m-0">{t("wiki.noResults")}</p>;
	return (
		<ul class="list-none m-0 p-0">
			{results.map((r) => (
				<li key={r.id}>
					<SearchResultButton r={r} onSelect={onSelect} />
				</li>
			))}
		</ul>
	);
}

// PROJ-489 (R7): the list_stale_pages maintenance queue — a simple flat list, matching
// FilteredPagesList's styling below (no existing "maintenance queue" UI precedent to
// follow elsewhere in this codebase).
export function StalePagesList({
	loading,
	results,
	onSelect,
}: {
	loading: boolean;
	results: StalePageItem[];
	onSelect: (slug: string) => void;
}) {
	if (loading) return <Loading class="text-ui text-text-muted m-0" />;
	if (results.length === 0)
		return <p class="text-ui text-text-muted m-0">{t("wiki.nothingNeedsVerification")}</p>;
	return (
		<ul class="list-none m-0 p-0">
			{results.map((r) => (
				<li key={r.id}>
					<button type="button" class={SEARCH_RESULT_BUTTON_CLASS} onClick={() => onSelect(r.slug)}>
						<span class="font-medium">{r.title}</span>
						{r.freshness && (
							<span class="block mt-[0.15rem]">
								<WikiFreshnessBadge state={r.freshness.state} />
							</span>
						)}
					</button>
				</li>
			))}
		</ul>
	);
}

// PROJ-488: flat, non-hierarchical list shown in the sidebar when a type/status/tag
// filter is active — filtering the page *tree* (does any descendant match?) is out of
// scope for this ticket, so an active filter temporarily replaces the tree view instead
// of pruning it.
export function FilteredPagesList({
	loading,
	results,
	onSelect,
}: {
	loading: boolean;
	results: WikiListItem[];
	onSelect: (slug: string) => void;
}) {
	if (loading) return <Loading class="text-ui text-text-muted m-0" />;
	if (results.length === 0)
		return <p class="text-ui text-text-muted m-0">{t("wiki.noMatchingPages")}</p>;
	return (
		<ul class="list-none m-0 p-0">
			{results.map((r) => (
				<li key={r.id}>
					<button type="button" class={SEARCH_RESULT_BUTTON_CLASS} onClick={() => onSelect(r.slug)}>
						<span class="font-medium">{r.title}</span>
						{(r.type || r.status || (r.tags?.length ?? 0) > 0) && (
							<span class="block mt-[0.15rem]">
								{r.status && <WikiStatusPill status={r.status} />}
								<TagChips tags={r.tags} />
							</span>
						)}
					</button>
				</li>
			))}
		</ul>
	);
}

export function PageTreeList({
	loading,
	tree,
	slug,
	onNavigate,
}: {
	loading: boolean;
	tree: TreeNode[];
	slug: string;
	onNavigate: (slug: string) => void;
}) {
	if (loading) return <Loading class="text-ui text-text-muted m-0" />;
	return (
		<ul class="list-none m-0 p-0">
			{tree.map((node) => (
				<TreeNodeItem
					key={node.id}
					node={node}
					currentSlug={slug}
					depth={0}
					onNavigate={onNavigate}
				/>
			))}
			{tree.length === 0 && (
				<li>
					<EmptyState compact title={t("wiki.noPagesYet")} />
				</li>
			)}
		</ul>
	);
}
