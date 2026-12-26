import { Fragment, type RefObject } from "preact";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import {
	formatNumber,
	messageRef,
	renderUiError,
	setDocumentMetaText,
	setDocumentTitle,
	t,
	type UiError,
} from "../i18n";
import { formatDate, formatDateTime } from "../lib/date";
import {
	ensureProjectResolved,
	resolvedProjectId,
	useProjectPickerRedirect,
	useRecordProjectView,
} from "../lib/project-context";
import { slugify } from "../lib/slugify";
import { safeDecodeURIComponent } from "../lib/urls";
import { useAccessGate } from "../utils/access-gate";
import { ApiError, apiFetch, PROJECTS_PATH, undeleteWikiPage } from "../utils/api-client";
import { getBrandName } from "../utils/brand";
import { formatUnixDate } from "../utils/date-input";
import { hydrateLinkCards } from "../utils/link-cards";
import { compareLocale } from "../utils/locale-text";
import {
	renderMdWithWikilinks,
	renderMermaidDiagrams,
	stripFrontmatter,
	stripLeadingTitle,
} from "../utils/markdown";
import { usePublicViewer } from "../utils/public-viewer";
import { readUrlProjectId } from "../utils/resolve-project-id";
import { resolveWorkspaceSlug } from "../utils/workspace";
import AccessPending from "./AccessPending";
import type { ProjectLookup as ProjectOption } from "./board-utils";
import { formatBytes } from "./issue-detail-helpers";
import MarkdownEditor from "./LazyMarkdownEditor";
import { PublicShareLink } from "./PublicShareLink";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { ButtonRow } from "./ui/ButtonRow";
import { CopyButton } from "./ui/CopyButton";
import { EmptyState } from "./ui/EmptyState";
import { Field } from "./ui/Field";
import { FormError } from "./ui/FormError";
import { Input } from "./ui/Input";
import { Bars3Icon, ChevronRightIcon, PlusIcon, XMarkIcon } from "./ui/icons";
import { Loading } from "./ui/Loading";
import { PageHeader } from "./ui/PageHeader";
import { Popover } from "./ui/Popover";
import Select, { type SelectOption } from "./ui/Select";
import { useConfirm } from "./ui/useConfirm";

/** Matches Base.astro's mobile `@media (max-width: 640px)` breakpoint. */
const WIKI_MOBILE_QUERY = "(max-width: 640px)";

// PROJ-664: reactive (unlike Select.tsx's imperative isMobileMenu() check) since
// the wiki reader switches whole sections of the layout on crossing the
// breakpoint, not just a menu opened on demand.
function useIsMobileViewport(): boolean {
	const [isMobile, setIsMobile] = useState(false);
	useEffect(() => {
		const mq = window.matchMedia(WIKI_MOBILE_QUERY);
		setIsMobile(mq.matches);
		const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
		mq.addEventListener("change", onChange);
		return () => mq.removeEventListener("change", onChange);
	}, []);
	return isMobile;
}

// PROJ-491 (R9): the create-form's template picker draws from list_wiki_templates.
interface TemplateOption {
	id: string;
	slug: string;
	title: string;
}

// PROJ-489 (R7): computed/derived at read time, never stored — null when the page has
// no verify_interval/status frontmatter signal at all.
interface WikiFreshness {
	state: "fresh" | "stale" | "unverified";
	staleSince: number | null;
}

interface SearchResult {
	id: string;
	slug: string;
	title: string;
	project_id: string | null;
	excerpt: string | null;
	// PROJ-488 (R6): denormalized frontmatter metadata, surfaced as chips in search results.
	type: string | null;
	status: string | null;
	tags: string[];
	// PROJ-489 (R7): search demotes stale/deprecated results — surfaced here so the UI
	// can show why a result ranks low.
	freshness: WikiFreshness | null;
}

export interface WikiPageData {
	id: string;
	slug: string;
	title: string;
	content: string;
	// PROJ-809: revision pointer for exactly this content (undefined from older servers).
	revisionId?: string | null;
	parent_id: string | null;
	project_id?: string | null;
	updated_at: number;
	// PROJ-488 (R6): optional YAML frontmatter, denormalized on the API side.
	type: string | null;
	tags: string[];
	status: string | null;
	verified_at: number | null;
	verified_by: string | null;
	owners: string[];
	verify_interval: number | null;
	// PROJ-489 (R7): computed freshness, surfaced in the page header.
	freshness: WikiFreshness | null;
}

// PROJ-489 (R7): the list_stale_pages maintenance queue shape.
interface StalePageItem {
	id: string;
	slug: string;
	title: string;
	freshness: WikiFreshness | null;
}

// PROJ-488: shape returned by GET /api/wiki (listWikiPages) — used for the sidebar's
// type/status/tags filtered browse view (WikiSidebar's flat list, distinct from the
// hierarchical tree shown when no filter is active).
interface WikiListItem {
	id: string;
	slug: string;
	title: string;
	type: string | null;
	status: string | null;
	tags: string[];
}

const WIKI_TYPE_FILTER_OPTIONS: SelectOption[] = [
	{
		value: "",
		get label() {
			return t("wiki.typeFilter.all");
		},
	},
	{
		value: "runbook",
		get label() {
			return t("wiki.typeFilter.runbook");
		},
	},
	{
		value: "adr",
		get label() {
			return t("wiki.typeFilter.adr");
		},
	},
	{
		value: "spec",
		get label() {
			return t("wiki.typeFilter.spec");
		},
	},
	{
		value: "note",
		get label() {
			return t("wiki.typeFilter.note");
		},
	},
];

const WIKI_WELL_KNOWN_TYPES = new Set(WIKI_TYPE_FILTER_OPTIONS.map((o) => o.value).filter(Boolean));

// PROJ-514: frontmatter `type` is freeform (PROJ-513) — merge in any other distinct
// types actually present in the workspace so pages using e.g. `type: whitepaper` stay
// discoverable, without losing the well-known values' friendly labels/ordering. Dedupe
// case-insensitively (frontmatter `type` is never case-normalized) so e.g. `Runbook`
// doesn't produce a second, visually-indistinguishable entry alongside the well-known
// lowercase `runbook`.
function buildTypeFilterOptions(discoveredTypes: readonly string[]): SelectOption[] {
	const seen = new Set(Array.from(WIKI_WELL_KNOWN_TYPES).map((t) => t.toLowerCase()));
	const extras: string[] = [];
	for (const t of discoveredTypes) {
		if (!t) continue;
		const key = t.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		extras.push(t);
	}
	extras.sort((a, b) => compareLocale(a, b));
	return [...WIKI_TYPE_FILTER_OPTIONS, ...extras.map((t) => ({ value: t, label: t }))];
}

const WIKI_STATUS_FILTER_OPTIONS: SelectOption[] = [
	{
		value: "",
		get label() {
			return t("wiki.statusFilter.all");
		},
	},
	{
		value: "draft",
		get label() {
			return t("wiki.statusFilter.draft");
		},
	},
	{
		value: "current",
		get label() {
			return t("wiki.statusFilter.current");
		},
	},
	{
		value: "stale",
		get label() {
			return t("wiki.statusFilter.stale");
		},
	},
	{
		value: "deprecated",
		get label() {
			return t("wiki.statusFilter.deprecated");
		},
	},
];

const WIKI_STATUS_PILL_STYLE: Record<string, { bg: string; color: string }> = {
	draft: { bg: "var(--priority-low-bg)", color: "var(--priority-low-text)" },
	current: { bg: "var(--status-done-bg)", color: "var(--status-done)" },
	stale: { bg: "var(--priority-high-bg)", color: "var(--priority-high-text)" },
	deprecated: { bg: "var(--danger-bg)", color: "var(--danger-text)" },
};

function WikiStatusPill({ status }: { status: string }) {
	const style = WIKI_STATUS_PILL_STYLE[status] ?? {
		bg: "var(--priority-low-bg)",
		color: "var(--priority-low-text)",
	};
	return (
		<Badge
			class="badge-pill font-semibold uppercase tracking-wide"
			style={{ background: style.bg, color: style.color }}
		>
			{status}
		</Badge>
	);
}

// PROJ-489 (R7): "fresh" renders nothing — only stale/unverified pages need a visual
// nudge; a page with no freshness signal at all (`null`) also renders nothing (handled
// by the caller, not this component).
const WIKI_FRESHNESS_BADGE_STYLE: Record<string, { bg: string; color: string; label: string }> = {
	stale: {
		bg: "var(--priority-high-bg)",
		color: "var(--priority-high-text)",
		get label() {
			return t("wiki.freshness.stale");
		},
	},
	unverified: {
		bg: "var(--priority-low-bg)",
		color: "var(--priority-low-text)",
		get label() {
			return t("wiki.freshness.unverified");
		},
	},
};

function WikiFreshnessBadge({ state }: { state: WikiFreshness["state"] }) {
	const style = WIKI_FRESHNESS_BADGE_STYLE[state];
	if (!style) return null;
	return (
		<Badge
			class="badge-pill font-semibold uppercase tracking-wide"
			style={{ background: style.bg, color: style.color }}
		>
			{style.label}
		</Badge>
	);
}

const WIKI_TAG_CHIP_CLASS = "mr-1 mb-1 badge-pill bg-bg border border-border text-text-base";

function TagChips({ tags }: { tags: string[] | undefined | null }) {
	if (!Array.isArray(tags) || tags.length === 0) return null;
	return (
		<span class="inline-flex flex-wrap align-middle">
			{tags.map((t) => (
				<Badge key={t} class={WIKI_TAG_CHIP_CLASS}>
					{t}
				</Badge>
			))}
		</span>
	);
}

// PROJ-488: header card summarizing a page's frontmatter metadata (type/status/tags/
// owners/verification). Omitted entirely for a page with no frontmatter at all, so
// pages predating this feature (or that simply don't use it) render exactly as before.
//
// PROJ-489 (R7): the Verify button/freshness badge only render when the page has opted
// into verification tracking (a verify_interval or a status set) — a page with neither
// has freshness: null and nothing meaningful to verify against.
function WikiMetadataBadges({ page }: { page: WikiPageData }) {
	return (
		<>
			{page.type && (
				<span
					class={
						"inline-flex items-center px-2 py-[0.1rem] rounded-full text-xs font-semibold " +
						"uppercase tracking-wide bg-bg border border-border text-text-muted"
					}
				>
					{page.type}
				</span>
			)}
			{page.status && <WikiStatusPill status={page.status} />}
			{page.freshness && page.freshness.state !== "fresh" && (
				<WikiFreshnessBadge state={page.freshness.state} />
			)}
			<TagChips tags={page.tags} />
			{page.owners.length > 0 && (
				<span>{t("wiki.owners", { owners: page.owners.join(", ") })}</span>
			)}
			{page.verified_at && (
				<span>
					{page.verified_by
						? t("wiki.verifiedBy", {
								date: formatDate(page.verified_at),
								name: page.verified_by,
							})
						: t("wiki.verified", { date: formatDate(page.verified_at) })}
				</span>
			)}
		</>
	);
}

function WikiVerifyControls({
	hasVerificationSignal,
	onVerify,
	verifying,
	verifyError,
	isPublicViewer,
}: {
	hasVerificationSignal: boolean;
	onVerify: () => void;
	verifying: boolean;
	verifyError: UiError | null;
	isPublicViewer: boolean;
}) {
	return (
		<>
			{hasVerificationSignal && !isPublicViewer && (
				<Button variant="outline" size="sm" onClick={onVerify} disabled={verifying}>
					{verifying ? t("wiki.verifying") : t("wiki.verify")}
				</Button>
			)}
			{verifyError && <FormError as="span">{renderUiError(verifyError)}</FormError>}
		</>
	);
}

function WikiMetadataCard({
	page,
	onVerify,
	verifying,
	verifyError,
	isPublicViewer,
}: {
	page: WikiPageData;
	onVerify: () => void;
	verifying: boolean;
	verifyError: UiError | null;
	isPublicViewer: boolean;
}) {
	const hasMetadata =
		Boolean(page.type) ||
		Boolean(page.status) ||
		page.tags.length > 0 ||
		page.owners.length > 0 ||
		Boolean(page.verified_at);
	const hasVerificationSignal = Boolean(page.verify_interval) || Boolean(page.status);
	if (!hasMetadata && !hasVerificationSignal) return null;

	return (
		<div
			class={
				"flex flex-wrap items-center gap-2 mb-4 p-3 border border-border rounded-lg " +
				"bg-surface text-ui text-text-muted"
			}
		>
			<WikiMetadataBadges page={page} />
			<WikiVerifyControls
				hasVerificationSignal={hasVerificationSignal}
				onVerify={onVerify}
				verifying={verifying}
				verifyError={verifyError}
				isPublicViewer={isPublicViewer}
			/>
		</div>
	);
}

interface TreeNode {
	id: string;
	slug: string;
	title: string;
	type: string | null;
	children: TreeNode[];
}

interface FlatEntry {
	id: string;
	slug: string;
	title: string;
	parentId: string | null;
}

interface TocItem {
	level: number;
	text: string;
	id: string;
}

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

interface WikiRevision {
	id: string;
	author_id: string | null;
	author_name: string | null;
	created_at: number;
	summary: string | null;
}

// PROJ-807: state for the "page moved to trash" toast shown after a delete, with an
// Undo action wired to the existing trash-undelete endpoint.
interface UndoToast {
	message: string;
	/** The undo itself. Only a rejection here is reported as "Undo failed". */
	undo: () => Promise<string>;
	/**
	 * Best-effort follow-up once `undo` has succeeded (refresh the tree, go back to the
	 * page), given what `undo` resolved to. Its failures are swallowed: the page is
	 * already restored, so "Undo failed" would be false.
	 */
	afterUndo?: (result: string) => void | Promise<void>;
}

interface Attachment {
	id: string;
	filename: string;
	contentType: string;
	size: number;
	createdAt: number;
}

interface Props {
	workspaceSlug?: string;
	projectId?: string;
	slug?: string;
}

// PROJ-495 (R13): shape of a saved server-side draft (services/wiki-drafts.ts#getWikiDraft).
export interface ServerDraft {
	title: string;
	content: string;
	baseRevisionId: string | null;
	updatedAt: number;
	// PROJ-797 (client-only): the page was saved by someone since this draft started.
	pageChangedSince?: boolean;
}

// PROJ-514: walks the tree already fetched by useWikiTree to discover distinct `type`
// values for the sidebar filter dropdown, instead of issuing a second unfiltered fetch.
function collectTreeTypes(nodes: readonly TreeNode[]): string[] {
	const types: string[] = [];
	for (const node of nodes) {
		if (node.type) types.push(node.type);
		types.push(...collectTreeTypes(node.children));
	}
	return types;
}

function flattenTree(
	nodes: readonly TreeNode[],
	parentId: string | null = null
): Record<string, FlatEntry> {
	const map: Record<string, FlatEntry> = {};
	for (const node of nodes) {
		map[node.id] = { id: node.id, slug: node.slug, title: node.title, parentId };
		const childMap = flattenTree(node.children, node.id);
		for (const [k, v] of Object.entries(childMap)) map[k] = v;
	}
	return map;
}

