import { useMemo, useState } from "preact/hooks";
import { renderUiError, t, type UiError } from "../../i18n";
import { formatDateTime } from "../../lib/date";
import { formatUnixDate } from "../../utils/date-input";
import { usePublicViewer } from "../../utils/public-viewer";
import MarkdownEditor from "../LazyMarkdownEditor";
import { Button } from "../ui/Button";
import { FormError } from "../ui/FormError";
import type { SelectOption } from "../ui/Select";
import { ArticleHeader, DraftRestoreBanner, PageBreadcrumbs } from "./ArticleHeader";
import { AttachmentsPanel, type useWikiAttachments } from "./Attachments";
import { WikiMetadataCard } from "./MetadataCard";
import { MovePageForm, MoveToProjectForm, type useMovePage } from "./MoveForms";
import { RevisionsHistory } from "./Revisions";
import { TocList } from "./TableOfContents";
import type {
	ActionError,
	Attachment,
	FlatEntry,
	ServerDraft,
	TocItem,
	WikiPageData,
	WikiRevision,
} from "./types";

export interface PageArticleProps {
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

export function PageArticle(props: PageArticleProps) {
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

export function buildArticleProps(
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
