import { useEffect, useMemo, useState } from "preact/hooks";
import { messageRef, t } from "../../i18n";
import { useRecordProjectView } from "../../lib/project-context";
import { useAccessGate } from "../../utils/access-gate";
import { apiFetch, undeleteWikiPage } from "../../utils/api-client";
import type { SelectOption } from "../ui/Select";
import { useConfirm } from "../ui/useConfirm";
import { buildArticleProps } from "./Article";
import { useWikiAttachments } from "./Attachments";
import { buildCreateFormProps, useCreatePageForm, useWikiTemplates } from "./CreateForm";
import { useWikiVerify } from "./MetadataCard";
import { useMovePage } from "./MoveForms";
import { useWikiRestore } from "./Revisions";
import { useHashScroll, useTableOfContents } from "./TableOfContents";
import { getBreadcrumbs } from "./tree";
import type { ActionError, Ask, FlatEntry, TocItem, UndoToast, WikiPageData } from "./types";
import { useWikiEditing } from "./useEditing";
import {
	useLegacyQuerySlugRedirect,
	usePopstateNavigation,
	useRenderedPageHtml,
	useWikiPageData,
	useWikiPageMeta,
	useWikiUrlState,
} from "./usePageData";
import {
	useWikiFilters,
	useWikiScope,
	useWikiSearch,
	useWikiStalePages,
	useWikiTree,
} from "./useTreeSearchFilters";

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

export function useWikiPageState(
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

export function assembleWikiPageProps(
	state: ReturnType<typeof useWikiPageState>,
	workspaceSlug?: string
) {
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