function getBreadcrumbs(pageId: string, map: Record<string, FlatEntry>): FlatEntry[] {
	const crumbs: FlatEntry[] = [];
	let cur: FlatEntry | undefined = map[pageId];
	const seen = new Set<string>();
	while (cur && !seen.has(cur.id)) {
		seen.add(cur.id);
		crumbs.unshift(cur);
		cur = cur.parentId ? map[cur.parentId] : undefined;
	}
	return crumbs;
}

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

function SearchResultsList({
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
function StalePagesList({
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
function FilteredPagesList({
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

function PageTreeList({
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

// Switching the wiki's project is a full navigation, not an in-place swap.
function useProjects(workspaceSlug: string | undefined) {
	const [projects, setProjects] = useState<ProjectOption[]>([]);

	useEffect(() => {
		apiFetch<ProjectOption[]>(PROJECTS_PATH, { workspaceSlug })
			.then((list) => setProjects(Array.isArray(list) ? list : []))
			.catch(() => {});
	}, [workspaceSlug]);

	return projects;
}

// PROJ-491 (R9): fetched once for the create-form's template picker.
function useWikiTemplates(workspaceSlug: string | undefined, enabled: boolean, projectId: string) {
	const [templates, setTemplates] = useState<TemplateOption[]>([]);

	useEffect(() => {
		if (!enabled || !projectId) return;
		apiFetch<TemplateOption[]>(`/api/wiki/templates?${wikiScopeParams(projectId)}`, {
			workspaceSlug,
		})
			.then((list) => setTemplates(Array.isArray(list) ? list : []))
			.catch(() => {});
	}, [workspaceSlug, enabled, projectId]);

	return templates;
}

function ScopeControl({
	workspaceSlug,
	projectId,
}: {
	workspaceSlug: string | undefined;
	projectId: string;
}) {
	const projects = useProjects(workspaceSlug);
	const options: SelectOption[] = projects.map((p) => ({
		value: p.id,
		label: `${p.key} — ${p.name}`,
	}));

	return (
		<div class="mb-3">
			<p class="m-0 mb-1 text-xs text-text-muted">{t("wiki.scope")}</p>
			<Select
				value={projectId}
				options={options}
				ariaLabel={t("wiki.projectScope")}
				onChange={(value) => {
					window.location.href = `/wiki?projectId=${encodeURIComponent(value)}`;
				}}
			/>
		</div>
	);
}

// PROJ-488: type/status dropdowns + a comma-separated tags text filter, shared between
// the sidebar's filtered browse view and (via useWikiSearch) text search.
function WikiFilterBar({
	filterType,
	onFilterTypeChange,
	typeOptions,
	filterStatus,
	onFilterStatusChange,
	filterTags,
	onFilterTagsChange,
}: {
	filterType: string;
	onFilterTypeChange: (v: string) => void;
	typeOptions: SelectOption[];
	filterStatus: string;
	onFilterStatusChange: (v: string) => void;
	filterTags: string;
	onFilterTagsChange: (v: string) => void;
}) {
	// Folded by default so the page tree — what you came for — sits near the top;
	// opens itself whenever a filter is active so a narrowed list is never a mystery.
	const activeCount = [filterType, filterStatus, filterTags.trim()].filter(Boolean).length;
	return (
		<details class="wiki-filters mb-3 group" open={activeCount > 0}>
			<summary class="cursor-pointer select-none text-ui text-text-muted py-1 list-none flex items-center gap-1.5">
				<span aria-hidden="true" class="inline-flex transition-transform group-open:rotate-90">
					<ChevronRightIcon className="h-4 w-4" aria-hidden="true" />
				</span>
				{t("common.filters")}
				{activeCount > 0 && (
					<Badge class="ml-1 badge-pill bg-accent text-on-accent">
						{formatNumber(activeCount)}
					</Badge>
				)}
			</summary>
			<div class="mt-1.5 flex flex-col gap-1.5">
				<Select
					value={filterType}
					options={typeOptions}
					ariaLabel={t("wiki.filterByType")}
					onChange={onFilterTypeChange}
				/>
				<Select
					value={filterStatus}
					options={WIKI_STATUS_FILTER_OPTIONS}
					ariaLabel={t("wiki.filterByStatus")}
					onChange={onFilterStatusChange}
				/>
				<Input
					type="text"
					value={filterTags}
					onInput={(e) => onFilterTagsChange((e.target as HTMLInputElement).value)}
					placeholder={t("wiki.filterByTagsPlaceholder")}
					class="w-full"
					aria-label={t("wiki.filterByTags")}
				/>
			</div>
		</details>
	);
}

function WikiSidebar({
	workspaceSlug,
	projectId,
	searchQuery,
	onSearchQueryChange,
	searchResults,
	searchLoading,
	treeLoading,
	pageTree,
	slug,
	onNavigate,
	onCreate,
	filterType,
	onFilterTypeChange,
	typeOptions,
	filterStatus,
	onFilterStatusChange,
	filterTags,
	onFilterTagsChange,
	hasActiveFilters,
	filteredResults,
	filteredLoading,
	staleOpen,
	onToggleStale,
	stalePages,
	staleLoading,
	drawerOpen,
	isMobile,
	sidebarRef,
}: {
	workspaceSlug: string | undefined;
	projectId: string;
	searchQuery: string;
	onSearchQueryChange: (value: string) => void;
	searchResults: SearchResult[];
	searchLoading: boolean;
	treeLoading: boolean;
	pageTree: TreeNode[];
	slug: string;
	onNavigate: (slug: string) => void;
	onCreate: () => void;
	filterType: string;
	onFilterTypeChange: (v: string) => void;
	typeOptions: SelectOption[];
	filterStatus: string;
	onFilterStatusChange: (v: string) => void;
	filterTags: string;
	onFilterTagsChange: (v: string) => void;
	hasActiveFilters: boolean;
	filteredResults: WikiListItem[];
	filteredLoading: boolean;
	staleOpen: boolean;
	onToggleStale: (open: boolean) => void;
	stalePages: StalePageItem[];
	staleLoading: boolean;
	// PROJ-664: below 640px this aside becomes an off-canvas drawer (see
	// WikiPageShell) instead of stacking full-width in flow above the article.
	drawerOpen: boolean;
	// PROJ-806: whether the drawer is acting as a drawer at all (mobile viewport) — on
	// desktop the sidebar is always in normal flow and must never be inert, even though
	// `drawerOpen` itself stays false there (it's only ever opened via the mobile trigger).
	isMobile: boolean;
	sidebarRef: RefObject<HTMLElement>;
}) {
	const asideClass = [
		"w-[240px] shrink-0 bg-surface border-r border-border p-4 overflow-y-auto",
		"wiki-sidebar",
		drawerOpen ? "wiki-sidebar-open" : "",
	].join(" ");
	const isPublicViewer = usePublicViewer(workspaceSlug);
	return (
		<aside
			id="wiki-page-tree"
			class={asideClass}
			aria-label={t("wiki.pagesSidebar")}
			ref={sidebarRef}
			inert={isMobile && !drawerOpen}
		>
			<ScopeControl workspaceSlug={workspaceSlug} projectId={projectId} />
			{!isPublicViewer && (
				<Button variant="primary" onClick={onCreate} class="w-full mb-4">
					<PlusIcon className="h-4 w-4" aria-hidden="true" /> {t("wiki.newPage")}
				</Button>
			)}
			<Input
				type="search"
				value={searchQuery}
				onInput={(e) => onSearchQueryChange((e.target as HTMLInputElement).value)}
				placeholder={t("wiki.searchPlaceholder")}
				class="w-full mb-3"
				aria-label={t("wiki.searchLabel")}
			/>
			<WikiFilterBar
				filterType={filterType}
				onFilterTypeChange={onFilterTypeChange}
				typeOptions={typeOptions}
				filterStatus={filterStatus}
				onFilterStatusChange={onFilterStatusChange}
				filterTags={filterTags}
				onFilterTagsChange={onFilterTagsChange}
			/>
			{searchQuery.trim() ? (
				<SearchResultsList
					loading={searchLoading}
					results={searchResults}
					onSelect={(s) => {
						onSearchQueryChange("");
						onNavigate(s);
					}}
				/>
			) : hasActiveFilters ? (
				<FilteredPagesList
					loading={filteredLoading}
					results={filteredResults}
					onSelect={onNavigate}
				/>
			) : (
				<PageTreeList loading={treeLoading} tree={pageTree} slug={slug} onNavigate={onNavigate} />
			)}
			<details
				class="mt-3 pt-3 border-t border-border"
				open={staleOpen}
				// biome-ignore lint/suspicious/noExplicitAny: Preact's JSX types don't declare onToggle on <details>
				onToggle={((e: any) => onToggleStale(e.currentTarget.open)) as any}
			>
				<summary class="cursor-pointer text-ui text-text-muted select-none py-1">
					{t("wiki.needsVerification")}
				</summary>
				<div class="pt-2">
					<StalePagesList loading={staleLoading} results={stalePages} onSelect={onNavigate} />
				</div>
			</details>
		</aside>
	);
}

function CreatePageForm({
	parentTitle,
	title,
	slug,
	content,
	error,
	saving,
	templates,
	templateSlug,
	onTitleChange,
	onSlugChange,
	onContentChange,
	onTemplateChange,
	onSubmit,
	onCancel,
}: {
	parentTitle: string | null;
	title: string;
	slug: string;
	content: string;
	error: UiError | null;
	saving: boolean;
	templates: TemplateOption[];
	templateSlug: string;
	onTitleChange: (value: string) => void;
	onSlugChange: (value: string) => void;
	onContentChange: (value: string) => void;
	onTemplateChange: (value: string) => void;
	onSubmit: () => void;
	onCancel: () => void;
}) {
	const templateOptions: SelectOption[] = [
		{ value: "", label: t("wiki.noTemplate") },
		...templates.map((template) => ({ value: template.slug, label: template.title })),
	];
	const selectedTemplate = templates.find((template) => template.slug === templateSlug) ?? null;

	return (
		<div>
			<h2 class="section-title mb-6">
				{parentTitle ? t("wiki.newChildPage", { parent: parentTitle }) : t("wiki.newPage")}
			</h2>
			{error && <FormError class="mb-3">{renderUiError(error)}</FormError>}
			<Field label={t("wiki.field.title")} htmlFor="create-title" required class="mb-4">
				<Input
					id="create-title"
					type="text"
					value={title}
					onInput={(e) => onTitleChange((e.target as HTMLInputElement).value)}
					placeholder={t("wiki.pageTitle")}
					class="w-full text-base"
				/>
			</Field>
			<Field label={t("wiki.field.slug")} htmlFor="create-slug" class="mb-4">
				<Input
					id="create-slug"
					type="text"
					value={slug}
					onInput={(e) => onSlugChange((e.target as HTMLInputElement).value)}
					placeholder={t("wiki.slugPlaceholder")}
					class="w-full font-mono"
				/>
			</Field>
			{templates.length > 0 && (
				<div class="mb-4">
					<p class="m-0 mb-1 font-medium text-sm text-text-base">{t("wiki.template")}</p>
					<Select
						value={templateSlug}
						options={templateOptions}
						ariaLabel={t("wiki.seedFromTemplate")}
						onChange={onTemplateChange}
					/>
				</div>
			)}
			<div class="mb-5">
				{selectedTemplate ? (
					<p class="text-sm text-text-muted">
						{t("wiki.templateSeedNote", { title: selectedTemplate.title })}
					</p>
				) : (
					<Field label={t("wiki.field.content")}>
						<MarkdownEditor value={content} onChange={onContentChange} minHeight="280px" />
					</Field>
				)}
			</div>
			<div class="flex gap-2">
				<Button variant="primary" onClick={onSubmit} disabled={saving}>
					{saving ? t("wiki.creating") : t("wiki.createPage")}
				</Button>
				<Button variant="outline" onClick={onCancel} disabled={saving}>
					{t("common.cancel")}
				</Button>
			</div>
		</div>
	);
}

const BREADCRUMB_BUTTON_CLASS = [
	"bg-transparent border-none cursor-pointer text-text-muted text-ui p-0",
	"underline decoration-transparent hover:text-accent hover:decoration-accent",
].join(" ");

function PageBreadcrumbs({
	breadcrumbs,
	onNavigate,
}: {
	breadcrumbs: FlatEntry[];
	onNavigate: (slug: string) => void;
}) {
	if (breadcrumbs.length <= 1) return null;
	return (
		<nav
			class="wiki-breadcrumb text-ui text-text-muted mb-3 flex flex-wrap gap-1 items-center"
			aria-label={t("common.breadcrumb")}
		>
			<button
				type="button"
				class={BREADCRUMB_BUTTON_CLASS}
				onClick={() => onNavigate(breadcrumbs[0].slug)}
			>
				{t("wiki.home")}
			</button>
			{breadcrumbs.slice(1, -1).map((crumb) => (
				// PROJ-806: the key belongs on the list item itself (this fragment), not a
				// DOM node nested inside it — Preact reconciles the fragment's children by
				// their position, not the key on a descendant, so a key here (rather than on
				// the button) is what actually makes each breadcrumb crumb identifiable
				// across re-renders when the list changes.
				<Fragment key={crumb.id}>
					<span>›</span>
					<button
						type="button"
						class={BREADCRUMB_BUTTON_CLASS}
						onClick={() => onNavigate(crumb.slug)}
					>
						{crumb.title}
					</button>
				</Fragment>
			))}
			<span>›</span>
			<span class="text-text-base">{breadcrumbs[breadcrumbs.length - 1].title}</span>
		</nav>
	);
}

function MovePageForm({
	options,
	value,
	saving,
	error,
	onChange,
	onSubmit,
	onCancel,
}: {
	options: SelectOption[];
	value: string;
	saving: boolean;
	error: UiError | null;
	onChange: (value: string) => void;
	onSubmit: () => void;
	onCancel: () => void;
}) {
	return (
		<div class="mb-4 p-3 border border-border rounded-sm bg-surface">
			<p class="m-0 mb-2 text-sm font-medium text-text-base">{t("wiki.moveToNewParent")}</p>
			{error && <FormError class="mb-2">{renderUiError(error)}</FormError>}
			<div class="flex flex-wrap gap-2 items-center">
				<div class="min-w-[220px]">
					<Select
						value={value}
						options={options}
						ariaLabel={t("wiki.newParentPage")}
						onChange={onChange}
					/>
				</div>
				<Button variant="primary" onClick={onSubmit} disabled={saving}>
					{saving ? t("wiki.moving") : t("wiki.move")}
				</Button>
				<Button variant="outline" onClick={onCancel} disabled={saving}>
					{t("common.cancel")}
				</Button>
			</div>
		</div>
	);
}

type WritableProject = ProjectOption & {
	role?: "member" | "admin";
	archivedAt?: number | null;
};

export function MoveToProjectForm({
	page,
	workspaceSlug,
	onCancel,
}: {
	page: Pick<WikiPageData, "slug" | "project_id">;
	workspaceSlug?: string;
	onCancel: () => void;
}) {
	const [projects, setProjects] = useState<ProjectOption[] | null>(null);
	const [source, setSource] = useState<WritableProject | null>(null);
	const [canMoveOut, setCanMoveOut] = useState(false);
	const [targetId, setTargetId] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<UiError | null>(null);

	useEffect(() => {
		const ws = encodeURIComponent(resolveWorkspaceSlug(workspaceSlug));
		Promise.all([
			apiFetch<WritableProject[]>(
				`/api/workspaces/${ws}/projects?writable=true&includeArchived=true`,
				{ workspaceSlug }
			),
			apiFetch<{ currentUserRole?: string }>(`/api/workspaces/${ws}`, { workspaceSlug }),
		])
			.then(([list, workspace]) => {
				const rows = Array.isArray(list) ? list : [];
				const from = rows.find((p) => p.id === page.project_id) ?? null;
				const others = rows.filter((p) => p.id !== page.project_id && !p.archivedAt);
				const wsRole = workspace?.currentUserRole;
				setSource(from);
				setCanMoveOut(wsRole === "owner" || wsRole === "admin" || from?.role === "admin");
				setProjects(others);
				setTargetId(others[0]?.id ?? "");
			})
			.catch((e) => {
				setProjects([]);
				setError(messageRef("wiki.loadProjectsFailed", { error: String(e) }));
			});
	}, [workspaceSlug, page.project_id]);

	async function submit() {
		if (!targetId) return;
		setSaving(true);
		setError(null);
		try {
			const result = await apiFetch<{ url?: string }>(
				`/api/wiki/${encodeURIComponent(page.slug)}`,
				{
					method: "PUT",
					workspaceSlug,
					body: { projectId: targetId },
				}
			);
			const path = result?.url ?? `/wiki/${encodeURIComponent(page.slug)}`;
			window.location.assign(`${path}?projectId=${encodeURIComponent(targetId)}`);
		} catch (e) {
			setError(
				messageRef("wiki.moveFailed", { error: e instanceof ApiError ? e.detail : String(e) })
			);
			setSaving(false);
		}
	}

	const options: SelectOption[] = (projects ?? []).map((p) => ({
		value: p.id,
		label: `${p.key} — ${p.name}`,
	}));

	if (projects !== null && !error && !canMoveOut) {
		return (
			<div class="mb-4 p-3 border border-border rounded-sm bg-surface">
				<p class="m-0 mb-1 text-sm font-medium text-text-base">{t("wiki.moveToProject")}</p>
				<p class="m-0 mb-2 text-sm text-text-muted">
					{t("wiki.moveOutOfProject", { project: source?.name ?? t("wiki.thisProject") })}
				</p>
				<Button variant="outline" onClick={onCancel}>
					{t("common.close")}
				</Button>
			</div>
		);
	}

	return (
		<div class="mb-4 p-3 border border-border rounded-sm bg-surface">
			<p class="m-0 mb-1 text-sm font-medium text-text-base">{t("wiki.moveToProject")}</p>
			<p class="m-0 mb-2 text-ui text-text-muted">{t("wiki.moveToProjectNote")}</p>
			{error && <FormError class="mb-2">{renderUiError(error)}</FormError>}
			{projects !== null && options.length === 0 && !error && (
				<p class="m-0 mb-2 text-sm text-text-muted">{t("wiki.noOtherProjects")}</p>
			)}
			<div class="flex flex-wrap gap-2 items-center">
				{options.length > 0 && (
					<div class="min-w-[220px] max-w-full">
						<Select
							value={targetId}
							options={options}
							ariaLabel={t("wiki.targetProject")}
							onChange={setTargetId}
						/>
					</div>
				)}
				<Button variant="primary" onClick={submit} disabled={saving || !targetId}>
					{saving ? t("wiki.moving") : t("wiki.move")}
				</Button>
				<Button variant="outline" onClick={onCancel} disabled={saving}>
					{t("common.cancel")}
				</Button>
			</div>
		</div>
	);
}

const TOC_LINK_BASE_CLASS =
	"block py-[0.2rem] no-underline border-l-2 transition-[color,border-color] duration-150";
const TOC_LINK_ACTIVE_CLASS = "text-accent border-accent font-medium";
const TOC_LINK_INACTIVE_CLASS =
	"text-text-muted border-border hover:text-accent hover:border-accent";

function TocList({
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

// PROJ-664: on mobile the [+ Child page]/[Move]/[Delete] buttons that used to
// sit inline (326px, shrink-0, no scrolling ancestor) pushed scrollWidth past
// the viewport and crushed the title. Below 640px only Edit stays inline;
// the rest move behind this menu. Mirrors AccountMenu's trigger+Popover shape.
function PageActionOverflowMenu({
	pageId,
	onStartCreateChild,
	onStartMove,
	onStartMoveProject,
	onDelete,
}: {
	pageId: string;
	onStartCreateChild: (pageId: string) => void;
	onStartMove: () => void;
	onStartMoveProject: () => void;
	onDelete: () => void;
}) {
	const [open, setOpen] = useState(false);
	const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const popoverRef = useRef<HTMLDivElement>(null);
	const menuId = useId();

	function isInside(node: Node) {
		return !!(rootRef.current?.contains(node) || popoverRef.current?.contains(node));
	}

	function openMenu() {
		const rect = triggerRef.current?.getBoundingClientRect();
		if (rect) {
			setPos({ top: rect.bottom + 4, right: Math.max(8, window.innerWidth - rect.right) });
		}
		setOpen(true);
	}

	function menuItems(): HTMLElement[] {
		return Array.from(popoverRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
	}

	function closeToTrigger() {
		setOpen(false);
		triggerRef.current?.focus();
	}

	// PROJ-806: a menu that opens without moving focus into itself, or that doesn't
	// support arrow keys, forces a screen reader or keyboard user to tab through the
	// rest of the page to reach it. Focus moves to the first item on open; ArrowUp/
	// ArrowDown cycle between items (wrapping), matching the standard menu pattern. The
	// items are tabindex=-1 (arrows move between them, not Tab), and Tab or Escape close
	// the menu back to its trigger — the menu is portalled to <body>, so letting Tab run
	// on would jump to wherever the portal sits in the document, not the next control
	// after ⋯.
	useEffect(() => {
		if (!open) return;
		menuItems()[0]?.focus();
		function onPointerDown(e: MouseEvent) {
			if (!(e.target instanceof Node) || !isInside(e.target)) setOpen(false);
		}
		function onKeyDown(e: KeyboardEvent) {
			if (e.key === "Escape" || e.key === "Tab") {
				e.preventDefault();
				closeToTrigger();
				return;
			}
			if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
			const items = menuItems();
			if (items.length === 0) return;
			e.preventDefault();
			const currentIndex = items.indexOf(document.activeElement as HTMLElement);
			const delta = e.key === "ArrowDown" ? 1 : -1;
			const nextIndex = (currentIndex + delta + items.length) % items.length;
			items[nextIndex]?.focus();
		}
		document.addEventListener("mousedown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("mousedown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [open]);

	// Refocus the trigger *before* running the action: the menu (and the focused item)
	// is about to unmount, which would otherwise drop focus to <body>. An action that
	// moves focus somewhere deliberately still gets the last word.
	function runAndClose(fn: () => void) {
		closeToTrigger();
		fn();
	}

	return (
		<div class="relative" ref={rootRef}>
			<button
				ref={triggerRef}
				type="button"
				class="btn btn-outline"
				aria-haspopup="menu"
				aria-expanded={open}
				aria-controls={open ? menuId : undefined}
				aria-label={t("wiki.morePageActions")}
				onClick={() => (open ? setOpen(false) : openMenu())}
			>
				⋯
			</button>
			{open && pos && (
				<Popover
					id={menuId}
					role="menu"
					ariaLabel={t("wiki.morePageActions")}
					strategy="portal-fixed"
					elementRef={popoverRef}
					position={pos}
				>
					<button
						type="button"
						role="menuitem"
						tabIndex={-1}
						class="page-action-menu-item"
						onClick={() => runAndClose(() => onStartCreateChild(pageId))}
					>
						<PlusIcon className="h-4 w-4" aria-hidden="true" /> {t("wiki.childPage")}
					</button>
					<button
						type="button"
						role="menuitem"
						tabIndex={-1}
						class="page-action-menu-item"
						onClick={() => runAndClose(onStartMove)}
					>
						{t("wiki.move")}
					</button>
					<button
						type="button"
						role="menuitem"
						tabIndex={-1}
						class="page-action-menu-item"
						onClick={() => runAndClose(onStartMoveProject)}
					>
						{t("wiki.moveToProjectEllipsis")}
					</button>
					<button
						type="button"
						role="menuitem"
						tabIndex={-1}
						class="page-action-menu-item page-action-menu-item-danger"
						onClick={() => runAndClose(onDelete)}
					>
						{t("common.delete")}
					</button>
				</Popover>
			)}
		</div>
	);
}

function WikiShareControl({ slug, workspaceSlug }: { slug: string; workspaceSlug?: string }) {
	const endpoint = `/api/wiki/${encodeURIComponent(slug)}/share`;
	const [expiresAt, setExpiresAt] = useState<number | null>(null);

	useEffect(() => {
		let cancelled = false;
		setExpiresAt(null);
		apiFetch<{ expiresAt?: number | null }>(endpoint, { workspaceSlug })
			.then((r) => {
				if (!cancelled) setExpiresAt(typeof r?.expiresAt === "number" ? r.expiresAt : null);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [endpoint, workspaceSlug]);

	return (
		<PublicShareLink
			key={`${slug}:${expiresAt ?? "none"}`}
			endpoint={endpoint}
			workspaceSlug={workspaceSlug}
			buttonLabel={t("wiki.sharePublicly")}
			buttonTitle={t("wiki.sharePubliclyTitle")}
			activeUntil={expiresAt}
			revocable
		/>
	);
}

/** `at` is the revision being restored, or "delete". */
type ActionError = { at: string; message: UiError };

function ArticleHeader({
	editing,
	pageId,
	title,
	editTitle,
	onEditTitleChange,
	saving,
	onSave,
	onCancelEdit,
	onStartEdit,
	onStartCreateChild,
	onStartMove,
	onStartMoveProject,
	onDelete,
	isPublicViewer,
	slug,
	workspaceSlug,
}: {
	editing: boolean;
	pageId: string;
	slug: string;
	workspaceSlug?: string;
	title: string;
	editTitle: string;
	onEditTitleChange: (value: string) => void;
	saving: boolean;
	onSave: () => void;
	onCancelEdit: () => void;
	onStartEdit: () => void;
	onStartCreateChild: (pageId: string) => void;
	onStartMove: () => void;
	onStartMoveProject: () => void;
	onDelete: () => void;
	isPublicViewer: boolean;
}) {
	return (
		<header class="wiki-page-header flex flex-wrap items-start justify-between gap-4 mb-1">
			{editing ? (
				<Input
					id="wiki-title"
					type="text"
					value={editTitle}
					onInput={(e) => onEditTitleChange((e.target as HTMLInputElement).value)}
					aria-label={t("wiki.pageTitle")}
					class="flex-1 text-2xl font-bold"
				/>
			) : (
				<h1 class="page-title">{title}</h1>
			)}

			{!isPublicViewer && (
				<ButtonRow class="flex gap-2 shrink-0 max-sm:shrink flex-wrap items-start">
					{editing ? (
						<>
							<Button variant="primary" onClick={onSave} disabled={saving}>
								{saving ? t("common.saving") : t("common.save")}
							</Button>
							<Button variant="outline" onClick={onCancelEdit} disabled={saving}>
								{t("common.cancel")}
							</Button>
						</>
					) : (
						// Edit is the one everyday action; Child page, Move and the destructive
						// Delete live behind ⋯ on every screen size, so Delete never sits a
						// mis-click away from Edit (Nielsen #5, error prevention).
						<>
							<Button variant="outline" onClick={onStartEdit}>
								{t("common.edit")}
							</Button>
							<CopyButton
								text={`${window.location.origin}/wiki/${encodeURIComponent(slug)}`}
								label={t("wiki.copyLinkTo", { title })}
								idleText={t("common.copyLink")}
							/>
							<WikiShareControl key={pageId} slug={slug} workspaceSlug={workspaceSlug} />
							<PageActionOverflowMenu
								pageId={pageId}
								onStartCreateChild={onStartCreateChild}
								onStartMove={onStartMove}
								onStartMoveProject={onStartMoveProject}
								onDelete={onDelete}
							/>
						</>
					)}
				</ButtonRow>
			)}
		</header>
	);
}

// PROJ-495 (R13): the draft lives server-side now, so this can surface on any device —
// not just after a crash on the same browser.
function DraftRestoreBanner({
	updatedAt,
	pageChangedSince,
	onRestore,
	onDiscard,
}: {
	updatedAt: number;
	pageChangedSince?: boolean;
	onRestore: () => void;
	onDiscard: () => void;
}) {
	const bannerClass = [
		"mb-3 px-3 py-2 border border-border rounded-sm bg-surface text-sm flex items-center",
		"justify-between gap-3 flex-wrap",
	].join(" ");
	return (
		<div class={bannerClass}>
			<span>
				{t("wiki.restoreDraftQuestion", { date: formatDateTime(updatedAt) })}
				{pageChangedSince && (
					<span class="block text-text-muted text-ui">{t("wiki.draftPageChanged")}</span>
				)}
			</span>
			<div class="flex gap-2 shrink-0">
				<Button variant="primary" onClick={onRestore}>
					{t("wiki.restore")}
				</Button>
				<Button variant="outline" onClick={onDiscard}>
					{t("wiki.discard")}
				</Button>
			</div>
		</div>
	);
}

// PROJ-492 (R10): renders the server's unified diff text (--- base / +++ current, @@
// hunks, +/- lines) with per-line coloring. An empty diff means the two sides are
// identical (services/wiki.ts#buildUnifiedDiff returns "" in that case).
function RevisionDiffView({ diff }: { diff: string }) {
	if (diff === "") {
		return <p class="mt-2 mb-1 text-xs text-text-muted italic">{t("wiki.noChanges")}</p>;
	}
	return (
		<pre
			class={
				"mt-2 mb-1 p-2 bg-surface border border-border rounded-md text-xs " +
				"overflow-x-auto leading-snug whitespace-pre-wrap"
			}
		>
			{diff.split("\n").map((line, i) => {
				const cls = line.startsWith("+")
					? "text-success-text"
					: line.startsWith("-")
						? "text-danger-text"
						: "text-text-muted";
				return (
					<div key={`${i}-${line}`} class={cls}>
						{line.length > 0 ? line : " "}
					</div>
				);
			})}
		</pre>
	);
}

// PROJ-808: restoring while the page is being edited raced the edit's own save against
// the restore's PUT — both build their request off the revision the user started from,
// so whichever lands second gets a 409 against a revision it created itself. Simplest
// correct fix: disable Restore during editing rather than trying to reconcile the two.
function RevisionRow({
	revision,
	workspaceSlug,
	pageSlug,
	onRestore,
	restoring,
	editing,
	error,
}: {
	revision: WikiRevision;
	workspaceSlug: string | undefined;
	pageSlug: string;
	onRestore: (revision: WikiRevision) => void;
	restoring: boolean;
	editing: boolean;
	error?: UiError;
}) {
	const [diffOpen, setDiffOpen] = useState(false);
	const [diff, setDiff] = useState<string | null>(null);
	const [diffError, setDiffError] = useState<string | null>(null);
	const [diffLoading, setDiffLoading] = useState(false);

	async function toggleDiff() {
		if (diffOpen) {
			setDiffOpen(false);
			return;
		}
		setDiffOpen(true);
		if (diff !== null || diffLoading) return;
		setDiffLoading(true);
		setDiffError(null);
		try {
			const result = await apiFetch<{ diff: string }>(
				`/api/wiki/${encodeURIComponent(pageSlug)}/revisions/${revision.id}/diff?against=current`,
				{ workspaceSlug }
			);
			setDiff(result.diff);
		} catch (e) {
			setDiffError(String(e));
		} finally {
			setDiffLoading(false);
		}
	}

	return (
		<li class="py-[0.375rem] border-b border-border text-ui text-text-muted">
			<div class="flex items-center flex-wrap gap-2">
				<span>
					<strong class="text-text-base">{revision.author_name ?? t("common.unknown")}</strong>
					{" — "}
					{formatDateTime(revision.created_at)}
				</span>
				<Button variant="outline" size="sm" onClick={toggleDiff} class="text-text-muted px-2">
					{diffOpen ? t("wiki.hideDiff") : t("wiki.diffVsCurrent")}
				</Button>
				<Button
					variant="outline"
					size="sm"
					onClick={() => onRestore(revision)}
					disabled={restoring || editing}
					title={editing ? t("wiki.restoreDisabledEditing") : undefined}
					class="text-text-muted px-2"
				>
					{restoring ? t("wiki.restoring") : t("wiki.restore")}
				</Button>
			</div>
			{error && <FormError class="mt-2 mb-1">{renderUiError(error)}</FormError>}
			{revision.summary && <p class="mt-1 mb-0 italic">{revision.summary}</p>}
			{diffOpen &&
				(diffLoading ? (
					<Loading text={t("wiki.loadingDiff")} class="mt-2 mb-1 text-xs" />
				) : diffError ? (
					<FormError class="mt-2 mb-1">{diffError}</FormError>
				) : (
					<RevisionDiffView diff={diff ?? ""} />
				))}
		</li>
	);
}

function RevisionsHistory({
	revisions,
	showHistory,
	onToggle,
	workspaceSlug,
	pageSlug,
	onRestore,
	restoringId,
	editing,
	error,
}: {
	revisions: WikiRevision[];
	showHistory: boolean;
	onToggle: () => void;
	workspaceSlug: string | undefined;
	pageSlug: string;
	onRestore: (revision: WikiRevision) => void;
	restoringId: string | null;
	editing: boolean;
	error?: ActionError | null;
}) {
	if (revisions.length === 0) return null;
	return (
		<div class="mt-8">
			<Button variant="outline" size="sm" onClick={onToggle} class="text-text-muted">
				{showHistory
					? t("wiki.hideHistoryCount", { count: revisions.length })
					: t("wiki.historyCount", { count: revisions.length })}
			</Button>
			{showHistory && (
				<ul class="mt-3 list-none p-0">
					{revisions.map((r) => (
						<RevisionRow
							key={r.id}
							revision={r}
							workspaceSlug={workspaceSlug}
							pageSlug={pageSlug}
							onRestore={onRestore}
							restoring={restoringId === r.id}
							editing={editing}
							error={error?.at === r.id ? error.message : undefined}
						/>
					))}
				</ul>
			)}
		</div>
	);
}

// PROJ-494: whether an attachment's id appears anywhere in the page's current markdown
// (e.g. as part of an inline `![alt](/api/files/:id...)` ref). A plain substring check —
// good enough to tell "referenced" from "orphaned" without parsing markdown image syntax,
// and it also catches an id pasted into a manual link or wiki_ref-style reference.
function isReferenced(attachmentId: string, content: string): boolean {
	return content.includes(attachmentId);
}

const REFERENCED_BADGE_CLASS = "badge-pill font-semibold uppercase tracking-wide shrink-0";

function AttachmentEntry({
	attachment,
	workspaceSlug,
	referenced,
	onDelete,
	isPublicViewer,
}: {
	attachment: Attachment;
	workspaceSlug?: string;
	referenced: boolean;
	onDelete: (attachmentId: string) => void;
	isPublicViewer: boolean;
}) {
	const qs = workspaceSlug ? `?workspace=${workspaceSlug}` : "";
	return (
		<div class="flex items-center gap-3 px-3 py-2 border border-border rounded-md bg-surface">
			<a
				href={`/api/files/${attachment.id}${qs}`}
				target="_blank"
				rel="noreferrer"
				class="text-accent text-sm no-underline hover:underline flex-1 min-w-0 truncate"
			>
				{attachment.filename}
			</a>
			<Badge
				class={REFERENCED_BADGE_CLASS}
				style={
					referenced
						? { background: "var(--status-done-bg)", color: "var(--status-done)" }
						: { background: "var(--priority-low-bg)", color: "var(--priority-low-text)" }
				}
			>
				{referenced ? t("wiki.inPage") : t("wiki.unreferenced")}
			</Badge>
			<span class="text-xs text-text-muted shrink-0">{formatBytes(attachment.size)}</span>
			{!isPublicViewer && (
				<Button
					variant="ghost"
					size="icon"
					onClick={() => onDelete(attachment.id)}
					aria-label={t("wiki.deleteAttachment", { filename: attachment.filename })}
				>
					<XMarkIcon className="h-4 w-4" aria-hidden="true" />
				</Button>
			)}
		</div>
	);
}

function AttachmentUploadForm({
	uploadFile,
	uploading,
	uploadError,
	onFileChange,
	onUpload,
	onCancel,
}: {
	uploadFile: File | null;
	uploading: boolean;
	uploadError: UiError | null;
	onFileChange: (file: File | null) => void;
	onUpload: () => void;
	onCancel: () => void;
}) {
	return (
		<ButtonRow class="flex flex-wrap gap-2 items-center">
			<label class="relative cursor-pointer">
				<input
					type="file"
					class="sr-only"
					onChange={(e) => onFileChange((e.target as HTMLInputElement).files?.[0] ?? null)}
				/>
				<Button as="span" variant="outline">
					{uploadFile ? uploadFile.name : t("wiki.chooseFile")}
				</Button>
			</label>
			<Button variant="primary" onClick={onUpload} disabled={!uploadFile || uploading}>
				{uploading ? t("wiki.uploading") : t("wiki.upload")}
			</Button>
			<Button variant="outline" onClick={onCancel}>
				{t("common.cancel")}
			</Button>
			{uploadError && (
				<FormError as="span" class="self-center">
					{renderUiError(uploadError)}
				</FormError>
			)}
		</ButtonRow>
	);
}

function AttachmentsPanel({
	attachments,
	workspaceSlug,
	content,
	uploadFormOpen,
	uploadFile,
	uploading,
	uploadError,
	onToggleUploadForm,
	onFileChange,
	onUpload,
	onCancelUpload,
	onDeleteAttachment,
}: {
	attachments: Attachment[];
	workspaceSlug?: string;
	content: string;
	uploadFormOpen: boolean;
	uploadFile: File | null;
	uploading: boolean;
	uploadError: UiError | null;
	onToggleUploadForm: (open: boolean) => void;
	onFileChange: (file: File | null) => void;
	onUpload: () => void;
	onCancelUpload: () => void;
	onDeleteAttachment: (attachmentId: string) => void;
}) {
	const isPublicViewer = usePublicViewer(workspaceSlug);
	return (
		<div class="mt-8">
			<h3 class="subsection-title mb-3 pb-2 border-b border-border">
				{t("wiki.attachments", { count: attachments.length })}
			</h3>

			{attachments.length > 0 && (
				<div class="mb-4 flex flex-col gap-2">
					{attachments.map((a) => (
						<AttachmentEntry
							key={a.id}
							attachment={a}
							workspaceSlug={workspaceSlug}
							referenced={isReferenced(a.id, content)}
							onDelete={onDeleteAttachment}
							isPublicViewer={isPublicViewer}
						/>
					))}
				</div>
			)}

			{!isPublicViewer &&
				(uploadFormOpen ? (
					<AttachmentUploadForm
						uploadFile={uploadFile}
						uploading={uploading}
						uploadError={uploadError}
						onFileChange={onFileChange}
						onUpload={onUpload}
						onCancel={onCancelUpload}
					/>
				) : (
					<Button variant="ghost" onClick={() => onToggleUploadForm(true)}>
						<span class="text-base leading-none">+</span>
						<span>{t("wiki.attachFile")}</span>
					</Button>
				))}
		</div>
	);
}

interface PageArticleProps {
	page: WikiPageData;
	breadcrumbs: FlatEntry[];
	onNavigate: (slug: string) => void;
	showToc: boolean;
	toc: TocItem[];
	activeHeadingId: string;
	// PROJ-803: a callback ref (not a plain RefObject) so remounting the content div
	// (Cancel edit / Verify / Move) is observable as a mount-token bump, not just a
	// silent `.current` update — see useWikiPageData's contentMountToken.
	setContentRef: (node: HTMLDivElement | null) => void;
	editing: boolean;
	editTitle: string;
	onEditTitleChange: (value: string) => void;
	saving: boolean;
	onSave: () => void;
	onCancelEdit: () => void;
	onStartEdit: () => void;
	onStartCreateChild: (pageId: string) => void;
	onDelete: () => void;
	// PROJ-489 (R7): the metadata header card's Verify button.
	onVerify: () => void;
	verifying: boolean;
	verifyError: UiError | null;
	moving: boolean;
	moveOptions: SelectOption[];
	moveTargetId: string;
	moveSaving: boolean;
	moveError: UiError | null;
	onStartMove: () => void;
	onMoveTargetChange: (value: string) => void;
	onSubmitMove: () => void;
	onCancelMove: () => void;
	latestRevision: WikiRevision | null;
	saveError: UiError | null;
	// PROJ-797: set only after a 409 — rebases the user's text onto the current revision.
	onOverwriteWithMine: (() => void) | null;
	draftBanner: ServerDraft | null;
	draftWarning: string | null;
	onRestoreDraft: () => void;
	onDiscardDraft: () => void;
	editContent: string;
	onEditContentChange: (value: string) => void;
	// PROJ-860: pre-rendered (marked + wikilinks + DOMPurify), memoised on [content,
	// wikiPages] one level up — PageArticle never calls renderMdWithWikilinks itself.
	renderedHtml: string;
	revisions: WikiRevision[];
	showHistory: boolean;
	onToggleHistory: () => void;
	onRestoreRevision: (revision: WikiRevision) => void;
	restoringRevisionId: string | null;
	actionError?: ActionError | null;
	attachments: Attachment[];
	workspaceSlug?: string;
	uploadFormOpen: boolean;
	uploadFile: File | null;
	uploading: boolean;
	uploadError: UiError | null;
	onToggleUploadForm: (open: boolean) => void;
	onFileChange: (file: File | null) => void;
	onUpload: () => void;
	onCancelUpload: () => void;
	onDeleteAttachment: (attachmentId: string) => void;
	onUploadInlineImage: (file: File) => Promise<string | null>;
}

function PageArticleMeta(
	props: Pick<
		PageArticleProps,
		| "page"
		| "breadcrumbs"
		| "onNavigate"
		| "showToc"
		| "toc"
		| "activeHeadingId"
		| "editing"
		| "editTitle"
		| "onEditTitleChange"
		| "saving"
		| "onSave"
		| "onCancelEdit"
		| "onStartEdit"
		| "onStartCreateChild"
		| "onDelete"
		| "actionError"
		| "onVerify"
		| "verifying"
		| "verifyError"
		| "moving"
		| "moveOptions"
		| "moveTargetId"
		| "moveSaving"
		| "moveError"
		| "onStartMove"
		| "onMoveTargetChange"
		| "onSubmitMove"
		| "onCancelMove"
		| "latestRevision"
		| "saveError"
		| "onOverwriteWithMine"
		| "draftBanner"
		| "draftWarning"
		| "onRestoreDraft"
		| "onDiscardDraft"
		| "workspaceSlug"
	>
) {
	const isPublicViewer = usePublicViewer(props.workspaceSlug);
	const [movingProject, setMovingProject] = useState(false);
	return (
		<>
			<PageBreadcrumbs breadcrumbs={props.breadcrumbs} onNavigate={props.onNavigate} />

			{props.showToc && (
				<details class="mb-4 max-[900px]:block min-[901px]:hidden">
					<summary class="cursor-pointer text-ui text-text-muted select-none py-1">
						{t("wiki.contentsCount", { count: props.toc.length })}
					</summary>
					<div class="pt-2">
						<TocList toc={props.toc} activeHeadingId={props.activeHeadingId} />
					</div>
				</details>
			)}

			<ArticleHeader
				editing={props.editing}
				pageId={props.page.id}
				slug={props.page.slug}
				workspaceSlug={props.workspaceSlug}
				title={props.page.title}
				editTitle={props.editTitle}
				onEditTitleChange={props.onEditTitleChange}
				saving={props.saving}
				onSave={props.onSave}
				onCancelEdit={props.onCancelEdit}
				onStartEdit={props.onStartEdit}
				onStartCreateChild={props.onStartCreateChild}
				onStartMove={props.onStartMove}
				onStartMoveProject={() => setMovingProject(true)}
				onDelete={props.onDelete}
				isPublicViewer={isPublicViewer}
			/>
			{props.actionError?.at === "delete" && (
				<FormError>{renderUiError(props.actionError.message)}</FormError>
			)}

			{!props.editing && (
				<WikiMetadataCard
					page={props.page}
					onVerify={props.onVerify}
					verifying={props.verifying}
					verifyError={props.verifyError}
					isPublicViewer={isPublicViewer}
				/>
			)}

			{props.moving && (
				<MovePageForm
					options={props.moveOptions}
					value={props.moveTargetId}
					saving={props.moveSaving}
					error={props.moveError}
					onChange={props.onMoveTargetChange}
					onSubmit={props.onSubmitMove}
					onCancel={props.onCancelMove}
				/>
			)}

			{movingProject && (
				<MoveToProjectForm
					page={props.page}
					workspaceSlug={props.workspaceSlug}
					onCancel={() => setMovingProject(false)}
				/>
			)}

			{props.latestRevision && (
				<p class="text-ui text-text-muted mt-1 mb-5">
					{t("wiki.lastEditedBy")}{" "}
					<strong class="text-text-base">
						{props.latestRevision.author_name ?? t("common.unknown")}
					</strong>{" "}
					·{" "}
					<time
						dateTime={new Date(props.latestRevision.created_at * 1000).toISOString()}
						title={formatDateTime(props.latestRevision.created_at)}
					>
						{formatUnixDate(props.latestRevision.created_at)}
					</time>
				</p>
			)}

			{props.saveError && (
				<FormError as="div" class="mb-3">
					<p class="m-0">{renderUiError(props.saveError)}</p>
					{props.onOverwriteWithMine && (
						<div class="mt-2 flex gap-2 flex-wrap items-center">
							<Button variant="primary" onClick={props.onOverwriteWithMine}>
								{t("wiki.overwriteWithMine")}
							</Button>
							<span class="text-text-muted text-ui">{t("wiki.orCopyBeforeReload")}</span>
						</div>
					)}
				</FormError>
			)}

			{props.editing && props.draftWarning && (
				<p
					role="status"
					class="bg-warning-bg border border-warning-border rounded-sm px-3 py-2 text-ui mb-3"
				>
					{props.draftWarning}
				</p>
			)}

			{props.editing && props.draftBanner && (
				<DraftRestoreBanner
					updatedAt={props.draftBanner.updatedAt}
					pageChangedSince={props.draftBanner.pageChangedSince}
					onRestore={props.onRestoreDraft}
					onDiscard={props.onDiscardDraft}
				/>
			)}
		</>
	);
}

function PageArticle(props: PageArticleProps) {
	const { page } = props;
	// PROJ-860: memoise the rendered-content vnode itself, keyed on the already-memoised
	// HTML (and the stable contentRef object) — not `preact/compat`'s `memo()`, which
	// would switch this whole island to React event semantics (see LazyMarkdownEditor).
	// Preact bails out of diffing a subtree when it receives the same vnode object it
	// rendered last time, so as long as `renderedHtml` doesn't change, unrelated
	// re-renders of PageArticle (sidebar search, filters, activeHeadingId, …) never touch
	// this DOM at all — no re-parse, no re-diff of the (potentially large) article body.
	const articleContent = useMemo(
		() => (
			<div
				ref={props.setContentRef}
				class="prose prose-sm max-w-none"
				dangerouslySetInnerHTML={{ __html: props.renderedHtml }}
			/>
		),
		[props.renderedHtml, props.setContentRef]
	);
	return (
		<div class="flex gap-8 items-start">
			<article class="flex-1 min-w-0">
				<PageArticleMeta {...props} />

				{props.editing ? (
					// The key keeps Preact from reusing this div for the rendered article, which
					// would drop the editor without unmounting it (PROJ-1280).
					<div key="editor" class="mb-3">
						<MarkdownEditor
							value={props.editContent}
							onChange={props.onEditContentChange}
							minHeight="320px"
							onImageFile={props.onUploadInlineImage}
						/>
					</div>
				) : (
					articleContent
				)}

				<RevisionsHistory
					revisions={props.revisions}
					showHistory={props.showHistory}
					onToggle={props.onToggleHistory}
					workspaceSlug={props.workspaceSlug}
					pageSlug={page.slug}
					onRestore={props.onRestoreRevision}
					restoringId={props.restoringRevisionId}
					error={props.actionError}
					editing={props.editing}
				/>

				<AttachmentsPanel
					attachments={props.attachments}
					workspaceSlug={props.workspaceSlug}
					content={props.editing ? props.editContent : page.content}
					uploadFormOpen={props.uploadFormOpen}
					uploadFile={props.uploadFile}
					uploading={props.uploading}
					uploadError={props.uploadError}
					onToggleUploadForm={props.onToggleUploadForm}
					onFileChange={props.onFileChange}
					onUpload={props.onUpload}
					onCancelUpload={props.onCancelUpload}
					onDeleteAttachment={props.onDeleteAttachment}
				/>

				{/* The header already says who edited it and when; only fall back to this
				    footer when there's no revision to name. */}
				{!props.latestRevision && (
					<footer class="mt-8 pt-4 border-t border-border text-xs text-text-muted">
						{t("wiki.lastUpdated", { date: formatUnixDate(page.updated_at) })}
					</footer>
				)}
			</article>

			{props.showToc && (
				<nav
					class={[
						"w-[190px] shrink-0 sticky top-6 self-start max-h-[calc(100vh-3rem)]",
						"overflow-y-auto text-ui max-[900px]:hidden",
					].join(" ")}
					aria-label={t("wiki.tableOfContents")}
				>
					<h3 class="subsection-title m-0 mb-2">{t("wiki.contents")}</h3>
					<TocList toc={props.toc} activeHeadingId={props.activeHeadingId} />
				</nav>
			)}
		</div>
	);
}

interface CreateFormProps {
	parentTitle: string | null;
	title: string;
	slug: string;
	content: string;
	error: UiError | null;
	saving: boolean;
	templates: TemplateOption[];
	templateSlug: string;
	onTitleChange: (value: string) => void;
	onSlugChange: (value: string) => void;
	onContentChange: (value: string) => void;
	onTemplateChange: (value: string) => void;
	onSubmit: () => void;
	onCancel: () => void;
}

function WikiMainContent(
	props: Readonly<{
		creating: boolean;
		createProps: CreateFormProps;
		slug: string;
		loading: boolean;
		error: string | null;
		page: WikiPageData | null;
		articleProps: Omit<PageArticleProps, "page">;
	}>
) {
	if (props.creating) return <CreatePageForm {...props.createProps} />;
	if (!props.slug) {
		return (
			<>
				<PageHeader title={t("pages.tabs.wiki")} />
				<EmptyState title={t("wiki.noPageOpen")} description={t("wiki.noPageOpenDescription")} />
			</>
		);
	}
	if (props.loading) return <Loading />;
	if (props.error) {
		// PROJ-487: a slug that resolves to nothing (not even via a PROJ-483 redirect)
		// gets a dedicated 404 message rather than the generic failure text.
		if (props.error.includes("404")) {
			return (
				<p role="alert" class="text-sm text-text-muted">
					{t("wiki.pageNotFound", { slug: props.slug })}
				</p>
			);
		}
		return <FormError>{t("wiki.loadFailed", { error: props.error })}</FormError>;
	}
	if (!props.page) return null;
	return <PageArticle {...props.articleProps} page={props.page} />;
}

// PROJ-487: /wiki/:slug is now the canonical path. `slugProp` covers the astro
// dynamic route (dev server); `view.astro` (the production pretty-URL shell served
// via the Worker fallback, see apps/api/src/index.ts) has no such param, so this
// also falls back to parsing the slug straight out of the path, matching the
// convention IssueDetail already uses for /projects/:key/issues/:n/*.
function slugFromPathname(pathname: string): string {
	const match = /^\/wiki\/([^/]+)\/?$/.exec(pathname);
	if (!match) return "";
	const decoded = safeDecodeURIComponent(match[1]);
	return decoded ?? "";
}

function useWikiUrlState(slugProp: string | undefined) {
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
function usePopstateNavigation(showSlug: (s: string) => void) {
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

function onWikiIndex(slug: string): boolean {
	return (
		!slug &&
		!new URLSearchParams(window.location.search).get("slug") &&
		!slugFromPathname(window.location.pathname)
	);
}

function useWikiScope(
	workspaceSlug: string | undefined,
	projectIdProp: string | undefined,
	page: Pick<WikiPageData, "project_id"> | null | undefined,
	slug: string
): string | undefined {
	const waitingForPage = page === undefined;
	const hint = page?.project_id || readUrlProjectId();

	useEffect(() => {
		if (projectIdProp || waitingForPage) return;
		ensureProjectResolved(workspaceSlug, hint);
	}, [workspaceSlug, projectIdProp, waitingForPage, hint]);

	const projectId = projectIdProp || (waitingForPage ? undefined : resolvedProjectId(hint));
	useProjectPickerRedirect(projectId === null && onWikiIndex(slug) ? null : undefined);
	return projectId === undefined ? undefined : (projectId ?? "");
}

// PROJ-487: /wiki?slug=X (and stale slugs that PROJ-483 redirects) get sent to the
// canonical /wiki/:slug path client-side — this build is static output (no per-request
// server rendering, see AGENTS.md's release-artifact constraint), so a real HTTP 301
// isn't available here; this is the closest equivalent. `fetchedSlug` is the page's
// *current* slug from the API response, so a rename redirects straight to the new
// canonical path instead of chaining through the old one.
function useLegacyQuerySlugRedirect(fetchedSlug: string | undefined, requestedSlug: string) {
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

function useWikiTree(workspaceSlug: string | undefined, projectId: string | undefined) {
	const [pageTree, setPageTree] = useState<TreeNode[]>([]);
	const [pageMap, setPageMap] = useState<Record<string, FlatEntry>>({});
	const [treeLoading, setTreeLoading] = useState(false);

	const fetchTree = useCallback(async () => {
		if (!projectId) return;
		setTreeLoading(true);
		try {
			const data = await apiFetch<TreeNode[]>(`/api/wiki/tree?${wikiScopeParams(projectId)}`, {
				workspaceSlug,
			});
			const tree = Array.isArray(data) ? data : [];
			setPageTree(tree);
			setPageMap(flattenTree(tree));
		} catch {
			// non-fatal
		} finally {
			setTreeLoading(false);
		}
	}, [workspaceSlug, projectId]);

	useEffect(() => {
		fetchTree();
	}, [fetchTree]);

	return { pageTree, pageMap, treeLoading, fetchTree };
}

// PROJ-489 (R7): the list_stale_pages maintenance queue, shown as a collapsible section
// in the sidebar — fetched lazily (only once expanded) since most sessions won't open it.
function useWikiStalePages(workspaceSlug: string | undefined, projectId: string | undefined) {
	const [staleOpen, setStaleOpen] = useState(false);
	const [stalePages, setStalePages] = useState<StalePageItem[]>([]);
	const [staleLoading, setStaleLoading] = useState(false);

	useEffect(() => {
		if (!staleOpen || !projectId) return;
		let cancelled = false;
		setStaleLoading(true);
		apiFetch<StalePageItem[]>(`/api/wiki/stale-pages?${wikiScopeParams(projectId)}`, {
			workspaceSlug,
		})
			.then((data) => {
				if (!cancelled) setStalePages(Array.isArray(data) ? data : []);
			})
			.catch(() => {
				if (!cancelled) setStalePages([]);
			})
			.finally(() => {
				if (!cancelled) setStaleLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [staleOpen, workspaceSlug, projectId]);

	return { staleOpen, setStaleOpen, stalePages, staleLoading };
}

function wikiScopeParams(projectId: string): URLSearchParams {
	return new URLSearchParams({ projectId });
}

function appendWikiFilterParams(
	qs: URLSearchParams,
	{
		projectId,
		filterType,
		filterStatus,
		filterTags,
	}: { projectId: string; filterType: string; filterStatus: string; filterTags: string }
) {
	qs.set("projectId", projectId);
	if (filterType) qs.set("type", filterType);
	if (filterStatus) qs.set("status", filterStatus);
	if (filterTags.trim()) qs.set("tags", filterTags);
}

// PROJ-488: type/status/tags filters shared between the sidebar's filtered browse view
// (no search query — a flat list from listWikiPages) and text search below (combined
// with the FTS query via search_wiki's own type/status/tags params).
function useWikiFilters(
	workspaceSlug: string | undefined,
	projectId: string | undefined,
	pageTree: readonly TreeNode[]
) {
	const [filterType, setFilterType] = useState("");
	const [filterStatus, setFilterStatus] = useState("");
	const [filterTags, setFilterTags] = useState("");
	const [filteredResults, setFilteredResults] = useState<WikiListItem[]>([]);
	const [filteredLoading, setFilteredLoading] = useState(false);
	// PROJ-805: clearing the debounce timer stops a request that hasn't fired yet, but
	// not one already in flight — a slow response for an earlier filter combination
	// could still land after (and overwrite the results of) a faster, newer one. Each
	// debounced fire takes a ticket; only the response whose ticket is still the latest
	// gets applied. The effect cleanup also advances the ticket, so an in-flight
	// response is dropped as soon as *any* input changes — including while the next
	// debounce is still pending, or after the filters are cleared entirely.
	const filterRequestRef = useRef(0);

	const hasActiveFilters = Boolean(filterType || filterStatus || filterTags.trim());

	// PROJ-514: discover any non-well-known `type` values present in the workspace so
	// the sidebar dropdown can offer them, derived from the tree useWikiTree already
	// fetched (getWikiTree now selects `type`) instead of a second, unfiltered fetch.
	const typeOptions = useMemo(() => buildTypeFilterOptions(collectTreeTypes(pageTree)), [pageTree]);

	useEffect(() => {
		if (!hasActiveFilters || !projectId) {
			setFilteredResults([]);
			// A request dropped by the previous run's cleanup never clears this itself.
			setFilteredLoading(false);
			return;
		}
		setFilteredLoading(true);
		const timer = setTimeout(async () => {
			const ticket = ++filterRequestRef.current;
			try {
				const qs = new URLSearchParams();
				appendWikiFilterParams(qs, { projectId, filterType, filterStatus, filterTags });
				const data = await apiFetch<WikiListItem[]>(`/api/wiki?${qs}`, { workspaceSlug });
				if (ticket !== filterRequestRef.current) return;
				setFilteredResults(Array.isArray(data) ? data : []);
			} catch {
				// non-fatal
			} finally {
				if (ticket === filterRequestRef.current) setFilteredLoading(false);
			}
		}, 300);
		return () => {
			clearTimeout(timer);
			filterRequestRef.current++;
		};
	}, [filterType, filterStatus, filterTags, workspaceSlug, projectId, hasActiveFilters]);

	return {
		filterType,
		setFilterType,
		filterStatus,
		setFilterStatus,
		filterTags,
		setFilterTags,
		filteredResults,
		filteredLoading,
		hasActiveFilters,
		typeOptions,
	};
}

function useWikiSearch(
	workspaceSlug: string | undefined,
	projectId: string | undefined,
	filters: Readonly<{ filterType: string; filterStatus: string; filterTags: string }>
) {
	const [searchQuery, setSearchQuery] = useState("");
	const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
	const [searchLoading, setSearchLoading] = useState(false);
	const { filterType, filterStatus, filterTags } = filters;
	// PROJ-805: same stale-response guard as useWikiFilters above — a slow response for
	// an earlier query could otherwise overwrite a faster, newer one's results, or
	// repopulate the list after the query was cleared. Cleanup advances the ticket too.
	const searchRequestRef = useRef(0);

	useEffect(() => {
		if (!searchQuery.trim() || !projectId) {
			setSearchResults([]);
			// A request dropped by the previous run's cleanup never clears this itself.
			setSearchLoading(false);
			return;
		}
		setSearchLoading(true);
		const timer = setTimeout(async () => {
			const ticket = ++searchRequestRef.current;
			try {
				const qs = new URLSearchParams({ q: searchQuery });
				appendWikiFilterParams(qs, { projectId, filterType, filterStatus, filterTags });
				const data = await apiFetch<SearchResult[]>(`/api/wiki/search?${qs}`, { workspaceSlug });
				if (ticket !== searchRequestRef.current) return;
				setSearchResults(Array.isArray(data) ? data : []);
			} catch {
				// non-fatal
			} finally {
				if (ticket === searchRequestRef.current) setSearchLoading(false);
			}
		}, 300);
		return () => {
			clearTimeout(timer);
			searchRequestRef.current++;
		};
	}, [searchQuery, workspaceSlug, projectId, filterType, filterStatus, filterTags]);

	return { searchQuery, setSearchQuery, searchResults, searchLoading };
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

function useWikiPageData(workspaceSlug: string | undefined, slug: string) {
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
function useWikiPageMeta(page: WikiPageData | null) {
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
function useRenderedPageHtml(
	content: string | undefined,
	wikiPages: ReadonlyArray<{ title: string; slug: string }>,
	title?: string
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
	// titleMapKey stands in for wikiPages as the dependency (see above); the ref only
	// carries the matching array into the parse.
	return useMemo(() => {
		if (content === undefined) return "";
		return renderMdWithWikilinks(
			stripLeadingTitle(stripFrontmatter(content), title),
			pagesRef.current
		);
	}, [content, titleMapKey, title]);
}

function useTableOfContents(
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

function useHashScroll(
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

function useWikiAttachments(workspaceSlug: string | undefined, page: WikiPageData | null) {
	const [attachments, setAttachments] = useState<Attachment[]>([]);
	const [uploadFormOpen, setUploadFormOpen] = useState(false);
	const [uploadFile, setUploadFile] = useState<File | null>(null);
	const [uploading, setUploading] = useState(false);
	const [uploadError, setUploadError] = useState<UiError | null>(null);

	const fetchAttachments = useCallback(
		async (pageId: string) => {
			try {
				const qs = new URLSearchParams({ entityType: "wiki_page", entityId: pageId });
				const data = await apiFetch<Attachment[]>(`/api/files?${qs}`, { workspaceSlug });
				setAttachments(Array.isArray(data) ? data : []);
			} catch {
				// non-fatal
			}
		},
		[workspaceSlug]
	);

	useEffect(() => {
		if (page?.id) fetchAttachments(page.id);
	}, [page?.id, fetchAttachments]);

	async function uploadAttachment() {
		if (!uploadFile || !page) return;
		setUploading(true);
		setUploadError(null);
		try {
			const form = new FormData();
			form.append("file", uploadFile);
			form.append("entityType", "wiki_page");
			form.append("entityId", page.id);
			await apiFetch("/api/files", { workspaceSlug, method: "POST", body: form });
			setUploadFile(null);
			setUploadFormOpen(false);
			await fetchAttachments(page.id);
		} catch (e) {
			setUploadError(String(e));
		} finally {
			setUploading(false);
		}
	}

	function cancelUpload() {
		setUploadFormOpen(false);
		setUploadFile(null);
		setUploadError(null);
	}

	// PROJ-876: a failed delete is shown (via the attachments panel's alert line), not
	// swallowed; a successful one refreshes the list.
	async function deleteAttachment(attachmentId: string) {
		if (!page) return;
		setUploadError(null);
		try {
			await apiFetch(`/api/files/${attachmentId}`, { workspaceSlug, method: "DELETE" });
		} catch (e) {
			setUploadFormOpen(true);
			setUploadError(messageRef("wiki.deleteAttachmentFailed", { error: String(e) }));
			return;
		}
		await fetchAttachments(page.id);
	}

	// PROJ-494: paste/drag-drop image upload, passed to MarkdownEditor as onImageFile.
	// Reuses the same upload endpoint as the "Attach file" form above — an inline image is
	// just an attachment that also gets a markdown ref auto-inserted. Returns a URL carrying
	// `?workspace=` so the <img> tag rendering it (a plain browser subresource load, no
	// custom headers) can still resolve the workspace — see middleware/workspace.ts.
	async function uploadInlineImage(file: File): Promise<string | null> {
		if (!page) return null;
		try {
			const form = new FormData();
			form.append("file", file);
			form.append("entityType", "wiki_page");
			form.append("entityId", page.id);
			const result = await apiFetch<{ id: string }>("/api/files", {
				workspaceSlug,
				method: "POST",
				body: form,
			});
			await fetchAttachments(page.id);
			const qs = workspaceSlug ? `?workspace=${encodeURIComponent(workspaceSlug)}` : "";
			return `/api/files/${result.id}${qs}`;
		} catch {
			return null;
		}
	}

	return {
		attachments,
		uploadFormOpen,
		setUploadFormOpen,
		uploadFile,
		setUploadFile,
		uploading,
		uploadError,
		uploadAttachment,
		cancelUpload,
		deleteAttachment,
		uploadInlineImage,
	};
}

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
		body: { title: editTitle, content: editContent, baseRevisionId },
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

function wikiSaveErrorMessage(e: unknown): UiError {
	if (isWikiSaveConflict(e)) {
		return messageRef("wiki.saveConflict");
	}
	return messageRef("wiki.saveFailed", { error: String(e) });
}

function useWikiEditing(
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

// PROJ-492 (R10): one-click restore is a client-side convenience — it reads the old
// revision's content, then resubmits it through the SAME update_wiki_page write path as
// a normal edit (baseRevisionId + summary), so it gets ordinary optimistic-locking/
// frontmatter/FTS/link-reindex treatment for free and creates a new revision rather than
// rewriting history. No dedicated restore endpoint.
type Ask = ReturnType<typeof useConfirm>["ask"];

function useWikiRestore(
	workspaceSlug: string | undefined,
	page: WikiPageData | null,
	latestRevisionId: string | null | undefined,
	fetchPage: (s: string) => Promise<void>,
	fetchRevisions: (s: string) => Promise<void>,
	editing: boolean,
	ask: Ask,
	setActionError: (error: ActionError | null) => void
) {
	const [restoringId, setRestoringId] = useState<string | null>(null);

	async function restore(revision: WikiRevision) {
		if (!page) return;
		// PROJ-808: the Restore button is disabled while editing, but guard the action
		// itself too — restoring mid-edit races the edit's own save against this PUT,
		// and whichever lands second 409s against a revision it created itself.
		if (editing) return;
		const when = formatDateTime(revision.created_at);
		const ok = await ask({
			title: t("wiki.restoreRevisionTitle"),
			confirmLabel: t("wiki.restore"),
			tone: "primary",
			message: t("wiki.restoreRevisionMessage", { date: when }),
		});
		if (!ok) return;
		setActionError(null);
		setRestoringId(revision.id);
		try {
			const old = await apiFetch<{ content: string }>(
				`/api/wiki/${encodeURIComponent(page.slug)}/revisions/${revision.id}`,
				{ workspaceSlug }
			);
			await apiFetch(`/api/wiki/${encodeURIComponent(page.slug)}`, {
				method: "PUT",
				workspaceSlug,
				body: {
					content: old.content,
					baseRevisionId: latestRevisionId ?? null,
					summary: t("wiki.restoredSummary", { date: when }),
				},
			});
			await fetchPage(page.slug);
			await fetchRevisions(page.slug);
		} catch (e) {
			if (String(e).endsWith("failed: 409")) {
				setActionError({ at: revision.id, message: messageRef("wiki.restoreConflict") });
			} else {
				setActionError({
					at: revision.id,
					message: messageRef("wiki.restoreFailed", { error: String(e) }),
				});
			}
		} finally {
			setRestoringId(null);
		}
	}

	return { restoringId, restore };
}

// PROJ-237: re-parent a page from the page menu. Backend validation (cycle guard,
// workspace scoping) already exists on PUT /api/wiki/:slug — this is UI-only.
function useMovePage(
	workspaceSlug: string | undefined,
	page: WikiPageData | null,
	fetchPage: (s: string) => Promise<void>,
	fetchTree: () => Promise<void>
) {
	const [moving, setMoving] = useState(false);
	const [moveTargetId, setMoveTargetId] = useState("");
	const [moveSaving, setMoveSaving] = useState(false);
	const [moveError, setMoveError] = useState<UiError | null>(null);

	function startMove() {
		if (!page) return;
		setMoveTargetId(page.parent_id ?? "");
		setMoveError(null);
		setMoving(true);
	}

	function cancelMove() {
		setMoving(false);
		setMoveError(null);
	}

	async function submitMove() {
		if (!page) return;
		setMoveSaving(true);
		setMoveError(null);
		try {
			await apiFetch(`/api/wiki/${encodeURIComponent(page.slug)}`, {
				method: "PUT",
				workspaceSlug,
				body: { parentId: moveTargetId || null },
			});
			setMoving(false);
			await fetchTree();
			await fetchPage(page.slug);
		} catch (e) {
			setMoveError(messageRef("wiki.moveFailed", { error: String(e) }));
		} finally {
			setMoveSaving(false);
		}
	}

	return {
		moving,
		moveTargetId,
		setMoveTargetId,
		moveSaving,
		moveError,
		startMove,
		cancelMove,
		submitMove,
	};
}

// PROJ-489 (R7): stamps verified_at/verified_by (server resolves the CALLING user's
// identity — nothing to pass here) and refetches the page so the header reflects the
// new freshness state immediately.
function useWikiVerify(
	workspaceSlug: string | undefined,
	page: WikiPageData | null,
	fetchPage: (s: string) => Promise<void>
) {
	const [verifying, setVerifying] = useState(false);
	const [verifyError, setVerifyError] = useState<UiError | null>(null);

	async function verifyPage() {
		if (!page) return;
		setVerifying(true);
		setVerifyError(null);
		try {
			await apiFetch(`/api/wiki/${encodeURIComponent(page.slug)}/verify`, {
				method: "POST",
				workspaceSlug,
			});
			await fetchPage(page.slug);
		} catch (e) {
			setVerifyError(messageRef("wiki.verifyFailed", { error: String(e) }));
		} finally {
			setVerifying(false);
		}
	}

	return { verifying, verifyError, verifyPage };
}

function useCreatePageForm(
	workspaceSlug: string | undefined,
	projectId: string,
	fetchTree: () => Promise<void>
) {
	const [creating, setCreating] = useState(false);
	const [createTitle, setCreateTitle] = useState("");
	const [createSlug, setCreateSlug] = useState("");
	const [createContent, setCreateContent] = useState("");
	const [createParentId, setCreateParentId] = useState<string | null>(null);
	const [createError, setCreateError] = useState<UiError | null>(null);
	const [createSaving, setCreateSaving] = useState(false);
	const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
	// PROJ-491 (R9): "" means no template selected — content is edited freely. Selecting a
	// template seeds content from create_wiki_page's templateSlug (server-side, mutually
	// exclusive with content) rather than duplicating the strip-template-flag logic here.
	const [createTemplateSlug, setCreateTemplateSlug] = useState("");

	useEffect(() => {
		const prefilledTitle = new URLSearchParams(window.location.search).get("createTitle");
		if (prefilledTitle) {
			setCreating(true);
			setCreateTitle(prefilledTitle);
			setCreateSlug(slugify(prefilledTitle));
		}
	}, []);

	function startCreate(parentId: string | null = null) {
		setCreating(true);
		setCreateTitle("");
		setCreateSlug("");
		setCreateContent("");
		setCreateParentId(parentId);
		setCreateError(null);
		setSlugManuallyEdited(false);
		setCreateTemplateSlug("");
	}

	function cancelCreate() {
		setCreating(false);
		setCreateError(null);
	}

	function onCreateTitleChange(v: string) {
		setCreateTitle(v);
		if (!slugManuallyEdited) setCreateSlug(slugify(v));
	}

	function onCreateSlugChange(v: string) {
		setCreateSlug(v);
		setSlugManuallyEdited(true);
	}

	function onCreateTemplateChange(v: string) {
		setCreateTemplateSlug(v);
		if (v) setCreateContent("");
	}

	async function submitCreate(): Promise<string | undefined> {
		if (!createTitle.trim()) {
			setCreateError(messageRef("wiki.titleRequired"));
			return;
		}
		if (!projectId) {
			setCreateError(messageRef("wiki.chooseProjectFirst"));
			return;
		}
		const finalSlug = createSlug.trim() || slugify(createTitle);
		setCreateSaving(true);
		setCreateError(null);
		try {
			const created = await apiFetch<{ id: string; slug: string }>("/api/wiki", {
				method: "POST",
				workspaceSlug,
				body: {
					title: createTitle.trim(),
					...(finalSlug ? { slug: finalSlug } : {}),
					...(createTemplateSlug
						? { templateSlug: createTemplateSlug }
						: { content: createContent }),
					projectId,
					...(createParentId ? { parentId: createParentId } : {}),
				},
			});
			await fetchTree();
			return created.slug;
		} catch (e) {
			setCreateError(messageRef("wiki.createFailed", { error: String(e) }));
		} finally {
			setCreateSaving(false);
		}
	}

	return {
		creating,
		setCreating,
		createTitle,
		createSlug,
		createContent,
		setCreateContent,
		createParentId,
		createError,
		createSaving,
		createTemplateSlug,
		startCreate,
		cancelCreate,
		onCreateTitleChange,
		onCreateSlugChange,
		onCreateTemplateChange,
		submitCreate,
	};
}

function wikiIndexPath(projectId: string): string {
	return projectId ? `/wiki?projectId=${encodeURIComponent(projectId)}` : "/wiki";
}

function createWikiActions(
	args: Readonly<{
		workspaceSlug: string | undefined;
		projectId: string;
		page: WikiPageData | null;
		fetchTree: () => Promise<void>;
		setSlug: (s: string) => void;
		setCreating: (v: boolean) => void;
		setEditing: (v: boolean) => void;
		flushDraftNow: () => void;
		setPage: (p: WikiPageData | null) => void;
		setError: (e: string | null) => void;
		setToc: (t: TocItem[]) => void;
		rawStartCreate: (parentId: string | null) => void;
		rawSubmitCreate: () => Promise<string | undefined>;
		cancelMove: () => void;
		// PROJ-807: shown after a successful delete, with an Undo action that calls the
		// existing trash-undelete endpoint. null dismisses whatever toast is showing.
		showUndoToast: (toast: UndoToast | null) => void;
		ask: Ask;
		setActionError: (error: ActionError | null) => void;
	}>
) {
	const {
		workspaceSlug,
		projectId,
		page,
		fetchTree,
		setSlug,
		setCreating,
		setEditing,
		setPage,
		setError,
		setToc,
		cancelMove,
		showUndoToast,
		ask,
		setActionError,
	} = args;

	// PROJ-800: flush the pending draft explicitly before clearing page state. Leaving
	// edit mode and setPage(null) land in one render, so the autosave hook's leave-flush
	// would otherwise see no page and drop the last second of typing.
	function showSlug(s: string) {
		args.flushDraftNow();
		setCreating(false);
		setEditing(false);
		setPage(null);
		setError(null);
		setToc([]);
		setSlug(s);
		cancelMove();
	}

	function navigateTo(s: string) {
		showSlug(s);
		history.pushState(null, "", s ? `/wiki/${encodeURIComponent(s)}` : wikiIndexPath(projectId));
	}

	function startCreate(parentId: string | null = null) {
		setEditing(false);
		args.cancelMove();
		args.rawStartCreate(parentId);
	}

	async function submitCreate() {
		const createdSlug = await args.rawSubmitCreate();
		if (createdSlug) navigateTo(createdSlug);
	}

	async function deletePage() {
		if (!page) return;
		// PROJ-807: the backend soft-deletes into a 30-day trash (undeleteWikiPage) —
		// this used to claim the opposite.
		const ok = await ask({
			title: t("wiki.deletePageTitle"),
			confirmLabel: t("common.delete"),
			message: t("wiki.deletePageMessage", { title: page.title }),
		});
		if (!ok) return;
		setActionError(null);
		const deletedPage = page;
		try {
			// cascade=true trashes the children together with the page under one
			// trash_batch_id — which is what the dialog promises, and what lets Undo bring
			// the whole subtree back. Without it the API re-parents the children one level
			// up instead, and undelete could only restore the page on its own.
			await apiFetch(`/api/wiki/${encodeURIComponent(page.slug)}?cascade=true`, {
				method: "DELETE",
				workspaceSlug,
			});
			setPage(null);
			setSlug("");
			history.pushState(null, "", wikiIndexPath(projectId));
			await fetchTree();
			showUndoToast({
				message: t("wiki.movedToTrash", { title: deletedPage.title }),
				undo: async () => (await undeleteWikiPage(deletedPage.id, workspaceSlug)).slug,
				afterUndo: async (restoredSlug) => {
					navigateTo(restoredSlug || deletedPage.slug);
					await fetchTree();
				},
			});
		} catch (e) {
			setActionError({
				at: "delete",
				message: messageRef("wiki.deleteFailed", { error: String(e) }),
			});
		}
	}

	return { navigateTo, showSlug, startCreate, submitCreate, deletePage };
}

const WIKI_PAGE_STYLES = `
	.wiki-link-broken {
		color: var(--text-muted);
		text-decoration: underline;
		text-decoration-style: dashed;
		text-underline-offset: 2px;
	}
	.wiki-link-broken a {
		font-size: 0.8em;
		margin-left: 0.2em;
		color: var(--text-muted);
		text-decoration: none;
		border: 1px solid var(--border);
		border-radius: 3px;
		padding: 0 3px;
	}
	.wiki-link-broken a:hover {
		color: var(--accent);
		border-color: var(--accent);
	}
	/* PROJ-612: renderMdWithWikilinks (markdown.ts) wraps every rendered <table> in
	 * a .table-scroll div (PROJ-605), but this page never defined the scroll rule
	 * for it — unlike IssueDetailParts.tsx and share/view.astro, a wide table here
	 * had no horizontal scroll boundary at all. */
	.prose .table-scroll {
		overflow-x: auto;
	}
	@media (max-width: 640px) {
		.wiki-breadcrumb button {
			max-width: 8rem;
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
		}
	}

	/* PROJ-664: the page tree/filters sidebar becomes an off-canvas drawer below
	 * 640px instead of stacking full-width above the article — mirrors the
	 * app-wide sidebar drawer in Base.astro (hamburger + overlay + transform),
	 * scoped here to the wiki page tree only. The trigger button's presence is
	 * gated in JS (useIsMobileViewport), not CSS display:none — matchMedia is
	 * mockable in tests, but jsdom's own @media evaluation isn't. */
	.wiki-drawer-trigger {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		min-height: 44px;
		margin: 0.5rem 0.5rem 0;
		padding: 0.5rem 0.75rem;
		border: 1px solid var(--border);
		border-radius: 6px;
		background: var(--surface);
		color: var(--text-base);
		font-size: 0.875rem;
		cursor: pointer;
	}
	.wiki-drawer-overlay { display: none; }
	@media (max-width: 640px) {
		.wiki-sidebar {
			position: fixed;
			top: var(--topbar-height, 0px);
			left: 0;
			bottom: 0;
			width: min(82vw, 280px);
			max-width: 280px;
			transform: translateX(-100%);
			/* PROJ-806: translateX alone leaves the closed drawer keyboard/screen-reader
			   reachable (it's still in the layout, just off-screen) — visibility:hidden
			   (paired with the inert attribute set in JS below) takes it out of both. */
			visibility: hidden;
			/* Delay the switch to hidden until the slide-out has finished, or the drawer
			   vanishes instantly on close instead of sliding away. */
			transition: transform 0.22s ease, visibility 0s linear 0.22s;
			z-index: 105;
			box-shadow: none;
		}
		.wiki-sidebar.wiki-sidebar-open {
			transform: translateX(0);
			visibility: visible;
			/* …but become visible immediately on open, so the slide-in is seen. */
			transition: transform 0.22s ease, visibility 0s linear 0s;
			box-shadow: var(--elevation-lg);
		}
		.wiki-drawer-overlay {
			display: block;
			position: fixed;
			inset: 0;
			background: rgba(0, 0, 0, 0.45);
			opacity: 0;
			pointer-events: none;
			transition: opacity 0.22s ease;
			z-index: 104;
		}
		.wiki-drawer-overlay.wiki-drawer-overlay-open {
			opacity: 1;
			pointer-events: auto;
		}
	}

	/* PROJ-664: action row no longer force-shrinks the title on mobile — the
	 * overflow menu keeps it to two buttons (Edit + ⋯), so it can wrap onto
	 * its own line instead of crushing the h1. */
	@media (max-width: 640px) {
		.wiki-page-header {
			flex-wrap: wrap;
		}
	}

	.page-action-menu-item {
		display: block;
		width: 100%;
		text-align: left;
		padding: 0.5rem 0.75rem;
		min-height: 44px;
		border: none;
		background: none;
		color: var(--text-base);
		font-size: 0.875rem;
		cursor: pointer;
		border-radius: 4px;
	}
	.page-action-menu-item:hover { background: var(--surface); }
	.page-action-menu-item-danger { color: var(--danger-text); }
`;

// PROJ-664: owns the off-canvas page-tree drawer's open state, Esc-to-close,
// reset-on-resize-past-breakpoint, and a focus trap scoped to when the drawer
// is actually acting as a drawer (mobile) — on desktop the sidebar stays in
// normal flow, so trapping focus there would break ordinary tabbing.
function useWikiSidebarDrawer() {
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const sidebarRef = useRef<HTMLElement>(null);

	const close = useCallback(() => setOpen(false), []);

	useEffect(() => {
		if (!open) return;
		function onKeyDown(e: KeyboardEvent) {
			if (e.key === "Escape") close();
		}
		document.addEventListener("keydown", onKeyDown);
		const mq = window.matchMedia("(min-width: 641px)");
		const onGrow = (e: MediaQueryListEvent) => {
			if (e.matches) close();
		};
		mq.addEventListener("change", onGrow);
		return () => {
			document.removeEventListener("keydown", onKeyDown);
			mq.removeEventListener("change", onGrow);
		};
	}, [open, close]);

	// PROJ-806: this effect also fires on mount (effects always run after the first
	// render, `open` "changing" from nothing to its initial value), which used to move
	// focus to the "Pages" trigger button on every mobile page load even though the
	// user never opened or closed anything. Only actual open/close transitions —
	// something the person did — should move focus.
	const isFirstRenderRef = useRef(true);
	useEffect(() => {
		const isFirstRender = isFirstRenderRef.current;
		isFirstRenderRef.current = false;
		if (isFirstRender) return;
		if (!window.matchMedia(WIKI_MOBILE_QUERY).matches) return;
		if (open) {
			sidebarRef.current
				?.querySelector<HTMLElement>(
					'a, button, input, select, textarea, [tabindex]:not([tabindex="-1"])'
				)
				?.focus();
		} else {
			triggerRef.current?.focus();
		}
	}, [open]);

	useEffect(() => {
		if (!open) return;
		function onTrapTab(e: KeyboardEvent) {
			if (e.key !== "Tab") return;
			if (!window.matchMedia(WIKI_MOBILE_QUERY).matches) return;
			const container = sidebarRef.current;
			if (!container) return;
			const focusables = Array.from(
				container.querySelectorAll<HTMLElement>(
					'a, button, input, select, textarea, [tabindex]:not([tabindex="-1"])'
				)
			).filter((el) => !el.hasAttribute("disabled"));
			if (focusables.length === 0) return;
			const first = focusables[0];
			const last = focusables[focusables.length - 1];
			if (e.shiftKey && document.activeElement === first) {
				e.preventDefault();
				last.focus();
			} else if (!e.shiftKey && document.activeElement === last) {
				e.preventDefault();
				first.focus();
			}
		}
		document.addEventListener("keydown", onTrapTab);
		return () => document.removeEventListener("keydown", onTrapTab);
	}, [open]);

	return { open, setOpen, close, triggerRef, sidebarRef };
}

function WikiPageShell(
	props: Readonly<{
		workspaceSlug: string | undefined;
		projectId: string;
		searchQuery: string;
		onSearchQueryChange: (v: string) => void;
		searchResults: SearchResult[];
		searchLoading: boolean;
		treeLoading: boolean;
		pageTree: TreeNode[];
		slug: string;
		onNavigate: (slug: string) => void;
		onCreate: () => void;
		filters: ReturnType<typeof useWikiFilters>;
		stale: ReturnType<typeof useWikiStalePages>;
		mainContentProps: {
			creating: boolean;
			createProps: CreateFormProps;
			slug: string;
			loading: boolean;
			error: string | null;
			page: WikiPageData | null;
			articleProps: Omit<PageArticleProps, "page">;
		};
	}>
) {
	const drawer = useWikiSidebarDrawer();
	const isMobile = useIsMobileViewport();
	// PROJ-664: picking a page or starting a create must close the drawer, or
	// tapping a page in the tree leaves the drawer covering the page just opened.
	const navigateAndClose = useCallback(
		(s: string) => {
			drawer.close();
			props.onNavigate(s);
		},
		[drawer.close, props.onNavigate]
	);
	const createAndClose = useCallback(() => {
		drawer.close();
		props.onCreate();
	}, [drawer.close, props.onCreate]);

	return (
		<div class="flex min-h-screen max-sm:flex-col">
			<style>{WIKI_PAGE_STYLES}</style>
			{isMobile && (
				<button
					type="button"
					ref={drawer.triggerRef}
					class="wiki-drawer-trigger"
					aria-expanded={drawer.open}
					aria-controls="wiki-page-tree"
					onClick={() => drawer.setOpen((o) => !o)}
				>
					<Bars3Icon className="h-4 w-4" aria-hidden="true" />
					{t("wiki.pagesButton")}
				</button>
			)}
			<div
				class={`wiki-drawer-overlay ${drawer.open ? "wiki-drawer-overlay-open" : ""}`}
				aria-hidden="true"
				onClick={drawer.close}
			/>
			<WikiSidebar
				workspaceSlug={props.workspaceSlug}
				projectId={props.projectId}
				searchQuery={props.searchQuery}
				onSearchQueryChange={props.onSearchQueryChange}
				searchResults={props.searchResults}
				searchLoading={props.searchLoading}
				treeLoading={props.treeLoading}
				pageTree={props.pageTree}
				slug={props.slug}
				onNavigate={navigateAndClose}
				onCreate={createAndClose}
				filterType={props.filters.filterType}
				onFilterTypeChange={props.filters.setFilterType}
				typeOptions={props.filters.typeOptions}
				filterStatus={props.filters.filterStatus}
				onFilterStatusChange={props.filters.setFilterStatus}
				filterTags={props.filters.filterTags}
				onFilterTagsChange={props.filters.setFilterTags}
				hasActiveFilters={props.filters.hasActiveFilters}
				filteredResults={props.filters.filteredResults}
				filteredLoading={props.filters.filteredLoading}
				staleOpen={props.stale.staleOpen}
				onToggleStale={props.stale.setStaleOpen}
				stalePages={props.stale.stalePages}
				staleLoading={props.stale.staleLoading}
				drawerOpen={drawer.open}
				isMobile={isMobile}
				sidebarRef={drawer.sidebarRef}
			/>

			<div class="flex-1 p-8 max-sm:p-4 min-w-0">
				<WikiMainContent {...props.mainContentProps} />
			</div>
		</div>
	);
}

function deriveWikiPageState(
	pageData: ReturnType<typeof useWikiPageData>,
	pageMap: Record<string, FlatEntry>,
	// PROJ-860: passed in (memoised on [pageMap]) rather than recomputed here, so its
	// identity stays stable across renders this function runs on but pageMap doesn't change.
	wikiPages: readonly FlatEntry[],
	editState: ReturnType<typeof useWikiEditing>,
	createForm: ReturnType<typeof useCreatePageForm>,
	toc: readonly TocItem[]
) {
	const latestRevision = pageData.revisions[0] ?? null;
	// Breadcrumbs for current page (PROJ-114)
	const breadcrumbs = pageData.page ? getBreadcrumbs(pageData.page.id, pageMap) : [];
	// ToC sidebar (PROJ-113) — only when viewing page, ≥3 headings
	const showToc = !editState.editing && !createForm.creating && toc.length >= 3;
	const createParentTitle = createForm.createParentId
		? (pageMap[createForm.createParentId]?.title ?? null)
		: null;
	const moveOptions: SelectOption[] = [
		{ value: "", label: t("wiki.noParent") },
		...wikiPages
			.filter((p) => p.id !== pageData.page?.id)
			.map((p) => ({ value: p.id, label: p.title })),
	];
	return { latestRevision, breadcrumbs, showToc, createParentTitle, moveOptions };
}

function buildCreateFormProps(
	create: Readonly<{
		createParentTitle: string | null;
		createTitle: string;
		createSlug: string;
		createContent: string;
		createError: UiError | null;
		createSaving: boolean;
		templates: TemplateOption[];
		createTemplateSlug: string;
		onCreateTitleChange: (v: string) => void;
		onCreateSlugChange: (v: string) => void;
		setCreateContent: (v: string) => void;
		onCreateTemplateChange: (v: string) => void;
		submitCreate: () => void;
		cancelCreate: () => void;
	}>
): CreateFormProps {
	return {
		parentTitle: create.createParentTitle,
		title: create.createTitle,
		slug: create.createSlug,
		content: create.createContent,
		error: create.createError,
		saving: create.createSaving,
		templates: create.templates,
		templateSlug: create.createTemplateSlug,
		onTitleChange: create.onCreateTitleChange,
		onSlugChange: create.onCreateSlugChange,
		onContentChange: create.setCreateContent,
		onTemplateChange: create.onCreateTemplateChange,
		onSubmit: create.submitCreate,
		onCancel: create.cancelCreate,
	};
}

function buildArticleProps(
	article: Readonly<{
		breadcrumbs: FlatEntry[];
		navigateTo: (slug: string) => void;
		showToc: boolean;
		toc: TocItem[];
		activeHeadingId: string;
		setContentRef: (node: HTMLDivElement | null) => void;
		editing: boolean;
		editTitle: string;
		setEditTitle: (v: string) => void;
		saving: boolean;
		save: () => void;
		cancelEdit: () => void;
		startEdit: () => void;
		startCreate: (parentId: string | null) => void;
		deletePage: () => void;
		onVerify: () => void;
		verifying: boolean;
		verifyError: UiError | null;
		latestRevision: WikiRevision | null;
		saveError: UiError | null;
		overwriteWithMine: (() => void) | null;
		draftBanner: ServerDraft | null;
		draftWarning: string | null;
		restoreDraft: () => void;
		discardDraft: () => void;
		editContent: string;
		setEditContent: (v: string) => void;
		renderedHtml: string;
		revisions: WikiRevision[];
		showHistory: boolean;
		setShowHistory: (updater: (h: boolean) => boolean) => void;
		onRestoreRevision: (revision: WikiRevision) => void;
		restoringRevisionId: string | null;
		attach: ReturnType<typeof useWikiAttachments>;
		workspaceSlug: string | undefined;
		move: ReturnType<typeof useMovePage>;
		moveOptions: SelectOption[];
	}>
): Omit<PageArticleProps, "page"> {
	return {
		breadcrumbs: article.breadcrumbs,
		onNavigate: article.navigateTo,
		showToc: article.showToc,
		toc: article.toc,
		activeHeadingId: article.activeHeadingId,
		setContentRef: article.setContentRef,
		editing: article.editing,
		editTitle: article.editTitle,
		onEditTitleChange: article.setEditTitle,
		saving: article.saving,
		onSave: article.save,
		onCancelEdit: article.cancelEdit,
		onStartEdit: article.startEdit,
		onStartCreateChild: article.startCreate,
		onDelete: article.deletePage,
		onVerify: article.onVerify,
		verifying: article.verifying,
		verifyError: article.verifyError,
		latestRevision: article.latestRevision,
		saveError: article.saveError,
		onOverwriteWithMine: article.overwriteWithMine,
		draftBanner: article.draftBanner,
		draftWarning: article.draftWarning,
		onRestoreDraft: article.restoreDraft,
		onDiscardDraft: article.discardDraft,
		editContent: article.editContent,
		onEditContentChange: article.setEditContent,
		renderedHtml: article.renderedHtml,
		revisions: article.revisions,
		showHistory: article.showHistory,
		onToggleHistory: () => article.setShowHistory((h) => !h),
		onRestoreRevision: article.onRestoreRevision,
		restoringRevisionId: article.restoringRevisionId,
		attachments: article.attach.attachments,
		workspaceSlug: article.workspaceSlug,
		uploadFormOpen: article.attach.uploadFormOpen,
		uploadFile: article.attach.uploadFile,
		uploading: article.attach.uploading,
		uploadError: article.attach.uploadError,
		onToggleUploadForm: article.attach.setUploadFormOpen,
		onFileChange: article.attach.setUploadFile,
		onUpload: article.attach.uploadAttachment,
		onCancelUpload: article.attach.cancelUpload,
		onDeleteAttachment: article.attach.deleteAttachment,
		onUploadInlineImage: article.attach.uploadInlineImage,
		moving: article.move.moving,
		moveOptions: article.moveOptions,
		moveTargetId: article.move.moveTargetId,
		moveSaving: article.move.moveSaving,
		moveError: article.move.moveError,
		onStartMove: article.move.startMove,
		onMoveTargetChange: article.move.setMoveTargetId,
		onSubmitMove: article.move.submitMove,
		onCancelMove: article.move.cancelMove,
	};
}

function useWikiPageState(
	workspaceSlug: string | undefined,
	projectIdProp: string | undefined,
	slugProp: string | undefined
) {
	const { ask, dialog: confirmDialog } = useConfirm();
	const [actionError, setActionError] = useState<ActionError | null>(null);
	const gate = useAccessGate(workspaceSlug);
	const { slug, setSlug } = useWikiUrlState(slugProp);
	// An error belongs to the page it happened on.
	useEffect(() => setActionError(null), [slug]);
	const pageData = useWikiPageData(workspaceSlug, slug);
	const scope = useWikiScope(
		workspaceSlug,
		projectIdProp,
		!slug || pageData.error ? null : (pageData.page ?? undefined),
		slug
	);
	const projectId = scope ?? "";
	useRecordProjectView(workspaceSlug, projectId);
	// PROJ-807: the "moved to trash" Undo toast shown after a delete.
	const [undoToast, setUndoToast] = useState<UndoToast | null>(null);
	const { pageTree, pageMap, treeLoading, fetchTree } = useWikiTree(workspaceSlug, scope);
	const filters = useWikiFilters(workspaceSlug, scope, pageTree);
	const stale = useWikiStalePages(workspaceSlug, scope);
	const { searchQuery, setSearchQuery, searchResults, searchLoading } = useWikiSearch(
		workspaceSlug,
		scope,
		{
			filterType: filters.filterType,
			filterStatus: filters.filterStatus,
			filterTags: filters.filterTags,
		}
	);

	// PROJ-860: stable array identity across renders that don't touch the tree, so this
	// can be a `useRenderedPageHtml`/`useMemo` dependency instead of invalidating on
	// every keystroke elsewhere in the page.
	const wikiPages = useMemo(() => Object.values(pageMap), [pageMap]);

	useLegacyQuerySlugRedirect(pageData.page?.slug, slug);
	useWikiPageMeta(pageData.page);
	const renderedHtml = useRenderedPageHtml(pageData.page?.content, wikiPages, pageData.page?.title);
	const { toc, setToc, activeHeadingId } = useTableOfContents(
		pageData.page,
		pageData.contentRef,
		renderedHtml,
		pageData.contentMountToken,
		workspaceSlug
	);
	useHashScroll(toc, pageData.contentRef, pageData.page?.slug);
	const attach = useWikiAttachments(workspaceSlug, pageData.page);
	const editState = useWikiEditing(
		workspaceSlug,
		pageData.page,
		pageData.fetchPage,
		pageData.fetchRevisions,
		pageData.revisionsLoaded ? (pageData.revisions[0]?.id ?? null) : undefined
	);
	const createForm = useCreatePageForm(workspaceSlug, projectId, fetchTree);
	const wikiTemplates = useWikiTemplates(workspaceSlug, createForm.creating, projectId);
	const move = useMovePage(workspaceSlug, pageData.page, pageData.fetchPage, fetchTree);
	const verify = useWikiVerify(workspaceSlug, pageData.page, pageData.fetchPage);
	const restoreState = useWikiRestore(
		workspaceSlug,
		pageData.page,
		pageData.revisionsLoaded ? (pageData.revisions[0]?.id ?? null) : undefined,
		pageData.fetchPage,
		pageData.fetchRevisions,
		editState.editing,
		ask,
		setActionError
	);

	return {
		ask,
		confirmDialog,
		actionError,
		setActionError,
		gate,
		slug,
		setSlug,
		projectId,
		pageTree,
		pageMap,
		treeLoading,
		fetchTree,
		filters,
		stale,
		searchQuery,
		setSearchQuery,
		searchResults,
		searchLoading,
		pageData,
		wikiPages,
		renderedHtml,
		toc,
		setToc,
		activeHeadingId,
		attach,
		editState,
		createForm,
		wikiTemplates,
		move,
		verify,
		restoreState,
		undoToast,
		setUndoToast,
	};
}

function assembleWikiPageProps(state: ReturnType<typeof useWikiPageState>, workspaceSlug?: string) {
	const {
		setSlug,
		projectId,
		pageMap,
		fetchTree,
		pageData,
		wikiPages,
		renderedHtml,
		toc,
		setToc,
		activeHeadingId,
		attach,
		editState,
		createForm,
		wikiTemplates,
		move,
		verify,
		restoreState,
		setUndoToast,
	} = state;

	const { navigateTo, showSlug, startCreate, submitCreate, deletePage } = createWikiActions({
		workspaceSlug,
		projectId,
		page: pageData.page,
		fetchTree,
		setSlug,
		setCreating: createForm.setCreating,
		setEditing: editState.setEditing,
		flushDraftNow: editState.flushDraftNow,
		setPage: pageData.setPage,
		setError: pageData.setError,
		setToc,
		rawStartCreate: createForm.startCreate,
		rawSubmitCreate: createForm.submitCreate,
		cancelMove: move.cancelMove,
		showUndoToast: setUndoToast,
		ask: state.ask,
		setActionError: state.setActionError,
	});

	usePopstateNavigation(showSlug);

	const { latestRevision, breadcrumbs, showToc, createParentTitle, moveOptions } =
		deriveWikiPageState(pageData, pageMap, wikiPages, editState, createForm, toc);

	function startEdit() {
		move.cancelMove();
		editState.startEdit();
	}

	const createProps = buildCreateFormProps({
		createParentTitle,
		createTitle: createForm.createTitle,
		createSlug: createForm.createSlug,
		createContent: createForm.createContent,
		createError: createForm.createError,
		createSaving: createForm.createSaving,
		templates: wikiTemplates,
		createTemplateSlug: createForm.createTemplateSlug,
		onCreateTitleChange: createForm.onCreateTitleChange,
		onCreateSlugChange: createForm.onCreateSlugChange,
		setCreateContent: createForm.setCreateContent,
		onCreateTemplateChange: createForm.onCreateTemplateChange,
		submitCreate,
		cancelCreate: createForm.cancelCreate,
	});

	const articleProps = buildArticleProps({
		breadcrumbs,
		navigateTo,
		showToc,
		toc,
		activeHeadingId,
		setContentRef: pageData.setContentRef,
		editing: editState.editing,
		editTitle: editState.editTitle,
		setEditTitle: editState.setEditTitle,
		saving: editState.saving,
		save: editState.save,
		cancelEdit: editState.cancelEdit,
		startEdit,
		startCreate,
		deletePage,
		onVerify: verify.verifyPage,
		verifying: verify.verifying,
		verifyError: verify.verifyError,
		latestRevision,
		saveError: editState.saveError,
		overwriteWithMine: editState.overwriteWithMine,
		draftBanner: editState.draftBanner,
		draftWarning: editState.draftWarning,
		restoreDraft: editState.restoreDraft,
		discardDraft: editState.discardDraft,
		editContent: editState.editContent,
		setEditContent: editState.setEditContent,
		renderedHtml,
		revisions: pageData.revisions,
		showHistory: pageData.showHistory,
		setShowHistory: pageData.setShowHistory,
		onRestoreRevision: restoreState.restore,
		restoringRevisionId: restoreState.restoringId,
		attach,
		workspaceSlug,
		move,
		moveOptions,
	});

	return {
		navigateTo,
		startCreate,
		createProps,
		articleProps: { ...articleProps, actionError: state.actionError },
	};
}

// PROJ-807: shown after deleting a page. No existing toast utility in apps/web/src —
// this is deliberately minimal (a fixed-position bar, not a general-purpose stack)
// rather than introducing a new shared abstraction for a single call site.
const UNDO_TOAST_TIMEOUT_MS = 8000;

// Each toast gets its own UndoToastBar instance (keyed per toast object), so undo/hover/
// focus state always starts fresh — no reset effect that could race a hover or focus
// arriving before it runs.
const undoToastKeys = new WeakMap<UndoToast, number>();
let nextUndoToastKey = 0;

function UndoToastView({ toast, onDismiss }: { toast: UndoToast | null; onDismiss: () => void }) {
	if (!toast) return null;
	let key = undoToastKeys.get(toast);
	if (key === undefined) {
		key = ++nextUndoToastKey;
		undoToastKeys.set(toast, key);
	}
	return <UndoToastBar key={key} toast={toast} onDismiss={onDismiss} />;
}

function UndoToastBar({ toast, onDismiss }: { toast: UndoToast; onDismiss: () => void }) {
	const [undoing, setUndoing] = useState(false);
	const [undoError, setUndoError] = useState<UiError | null>(null);
	const [hovered, setHovered] = useState(false);
	const [focusWithin, setFocusWithin] = useState(false);
	// Don't pull the toast out from under someone who is reading it, reaching for Undo
	// with a keyboard, or waiting on an Undo already in progress. Any of those resets the
	// countdown; it restarts in full once they're all false again.
	const paused = undoing || hovered || focusWithin;

	useEffect(() => {
		if (paused) return;
		const timer = setTimeout(onDismiss, UNDO_TOAST_TIMEOUT_MS);
		return () => clearTimeout(timer);
	}, [paused, onDismiss]);

	const current = toast;

	async function handleUndo() {
		setUndoing(true);
		setUndoError(null);
		let result: string;
		try {
			result = await current.undo();
		} catch (e) {
			setUndoError(messageRef("wiki.undoFailed", { error: String(e) }));
			setUndoing(false);
			return;
		}
		onDismiss();
		try {
			await current.afterUndo?.(result);
		} catch {
			// The undo itself succeeded — a failed refresh afterwards isn't an undo failure.
		}
	}

	return (
		<div
			role="status"
			class={[
				"fixed bottom-4 left-1/2 -translate-x-1/2 z-[200] flex items-center gap-3",
				"bg-surface border border-border rounded-sm shadow-elevation-lg px-4 py-3 text-sm text-text-base",
			].join(" ")}
			onMouseEnter={() => setHovered(true)}
			onMouseLeave={() => setHovered(false)}
			onFocusIn={() => setFocusWithin(true)}
			onFocusOut={(e) => {
				const next = e.relatedTarget;
				if (!(next instanceof Node) || !e.currentTarget.contains(next)) setFocusWithin(false);
			}}
		>
			<span>{renderUiError(undoError) ?? current.message}</span>
			{!undoError && (
				<Button variant="outline" size="sm" onClick={handleUndo} disabled={undoing}>
					{undoing ? t("wiki.undoing") : t("wiki.undo")}
				</Button>
			)}
			<button
				type="button"
				aria-label={t("common.dismiss")}
				class="bg-transparent border-none cursor-pointer text-text-muted"
				onClick={onDismiss}
			>
				<XMarkIcon className="h-4 w-4" aria-hidden="true" />
			</button>
		</div>
	);
}

export default function WikiPage({
	workspaceSlug,
	projectId: projectIdProp,
	slug: slugProp,
}: Props) {
	const state = useWikiPageState(workspaceSlug, projectIdProp, slugProp);
	const {
		gate,
		slug,
		projectId,
		pageTree,
		treeLoading,
		filters,
		stale,
		searchQuery,
		setSearchQuery,
		searchResults,
		searchLoading,
		pageData,
		createForm,
		undoToast,
		setUndoToast,
		confirmDialog,
	} = state;
	const { navigateTo, startCreate, createProps, articleProps } = assembleWikiPageProps(
		state,
		workspaceSlug
	);
	const dismissUndoToast = useCallback(() => setUndoToast(null), [setUndoToast]);

	if (gate.pending) return <AccessPending />;

	return (
		<>
			<WikiPageShell
				workspaceSlug={workspaceSlug}
				projectId={projectId}
				searchQuery={searchQuery}
				onSearchQueryChange={setSearchQuery}
				searchResults={searchResults}
				searchLoading={searchLoading}
				treeLoading={treeLoading}
				pageTree={pageTree}
				slug={slug}
				onNavigate={navigateTo}
				onCreate={() => startCreate(null)}
				filters={filters}
				stale={stale}
				mainContentProps={{
					creating: createForm.creating,
					createProps,
					slug,
					loading: pageData.loading,
					error: pageData.error,
					page: pageData.page,
					articleProps,
				}}
			/>
			{confirmDialog}
			<UndoToastView toast={undoToast} onDismiss={dismissUndoToast} />
		</>
	);
}
