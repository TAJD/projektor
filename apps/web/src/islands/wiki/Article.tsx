import { useMemo, useState } from "preact/hooks";
import { renderUiError, t } from "../../i18n";
import { formatDateTime } from "../../lib/date";
import { formatUnixDate } from "../../utils/date-input";
import { usePublicViewer } from "../../utils/public-viewer";
import { Button } from "../ui/Button";
import { FormError } from "../ui/FormError";
import { ArticleHeader, DraftRestoreBanner, PageBreadcrumbs } from "./ArticleHeader";
import { AttachmentsPanel } from "./Attachments";
import { Backlinks } from "./Backlinks";
import { ContentEditor } from "./ContentEditor";
import { useWiki } from "./context";
import { WikiMetadataCard } from "./MetadataCard";
import { MovePageForm, MoveToProjectForm } from "./MoveForms";
import { RevisionsHistory } from "./Revisions";
import { SaveStatus } from "./SaveStatus";
import { TocList } from "./TableOfContents";
import type { WikiPageData } from "./types";

function PageArticleMeta({ page }: { page: WikiPageData }) {
	const wiki = useWiki();
	const {
		workspaceSlug,
		editState,
		move,
		verify,
		toc,
		activeHeadingId,
		actionError,
		latestRevision,
	} = wiki;
	const isPublicViewer = usePublicViewer(workspaceSlug);
	const [movingProject, setMovingProject] = useState(false);
	return (
		<>
			<PageBreadcrumbs breadcrumbs={wiki.breadcrumbs} onNavigate={wiki.navigateTo} />

			{wiki.showToc && (
				<details class="mb-4 max-[900px]:block min-[901px]:hidden">
					<summary class="cursor-pointer text-ui text-text-muted select-none py-1">
						{t("wiki.contentsCount", { count: toc.length })}
					</summary>
					<div class="pt-2">
						<TocList toc={toc} activeHeadingId={activeHeadingId} />
					</div>
				</details>
			)}

			<ArticleHeader
				editing={editState.editing}
				pageId={page.id}
				slug={page.slug}
				workspaceSlug={workspaceSlug}
				title={page.title}
				editTitle={editState.editTitle}
				onEditTitleChange={editState.setEditTitle}
				saving={editState.saving}
				onSave={editState.save}
				onCancelEdit={editState.cancelEdit}
				unpublished={editState.unpublished}
				needsPublishing={editState.needsPublishing}
				onDiscardChanges={editState.discardChanges}
				onStartEdit={wiki.startEdit}
				onStartCreateChild={wiki.startCreate}
				onStartMove={move.startMove}
				onStartMoveProject={() => setMovingProject(true)}
				onDelete={wiki.deletePage}
				isPublicViewer={isPublicViewer}
			/>
			{actionError?.at === "delete" && <FormError>{renderUiError(actionError.message)}</FormError>}

			{!editState.editing && (
				<WikiMetadataCard
					page={page}
					onVerify={verify.verifyPage}
					verifying={verify.verifying}
					verifyError={verify.verifyError}
					isPublicViewer={isPublicViewer}
				/>
			)}

			{move.moving && (
				<MovePageForm
					options={wiki.moveOptions}
					value={move.moveTargetId}
					saving={move.moveSaving}
					error={move.moveError}
					onChange={move.setMoveTargetId}
					onSubmit={move.submitMove}
					onCancel={move.cancelMove}
				/>
			)}

			{movingProject && (
				<MoveToProjectForm
					page={page}
					workspaceSlug={workspaceSlug}
					onCancel={() => setMovingProject(false)}
				/>
			)}

			{latestRevision && (
				<p class="text-ui text-text-muted mt-1 mb-5">
					{t("wiki.lastEditedBy")}{" "}
					<strong class="text-text-base">
						{latestRevision.author_name ?? t("common.unknown")}
					</strong>{" "}
					·{" "}
					<time
						dateTime={new Date(latestRevision.created_at * 1000).toISOString()}
						title={formatDateTime(latestRevision.created_at)}
					>
						{formatUnixDate(latestRevision.created_at)}
					</time>
				</p>
			)}

			{editState.saveError && (
				<FormError as="div" class="mb-3">
					<p class="m-0">{renderUiError(editState.saveError)}</p>
					{editState.clashes.length > 0 && (
						<>
							<p class="mt-2 mb-0">{t("wiki.bothChanged")}</p>
							<ul class="mt-1 mb-0 p-0 list-none text-text-base">
								{editState.clashes.map((text, i) => (
									<li
										key={i}
										class="mt-1 pl-2 border-l-2 border-border break-words whitespace-pre-wrap line-clamp-3"
									>
										{text}
									</li>
								))}
							</ul>
						</>
					)}
					{editState.overwriteWithMine && (
						<div class="mt-2 flex gap-2 flex-wrap items-center">
							<Button variant="primary" onClick={editState.overwriteWithMine}>
								{t("wiki.overwriteWithMine")}
							</Button>
							<span class="text-text-muted text-ui">{t("wiki.orCopyBeforeReload")}</span>
						</div>
					)}
				</FormError>
			)}

			{editState.editing && editState.draftWarning && (
				<p
					role="status"
					class="bg-warning-bg border border-warning-border rounded-sm px-3 py-2 text-ui mb-3"
				>
					{editState.draftWarning}
				</p>
			)}

			{editState.editing && editState.draftBanner && (
				<DraftRestoreBanner
					updatedAt={editState.draftBanner.updatedAt}
					pageChangedSince={editState.draftBanner.pageChangedSince}
					onRestore={editState.restoreDraft}
					onDiscard={editState.discardDraft}
				/>
			)}
		</>
	);
}

