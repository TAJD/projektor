import { Fragment } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import { t } from "../../i18n";
import { formatDateTime } from "../../lib/date";
import { apiFetch } from "../../utils/api-client";
import { PublicShareLink } from "../PublicShareLink";
import { Button } from "../ui/Button";
import { ButtonRow } from "../ui/ButtonRow";
import { CopyButton } from "../ui/CopyButton";
import { Input } from "../ui/Input";
import { PlusIcon } from "../ui/icons";
import { Popover } from "../ui/Popover";
import type { FlatEntry } from "./types";

const BREADCRUMB_BUTTON_CLASS = [
	"bg-transparent border-none cursor-pointer text-text-muted text-ui p-0",
	"underline decoration-transparent hover:text-accent hover:decoration-accent",
].join(" ");

export function PageBreadcrumbs({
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

export function ArticleHeader({
	editing,
	pageId,
	title,
	editTitle,
	onEditTitleChange,
	saving,
	onSave,
	onCancelEdit,
	unpublished,
	needsPublishing,
	onDiscardChanges,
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
	/** There are changes that others can't see yet. */
	unpublished: boolean;
	/** Others see changes only once someone presses Publish. */
	needsPublishing: boolean;
	onDiscardChanges: () => void;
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
							<Button
								variant="primary"
								onClick={onSave}
								disabled={saving || (needsPublishing && !unpublished)}
							>
								{saving
									? t("common.saving")
									: needsPublishing
										? t("wiki.publish")
										: t("wiki.doneEditing")}
							</Button>
							{needsPublishing ? (
								<Button variant="outline" onClick={onCancelEdit} disabled={saving}>
									{t("common.close")}
								</Button>
							) : (
								<Button
									variant="outline"
									onClick={onDiscardChanges}
									disabled={saving || !unpublished}
								>
									{t("wiki.discardChanges")}
								</Button>
							)}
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
export function DraftRestoreBanner({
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