export function PageArticle({ page }: { page: WikiPageData }) {
	const wiki = useWiki();
	const {
		workspaceSlug,
		pageData,
		editState,
		attach,
		restoreState,
		renderedHtml,
		toc,
		activeHeadingId,
		latestRevision,
		tickError,
	} = wiki;
	const { setContentRef } = pageData;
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
				ref={setContentRef}
				class="wiki-page-body prose prose-sm max-w-none"
				dangerouslySetInnerHTML={{ __html: renderedHtml }}
			/>
		),
		[renderedHtml, setContentRef]
	);
	return (
		<div class="flex gap-8 items-start">
			<article class="flex-1 min-w-0">
				<PageArticleMeta page={page} />

				{editState.editing ? (
					// The key keeps Preact from reusing this div for the rendered article, which
					// would drop the editor without unmounting it (PROJ-1280).
					<div key="editor" class="mb-3">
						<ContentEditor
							value={editState.editContent}
							onChange={editState.setEditContent}
							minHeight="320px"
							upload={attach.uploadInlineFile}
						/>
						<SaveStatus state={editState.saveState} needsPublishing={editState.needsPublishing} />
					</div>
				) : (
					articleContent
				)}
				{tickError && !editState.editing && (
					<FormError class="sticky bottom-0 bg-bg py-2">{renderUiError(tickError)}</FormError>
				)}

				{!editState.editing && (
					<Backlinks
						key={page.id}
						workspaceSlug={workspaceSlug}
						pageId={page.id}
						pageSlug={page.slug}
						onNavigate={(slug) => {
							wiki.navigateTo(slug);
							window.scrollTo(0, 0);
						}}
					/>
				)}

				<RevisionsHistory
					revisions={pageData.revisions}
					showHistory={pageData.showHistory}
					onToggle={() => pageData.setShowHistory((h) => !h)}
					workspaceSlug={workspaceSlug}
					pageSlug={page.slug}
					onRestore={restoreState.restore}
					restoringId={restoreState.restoringId}
					error={wiki.actionError}
					editing={editState.editing}
				/>

				<AttachmentsPanel
					attachments={attach.attachments}
					workspaceSlug={workspaceSlug}
					content={editState.editing ? editState.editContent : page.content}
					uploadFormOpen={attach.uploadFormOpen}
					uploadFile={attach.uploadFile}
					uploading={attach.uploading}
					uploadError={attach.uploadError}
					onToggleUploadForm={attach.setUploadFormOpen}
					onFileChange={attach.setUploadFile}
					onUpload={attach.uploadAttachment}
					onCancelUpload={attach.cancelUpload}
					onDeleteAttachment={attach.deleteAttachment}
				/>

				{/* The header already says who edited it and when; only fall back to this
				    footer when there's no revision to name. */}
				{!latestRevision && (
					<footer class="mt-8 pt-4 border-t border-border text-xs text-text-muted">
						{t("wiki.lastUpdated", { date: formatUnixDate(page.updated_at) })}
					</footer>
				)}
			</article>

			{wiki.showToc && (
				<nav
					class={[
						"w-[190px] shrink-0 sticky top-6 self-start max-h-[calc(100vh-3rem)]",
						"overflow-y-auto text-ui max-[900px]:hidden",
					].join(" ")}
					aria-label={t("wiki.tableOfContents")}
				>
					<h3 class="subsection-title m-0 mb-2">{t("wiki.contents")}</h3>
					<TocList toc={toc} activeHeadingId={activeHeadingId} />
				</nav>
			)}
		</div>
	);
}
