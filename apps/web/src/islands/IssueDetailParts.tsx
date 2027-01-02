import { useEffect, useRef, useState } from "preact/hooks";
import { type MessageKey, messageRef, renderUiError, t, type UiError } from "../i18n";
import { formatIssueRef, isValidIssueRef, normalizeIssueRef } from "../lib/issue-ref";
import { parseStoryPoints } from "../lib/story-points";
import { ApiError, apiFetch } from "../utils/api-client";
import { clearDraft, draftKey, loadDraft, saveDraft } from "../utils/drafts";
import { issueUrl } from "../utils/issue-url";
import { PRIORITY_OPTIONS } from "../utils/issue-utils";
import { hydrateLinkCards } from "../utils/link-cards";
import { drawBlocks, renderMd } from "../utils/markdown";
import { assigneeLabel, assigneeNames, categoryColor, issueAssignees } from "./board-utils";
import type {
	Attachment,
	Comment,
	IssueData,
	IssueLink,
	Member,
	SprintOption,
	TaskStatus,
	TaskType,
} from "./issue-detail-helpers";
import {
	formatBytes,
	formatCommentAttribution,
	formatDate,
	issueTagNames,
	LINK_TYPE_LABELS,
	LINK_TYPE_OPTIONS,
	PRIORITY_COLORS,
	priorityLabel,
	relativeTime,
} from "./issue-detail-helpers";
import MarkdownEditor from "./LazyMarkdownEditor";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { ButtonRow } from "./ui/ButtonRow";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { EmptyState } from "./ui/EmptyState";
import { FormError } from "./ui/FormError";
import { Input } from "./ui/Input";
import {
	ArrowUpIcon,
	BookOpenIcon,
	CheckIcon,
	CubeIcon,
	DocumentDuplicateIcon,
	DocumentIcon,
	LinkIcon,
	PencilIcon,
	PlusIcon,
	XMarkIcon,
} from "./ui/icons";
import { Loading } from "./ui/Loading";
import MultiSelect from "./ui/MultiSelect";
import Select from "./ui/Select";
import { type TagChipData, TagChips } from "./ui/TagChips";
import TagPicker from "./ui/TagPicker";
import { useConfirm } from "./ui/useConfirm";

const MERMAID_PROSE_STYLES = `
	/* PROJ-603: the .prose box itself no longer scrolls (that forced overflow-y
	 * to auto too, clipping outside-positioned <ol>/<ul> markers). Typography
	 * already gives <pre> its own overflow-x: auto; tables get none by default,
	 * so give them one directly. PROJ-605: a bare "display: block" on <table>
	 * makes Typography's width: 100% size the table's own block box while the
	 * anonymous table-formatting box inside it shrink-wraps to content, so a
	 * narrow table no longer spans the container — renderMd's table renderer
	 * (markdown.ts) wraps rendered tables in a .table-scroll div instead, so
	 * the table itself stays display: table (full width) and the wrapper
	 * carries the scroll boundary. */
	.prose .table-scroll {
		overflow-x: auto;
	}
`;

const STATUS_CATEGORY_KEYS: Record<string, MessageKey> = {
	todo: "issueDetail.statusCategory.todo",
	in_progress: "issueDetail.statusCategory.inProgress",
	in_review: "issueDetail.statusCategory.inReview",
	done: "issueDetail.statusCategory.done",
	cancelled: "issueDetail.statusCategory.cancelled",
};

/** User-facing label for a status category fallback; unknown values pass through. */
function statusCategoryLabel(category: string): string {
	const key = STATUS_CATEGORY_KEYS[category];
	return key ? t(key) : category.replace("_", " ");
}

export function SectionDivider({ title }: { title: string }) {
	return (
		<div class="flex items-center gap-3 mb-4">
			<span class="text-xs font-semibold uppercase tracking-wider text-text-muted whitespace-nowrap">
				{title}
			</span>
			<div class="flex-1 h-px bg-border" />
		</div>
	);
}

function SidebarField({ label, children }: { label: string; children: preact.ComponentChildren }) {
	return (
		<div class="flex items-start gap-2 py-2">
			<span
				data-sidebar-label
				class="text-xs font-medium uppercase tracking-wider text-text-muted w-[6rem] shrink-0 pt-[0.2rem] break-words"
			>
				{label}
			</span>
			<div class="flex-1 min-w-0">{children}</div>
		</div>
	);
}

export function RefChip({ issueRef, copyUrl }: { issueRef: string; copyUrl: string }) {
	const [copiedRef, setCopiedRef] = useState(false);

	function copyLink() {
		navigator.clipboard.writeText(copyUrl).catch(() => {});
		setCopiedRef(true);
		setTimeout(() => setCopiedRef(false), 2000);
	}

	return (
		<button
			type="button"
			onClick={copyLink}
			title={copiedRef ? t("issueDetail.copied") : t("common.copyLink")}
			aria-label={
				copiedRef
					? t("issueDetail.linkCopied", { ref: issueRef })
					: t("issueDetail.copyLinkTo", { ref: issueRef })
			}
			class="font-mono text-xs font-semibold px-2 py-[0.2rem] rounded-sm bg-surface border
				border-border text-text-muted inline-flex items-center gap-1.5 cursor-pointer
				hover:text-text-base transition-colors"
		>
			{issueRef}
			{copiedRef ? (
				<CheckIcon className="h-3 w-3" aria-hidden="true" />
			) : (
				<DocumentDuplicateIcon className="h-3 w-3" aria-hidden="true" />
			)}
		</button>
	);
}

/**
 * Deletes the issue after an in-app confirm, then returns to the list it came from
 * (the referrer list, else this project's issues). The service owns the
 * cleanup (FTS mirror, labels, comments, links, attachments); the button is
 * the only part the UI was missing.
 *
 * The confirm is an in-app Dialog, not window.confirm: the native dialog blocks
 * the main thread — browser verification of v11 saw the tab hang for ~2 minutes
 * with it open — and it is invisible to browser automation, so verification
 * could not see any confirm step at all. The Dialog lives in the DOM, never
 * blocks, and Cancel / Escape / backdrop click all leave the issue untouched.
 */
export function DeleteIssueButton({
	issueId,
	workspaceSlug,
	backHref,
	projectKey,
}: {
	issueId: string;
	workspaceSlug?: string;
	backHref: string | null;
	projectKey: string | null;
}) {
	const [deleting, setDeleting] = useState(false);
	const [confirming, setConfirming] = useState(false);
	const menuRef = useRef<HTMLDivElement>(null);
	const [menuOpen, setMenuOpen] = useState(false);
	const [deleteError, setDeleteError] = useState<UiError | null>(null);

	function goBack() {
		window.location.href =
			backHref ?? `/issues${projectKey ? `?project=${encodeURIComponent(projectKey)}` : ""}`;
	}

	async function doDeleteIssue() {
		setConfirming(false);
		setDeleting(true);
		setDeleteError(null);
		try {
			await apiFetch(`/api/issues/${issueId}`, {
				workspaceSlug,
				method: "DELETE",
				retryDeleteOnNetworkError: true,
			});
			goBack();
		} catch (e) {
			// A 404 here means the issue is already gone — e.g. the first
			// attempt deleted it but its response was lost, and the retry
			// raced it. That is the desired end state, not a failure.
			if (e instanceof ApiError && e.status === 404) {
				goBack();
				return;
			}
			setDeleteError(messageRef("issueDetail.deleteFailed", { error: String(e) }));
		} finally {
			setDeleting(false);
		}
	}

	useEffect(() => {
		if (!menuOpen) return;
		function onPointerDown(e: Event) {
			if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
		}
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [menuOpen]);

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: closes the menu on Escape or focus leaving it
		<div
			ref={menuRef}
			class="relative"
			onKeyDown={(e) => {
				if (e.key === "Escape") setMenuOpen(false);
			}}
			onFocusOut={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setMenuOpen(false);
			}}
		>
			<Button
				variant="outline"
				aria-label={t("issueDetail.moreActions")}
				aria-haspopup="true"
				aria-expanded={menuOpen}
				disabled={deleting}
				onClick={() => setMenuOpen(!menuOpen)}
			>
				{deleting ? "…" : "⋯"}
			</Button>
			{menuOpen && (
				<div class="popover absolute right-0 top-full z-50 mt-1 flex min-w-[10rem] flex-col rounded-md p-1">
					<Button
						variant="danger"
						onClick={() => {
							setMenuOpen(false);
							setConfirming(true);
						}}
					>
						{t("common.delete")}
					</Button>
				</div>
			)}
			<ConfirmDialog
				open={confirming}
				title={t("issueDetail.deleteIssueTitle")}
				confirmLabel={deleting ? t("issueDetail.deleting") : t("common.delete")}
				cancelLabel={t("common.cancel")}
				busy={deleting}
				onConfirm={doDeleteIssue}
				onCancel={() => setConfirming(false)}
			>
				{t("issueDetail.deleteIrreversible")}
				{deleteError && <FormError class="mt-2">{renderUiError(deleteError)}</FormError>}
			</ConfirmDialog>
		</div>
	);
}

export function ParentBadge({ parentEpic }: { parentEpic: IssueData | null }) {
	if (!parentEpic) return null;
	const isEpic = parentEpic.type_key === "epic";
	const ref = parentEpic.project_key
		? `${parentEpic.project_key}-${parentEpic.number}`
		: `#${parentEpic.number}`;
	return (
		<a
			href={issueUrl(parentEpic.project_key, parentEpic.number, parentEpic.title, parentEpic.id)}
			class={`inline-flex items-center gap-1 px-2 py-[0.125rem] rounded-sm no-underline text-xs font-medium border ${
				isEpic
					? "bg-epic-bg text-epic-text border-epic-border"
					: "bg-surface text-text-muted border-border"
			}`}
		>
			<span className="inline-flex">
				{isEpic ? (
					<CubeIcon className="h-3.5 w-3.5" aria-hidden="true" />
				) : (
					<ArrowUpIcon className="h-3.5 w-3.5" aria-hidden="true" />
				)}
			</span>
			<span>
				{parentEpic.type_name ?? t("issueDetail.parentFallback")}: {ref} {parentEpic.title}
			</span>
		</a>
	);
}

export function TitleSection({
	issue,
	issueId,
	workspaceSlug,
	fetchIssue,
}: {
	issue: IssueData;
	issueId: string;
	workspaceSlug?: string;
	fetchIssue: () => Promise<void>;
}) {
	const [editingTitle, setEditingTitle] = useState(false);
	const [editTitle, setEditTitle] = useState("");
	const [savingTitle, setSavingTitle] = useState(false);
	const [saveTitleError, setSaveTitleError] = useState<UiError | null>(null);

	function startEditTitle() {
		setEditTitle(issue.title);
		setSaveTitleError(null);
		setEditingTitle(true);
	}

	function cancelEditTitle() {
		setEditingTitle(false);
		setSaveTitleError(null);
	}

	async function saveTitle() {
		if (!editTitle.trim()) return;
		setSavingTitle(true);
		setSaveTitleError(null);
		try {
			await apiFetch(`/api/issues/${issueId}`, {
				workspaceSlug,
				method: "PATCH",
				body: { title: editTitle.trim() },
			});
			await fetchIssue();
			setEditingTitle(false);
		} catch (e) {
			setSaveTitleError(messageRef("issueDetail.saveFailed", { error: String(e) }));
		} finally {
			setSavingTitle(false);
		}
	}

	if (editingTitle) {
		return (
			<div>
				{saveTitleError && <FormError class="mb-2">{renderUiError(saveTitleError)}</FormError>}
				<Input
					type="text"
					value={editTitle}
					onInput={(e) => setEditTitle((e.target as HTMLInputElement).value)}
					onKeyDown={(e) => {
						if (e.key === "Enter") saveTitle();
						if (e.key === "Escape") cancelEditTitle();
					}}
					disabled={savingTitle}
					autoFocus
					class="w-full text-2xl font-bold mb-2"
				/>
				<div class="flex gap-2">
					<Button onClick={saveTitle} disabled={savingTitle} variant="primary">
						{savingTitle ? t("common.saving") : t("common.save")}
					</Button>
					<Button onClick={cancelEditTitle} disabled={savingTitle} variant="outline">
						{t("common.cancel")}
					</Button>
				</div>
			</div>
		);
	}

	return (
		<div class="group flex items-start gap-2">
			<h1
				class="page-title leading-tight cursor-pointer"
				onClick={startEditTitle}
				onKeyDown={(e) => {
					if (e.key === "Enter") startEditTitle();
				}}
				title={t("issueDetail.editTitleHint")}
			>
				{issue.title}
			</h1>
			<Button
				variant="ghost"
				size="icon"
				onClick={startEditTitle}
				title={t("issueDetail.editTitle")}
				aria-label={t("issueDetail.editTitle")}
				class="shrink-0 mt-[0.35rem] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
			>
				<PencilIcon className="h-3.5 w-3.5" aria-hidden="true" />
			</Button>
		</div>
	);
}

function useBodyEditor(
	issue: IssueData,
	issueId: string,
	workspaceSlug: string | undefined,
	fetchIssue: () => Promise<void>
) {
	const [editingBody, setEditingBody] = useState(false);
	const [editBody, setEditBody] = useState("");
	const [savingBody, setSavingBody] = useState(false);
	const [saveBodyError, setSaveBodyError] = useState<UiError | null>(null);
	const key = draftKey(workspaceSlug, issueId, "body");
	const [hasDraft, setHasDraft] = useState(false);
	const bodyRef = useRef<HTMLDivElement>(null);

	// Surface an unsaved edit from a previous visit, rather than silently reopening the
	// editor — the user may have moved on, and the issue may have changed since.
	useEffect(() => {
		setHasDraft(loadDraft(key) !== null);
	}, [key]);

	// A language change rewrites callout labels, which replaces everything drawn in here.
	const html = editingBody ? "" : renderMd(issue.body ?? "");

	// Hydrate ```mermaid code blocks into rendered diagrams (mirrors WikiPage's effect).
	// editingBody is a dep because cancelling an edit remounts the rendered container
	// with the body unchanged — hydration must run again for the fresh DOM.
	useEffect(() => {
		if (editingBody) return;
		const container = bodyRef.current;
		if (!container) return;
		void drawBlocks(container);
		void hydrateLinkCards(container, workspaceSlug);
	}, [html, editingBody, workspaceSlug]);

	function startEditBody(fromDraft = false) {
		setEditBody((fromDraft ? loadDraft(key) : null) ?? issue.body ?? "");
		setSaveBodyError(null);
		setEditingBody(true);
	}

	function updateBody(value: string) {
		setEditBody(value);
		saveDraft(key, value);
		setHasDraft(!!value.trim());
	}

	function cancelEditBody() {
		setEditingBody(false);
		setSaveBodyError(null);
		clearDraft(key);
		setHasDraft(false);
	}

	async function saveBody() {
		setSavingBody(true);
		setSaveBodyError(null);
		try {
			await apiFetch(`/api/issues/${issueId}`, {
				workspaceSlug,
				method: "PATCH",
				body: { body: editBody },
			});
			// Only discard once the server has it — a failed save keeps the text.
			clearDraft(key);
			setHasDraft(false);
			await fetchIssue();
			setEditingBody(false);
		} catch (e) {
			setSaveBodyError(messageRef("issueDetail.saveFailed", { error: String(e) }));
		} finally {
			setSavingBody(false);
		}
	}

	return {
		editingBody,
		editBody,
		savingBody,
		saveBodyError,
		hasDraft,
		bodyRef,
		html,
		startEditBody,
		updateBody,
		cancelEditBody,
		saveBody,
	};
}

function BodyEditForm({
	editBody,
	updateBody,
	saveBody,
	cancelEditBody,
	savingBody,
	workspaceSlug,
}: {
	editBody: string;
	updateBody: (value: string) => void;
	saveBody: () => void;
	cancelEditBody: () => void;
	savingBody: boolean;
	workspaceSlug: string | undefined;
}) {
	return (
		<div>
			<div class="mb-2">
				<MarkdownEditor
					value={editBody}
					onChange={updateBody}
					minHeight="240px"
					workspaceSlug={workspaceSlug}
				/>
			</div>
			<div class="flex gap-2">
				<Button onClick={saveBody} disabled={savingBody} variant="primary">
					{savingBody ? t("common.saving") : t("common.save")}
				</Button>
				<Button onClick={cancelEditBody} disabled={savingBody} variant="outline">
					{t("common.cancel")}
				</Button>
			</div>
		</div>
	);
}

export function BodySection({
	issue,
	issueId,
	workspaceSlug,
	fetchIssue,
}: {
	issue: IssueData;
	issueId: string;
	workspaceSlug?: string;
	fetchIssue: () => Promise<void>;
}) {
	const {
		editingBody,
		editBody,
		savingBody,
		saveBodyError,
		hasDraft,
		bodyRef,
		html,
		startEditBody,
		updateBody,
		cancelEditBody,
		saveBody,
	} = useBodyEditor(issue, issueId, workspaceSlug, fetchIssue);

	return (
		<section class="mb-8">
			<div class="flex items-center gap-3 mb-4">
				<span class="text-xs font-semibold uppercase tracking-wider text-text-muted whitespace-nowrap">
					{t("issueDetail.description")}
				</span>
				<div class="flex-1 h-px bg-border" />
				{!editingBody && (
					<Button
						variant="ghost"
						size="icon"
						onClick={() => startEditBody()}
						title={t("issueDetail.editDescription")}
						aria-label={t("issueDetail.editDescription")}
					>
						<PencilIcon className="h-3.5 w-3.5" aria-hidden="true" />
					</Button>
				)}
			</div>

			{saveBodyError && <FormError class="mb-2">{renderUiError(saveBodyError)}</FormError>}

			{!editingBody && hasDraft && (
				<p class="mb-3 text-sm text-text-muted">
					{t("issueDetail.unsavedDescription")}{" "}
					<button
						type="button"
						onClick={() => startEditBody(true)}
						class="underline bg-transparent border-0 p-0 text-inherit cursor-pointer font-[inherit]"
					>
						{t("issueDetail.resumeEditing")}
					</button>
				</p>
			)}

			{editingBody ? (
				<BodyEditForm
					editBody={editBody}
					updateBody={updateBody}
					saveBody={saveBody}
					cancelEditBody={cancelEditBody}
					savingBody={savingBody}
					workspaceSlug={workspaceSlug}
				/>
			) : issue.body ? (
				<div
					ref={bodyRef}
					class="prose prose-sm max-w-none break-words"
					dangerouslySetInnerHTML={{ __html: html }}
				/>
			) : (
				<p class="text-text-muted italic">{t("issueDetail.noDescription")}</p>
			)}
			<style>{MERMAID_PROSE_STYLES}</style>
		</section>
	);
}

export function ChildIssuesSection({
	issue,
	childIssues,
}: {
	issue: IssueData;
	childIssues: IssueData[];
}) {
	if (issue.type_key !== "epic") return null;

	return (
		<section class="mb-8">
			<div class="flex items-center gap-3 mb-4">
				<span class="text-xs font-semibold uppercase tracking-wider text-text-muted whitespace-nowrap">
					{t("issueDetail.childIssues", { count: childIssues.length })}
				</span>
				{issue.rollup && issue.rollup.total > 0 && (
					<span class="text-xs text-text-muted whitespace-nowrap">
						{t("issueDetail.rollup", {
							done: issue.rollup.done,
							remaining: issue.rollup.remaining,
						})}
					</span>
				)}
				<div class="flex-1 h-px bg-border" />
			</div>
			{childIssues.length === 0 ? (
				<EmptyState compact title={t("issueDetail.noChildIssues")} />
			) : (
				<div class="flex flex-col gap-2">
					{childIssues.map((child) => {
						const childRef = child.project_key
							? `${child.project_key}-${child.number}`
							: `#${child.number}`;
						return (
							<div
								key={child.id}
								class="flex items-center gap-[0.625rem] px-3 py-2 border border-border rounded-md bg-surface flex-wrap"
							>
								<span class="font-mono text-ui text-text-muted shrink-0">{childRef}</span>
								<a
									href={issueUrl(child.project_key, child.number, child.title, child.id)}
									class="text-text-base no-underline text-sm flex-1 min-w-0 truncate hover:underline"
								>
									{child.title}
								</a>
								{child.status_category && (
									<Badge
										class="font-medium border border-border shrink-0"
										style={{ color: categoryColor(child.status_category) }}
									>
										{child.status_name ?? statusCategoryLabel(child.status_category)}
									</Badge>
								)}
								{child.priority && child.priority !== "none" && (
									<Badge
										class="font-medium shrink-0 capitalize"
										style={{
											background: `var(--priority-${child.priority}-bg)`,
											color: `var(--priority-${child.priority}-text)`,
										}}
									>
										{priorityLabel(child.priority)}
									</Badge>
								)}
							</div>
						);
					})}
				</div>
			)}
		</section>
	);
}

function LinkItem({ link, onRemove }: { link: IssueLink; onRemove: () => void }) {
	const ref = formatIssueRef(link.linkedIssueProjectKey, link.linkedIssueNumber);
	return (
		<span
			class="inline-flex items-center gap-[0.375rem] px-2 py-1 border border-border
				rounded-md bg-surface text-ui"
		>
			<a
				href={issueUrl(
					link.linkedIssueProjectKey,
					link.linkedIssueNumber,
					link.linkedIssueTitle,
					link.linkedIssueId
				)}
				class="text-accent no-underline inline-flex items-center gap-[0.375rem]"
			>
				<span class="font-mono text-text-muted">{ref}</span>
				<span class="text-text-base">{link.linkedIssueTitle}</span>
				{link.linkedIssueStatusCategory && (
					<Badge
						class="bg-priority-low-bg font-medium"
						style={{ color: categoryColor(link.linkedIssueStatusCategory) }}
					>
						{statusCategoryLabel(link.linkedIssueStatusCategory)}
					</Badge>
				)}
			</a>
			<Button
				onClick={onRemove}
				aria-label={t("issueDetail.removeLink", { ref })}
				size="sm"
				class="bg-transparent border-none text-text-muted px-[0.125rem] leading-none"
			>
				<XMarkIcon className="h-4 w-4" aria-hidden="true" />
			</Button>
		</span>
	);
}

function LinkForm({
	linkFormType,
	setLinkFormType,
	linkFormRef,
	setLinkFormRef,
	linkFormError,
	setLinkFormError,
	addingLink,
	onAdd,
	onCancel,
}: {
	linkFormType: string;
	setLinkFormType: (v: string) => void;
	linkFormRef: string;
	setLinkFormRef: (v: string) => void;
	linkFormError: UiError | null;
	setLinkFormError: (v: UiError | null) => void;
	addingLink: boolean;
	onAdd: () => void;
	onCancel: () => void;
}) {
	return (
		<div class="flex flex-wrap gap-2 items-start max-sm:flex-col">
			<Select
				ariaLabel={t("issueDetail.linkType")}
				value={linkFormType}
				onChange={setLinkFormType}
				options={LINK_TYPE_OPTIONS}
			/>
			<Input
				type="text"
				value={linkFormRef}
				onInput={(e) => {
					setLinkFormRef((e.target as HTMLInputElement).value);
					setLinkFormError(null);
				}}
				onKeyDown={(e) => {
					if (e.key === "Enter") onAdd();
					if (e.key === "Escape") onCancel();
				}}
				placeholder={t("issueDetail.linkRefPlaceholder")}
				autoFocus
				class="w-28 max-sm:w-full"
			/>
			<Button onClick={onAdd} disabled={addingLink} variant="primary">
				{addingLink ? t("issueDetail.adding") : t("common.add")}
			</Button>
			<Button onClick={onCancel} variant="outline">
				{t("common.cancel")}
			</Button>
			{linkFormError && (
				<FormError as="span" class="self-center">
					{renderUiError(linkFormError)}
				</FormError>
			)}
		</div>
	);
}

export function RelationsSection({
	issueId,
	workspaceSlug,
	links,
	fetchingLinks,
	fetchLinks,
	issueStatusCategory,
}: {
	issueId: string;
	workspaceSlug?: string;
	// PROJ-961: a done issue with a follow-up reads "Partially done → PROJ-n".
	issueStatusCategory?: string | null;
	links: IssueLink[];
	fetchingLinks: boolean;
	fetchLinks: () => Promise<void>;
}) {
	const [linkFormOpen, setLinkFormOpen] = useState(false);
	const [linkFormType, setLinkFormType] = useState<string>("relates_to");
	const [linkFormRef, setLinkFormRef] = useState("");
	const [addingLink, setAddingLink] = useState(false);
	const [linkFormError, setLinkFormError] = useState<UiError | null>(null);

	const linksByType = (
		["blocked_by", "blocks", "relates_to", "duplicates", "follows_from", "followed_by"] as const
	)
		.map((type) => ({
			type,
			label:
				type === "followed_by" && issueStatusCategory === "done"
					? t("issueDetail.partiallyDone")
					: LINK_TYPE_LABELS[type],
			items: links.filter((l) => l.type === type),
		}))
		.filter((g) => g.items.length > 0);

	async function addLink() {
		const ref = normalizeIssueRef(linkFormRef);
		if (!ref) {
			setLinkFormError(messageRef("issueDetail.linkError.empty"));
			return;
		}
		if (!isValidIssueRef(ref)) {
			setLinkFormError(messageRef("issueDetail.linkError.format"));
			return;
		}

		setAddingLink(true);
		setLinkFormError(null);
		try {
			let resolved: { id: string };
			try {
				resolved = await apiFetch<{ id: string }>(`/api/issues/${ref}`, { workspaceSlug });
			} catch {
				setLinkFormError(messageRef("issueDetail.linkError.notFound", { ref }));
				return;
			}

			await apiFetch(`/api/issues/${issueId}/links`, {
				workspaceSlug,
				method: "POST",
				body: { targetIssueId: resolved.id, type: linkFormType },
			});
			setLinkFormRef("");
			setLinkFormOpen(false);
			await fetchLinks();
		} catch (e) {
			setLinkFormError(String(e));
		} finally {
			setAddingLink(false);
		}
	}

	async function removeLink(linkId: string) {
		try {
			await apiFetch(`/api/issues/${issueId}/links/${linkId}`, { workspaceSlug, method: "DELETE" });
			await fetchLinks();
		} catch {
			// non-fatal
		}
	}

	return (
		<section class="mb-8">
			<SectionDivider title={t("issueDetail.relations", { count: links.length })} />

			{fetchingLinks && links.length === 0 && <Loading class="text-text-muted text-sm" />}

			{linksByType.length > 0 && (
				<div class="mb-4">
					{linksByType.map((group) => (
						<div key={group.type} class="mb-3">
							<p class="m-0 mb-[0.375rem] text-xs font-semibold text-text-muted uppercase tracking-[0.04em]">
								{group.label}
							</p>
							<div class="flex flex-wrap gap-2">
								{group.items.map((link) => (
									<LinkItem key={link.id} link={link} onRemove={() => removeLink(link.id)} />
								))}
							</div>
						</div>
					))}
				</div>
			)}

			{linkFormOpen ? (
				<LinkForm
					linkFormType={linkFormType}
					setLinkFormType={setLinkFormType}
					linkFormRef={linkFormRef}
					setLinkFormRef={setLinkFormRef}
					linkFormError={linkFormError}
					setLinkFormError={setLinkFormError}
					addingLink={addingLink}
					onAdd={addLink}
					onCancel={() => setLinkFormOpen(false)}
				/>
			) : (
				<Button variant="ghost" onClick={() => setLinkFormOpen(true)}>
					<PlusIcon className="h-4 w-4" aria-hidden="true" />
					<span>{t("issueDetail.addRelation")}</span>
				</Button>
			)}
		</section>
	);
}

function resolveAttachmentDisplay(
	attachment: Attachment,
	qs: string
): {
	icon: preact.ComponentChildren;
	href: string | null;
	label: string;
	meta: string | null;
	external: boolean;
} {
	if (attachment.kind === "wiki_ref" && attachment.wikiPage) {
		return {
			icon: <BookOpenIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
			href: attachment.wikiPage.url,
			label: attachment.wikiPage.title,
			meta: null,
			external: false,
		};
	}
	if (attachment.kind === "url" && attachment.url) {
		return {
			icon: <LinkIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
			href: attachment.url,
			label: attachment.filename || attachment.url,
			meta: null,
			external: true,
		};
	}
	if (attachment.kind === "file") {
		return {
			icon: <DocumentIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
			href: `/api/files/${attachment.id}${qs}`,
			label: attachment.filename,
			meta: formatBytes(attachment.size),
			external: true,
		};
	}
	// A wiki_ref whose target page was deleted, or is no longer visible to this
	// user (project access revoked) — the join comes back empty either way.
	return {
		icon: <BookOpenIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
		href: null,
		label: t("issueDetail.wikiPageUnavailable"),
		meta: null,
		external: false,
	};
}

function AttachmentRow({
	attachment,
	workspaceSlug,
	onDelete,
}: {
	attachment: Attachment;
	workspaceSlug?: string;
	onDelete: () => void;
}) {
	const qs = workspaceSlug ? `?workspace=${workspaceSlug}` : "";
	const { icon, href, label, meta, external } = resolveAttachmentDisplay(attachment, qs);

	return (
		<div class="flex items-center gap-3 px-3 py-2 border border-border rounded-md bg-surface min-h-[44px]">
			<span class="text-text-muted">{icon}</span>
			{href ? (
				<a
					href={href}
					{...(external ? { target: "_blank", rel: "noreferrer" } : {})}
					class="text-accent text-sm no-underline hover:underline flex-1 min-w-0 truncate"
				>
					{label}
				</a>
			) : (
				<span class="text-text-muted text-sm italic flex-1 min-w-0 truncate">{label}</span>
			)}
			{meta && <span class="text-xs text-text-muted shrink-0">{meta}</span>}
			<Button
				onClick={onDelete}
				aria-label={t("issueDetail.removeAttachment", { label })}
				variant="ghost"
				size="icon"
			>
				<XMarkIcon className="h-4 w-4" aria-hidden="true" />
			</Button>
		</div>
	);
}

function AttachmentUploadForm({
	uploadFile,
	setUploadFile,
	uploadError,
	setUploadError,
	uploading,
	onUpload,
	onCancel,
}: {
	uploadFile: File | null;
	setUploadFile: (f: File | null) => void;
	uploadError: string | null;
	setUploadError: (e: string | null) => void;
	uploading: boolean;
	onUpload: () => void;
	onCancel: () => void;
}) {
	return (
		<ButtonRow class="flex flex-wrap gap-2 items-center max-sm:flex-col max-sm:items-stretch">
			<label class="relative cursor-pointer max-sm:w-full">
				<input
					type="file"
					class="sr-only"
					onChange={(e) => {
						const f = (e.target as HTMLInputElement).files?.[0] ?? null;
						setUploadFile(f);
						setUploadError(null);
					}}
				/>
				<Button as="span" variant="outline" class="max-sm:w-full truncate block text-center">
					{uploadFile ? uploadFile.name : t("issueDetail.chooseFile")}
				</Button>
			</label>
			<div class="flex gap-2 max-sm:w-full">
				<Button
					onClick={onUpload}
					disabled={!uploadFile || uploading}
					variant="primary"
					class="max-sm:flex-1"
				>
					{uploading ? t("issueDetail.uploading") : t("issueDetail.upload")}
				</Button>
				<Button onClick={onCancel} variant="outline" class="max-sm:flex-1">
					{t("common.cancel")}
				</Button>
			</div>
			{uploadError && (
				<FormError as="span" class="self-center">
					{uploadError}
				</FormError>
			)}
		</ButtonRow>
	);
}

interface WikiSearchResult {
	id: string;
	slug: string;
	title: string;
	project_id: string | null;
}

function WikiPageLinkForm({
	workspaceSlug,
	linking,
	linkError,
	setLinkError,
	onLink,
	onCancel,
}: {
	workspaceSlug?: string;
	linking: boolean;
	linkError: string | null;
	setLinkError: (e: string | null) => void;
	onLink: (wikiPageId: string) => void;
	onCancel: () => void;
}) {
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<WikiSearchResult[]>([]);
	const [searching, setSearching] = useState(false);

	useEffect(() => {
		if (!query.trim()) {
			setResults([]);
			return;
		}
		let cancelled = false;
		setSearching(true);
		const timer = setTimeout(async () => {
			try {
				const qs = new URLSearchParams({ q: query.trim() });
				const data = await apiFetch<WikiSearchResult[]>(`/api/wiki/search?${qs}`, {
					workspaceSlug,
				});
				if (!cancelled) setResults(Array.isArray(data) ? data : []);
			} catch {
				if (!cancelled) setResults([]);
			} finally {
				if (!cancelled) setSearching(false);
			}
		}, 250);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [query, workspaceSlug]);

	return (
		<div class="flex flex-col gap-2 max-w-sm max-sm:max-w-none">
			<Input
				type="text"
				value={query}
				onInput={(e) => {
					setQuery((e.target as HTMLInputElement).value);
					setLinkError(null);
				}}
				onKeyDown={(e) => {
					if (e.key === "Escape") onCancel();
				}}
				placeholder={t("issueDetail.searchWikiPages")}
				autoFocus
				disabled={linking}
				class="min-h-[44px]"
			/>
			{searching && <p class="text-xs text-text-muted m-0">{t("issueDetail.searching")}</p>}
			{results.length > 0 && (
				<ul class="list-none m-0 p-0 flex flex-col gap-1 max-h-56 overflow-y-auto">
					{results.map((r) => (
						<li key={r.id}>
							<button
								type="button"
								disabled={linking}
								onClick={() => onLink(r.id)}
								class="w-full text-left px-[0.625rem] py-2 border border-border rounded-sm text-sm
									bg-surface hover:bg-bg transition-colors min-h-[44px]"
							>
								{r.title}
							</button>
						</li>
					))}
				</ul>
			)}
			<div class="flex gap-2">
				<Button onClick={onCancel} disabled={linking} variant="outline" class="max-sm:flex-1">
					{t("common.cancel")}
				</Button>
			</div>
			{linkError && <FormError as="span">{linkError}</FormError>}
		</div>
	);
}

function UrlLinkForm({
	urlValue,
	setUrlValue,
	labelValue,
	setLabelValue,
	linkError,
	setLinkError,
	linking,
	onAdd,
	onCancel,
}: {
	urlValue: string;
	setUrlValue: (v: string) => void;
	labelValue: string;
	setLabelValue: (v: string) => void;
	linkError: string | null;
	setLinkError: (e: string | null) => void;
	linking: boolean;
	onAdd: () => void;
	onCancel: () => void;
}) {
	return (
		<div class="flex flex-wrap gap-2 items-start max-sm:flex-col">
			<Input
				type="url"
				value={urlValue}
				onInput={(e) => {
					setUrlValue((e.target as HTMLInputElement).value);
					setLinkError(null);
				}}
				onKeyDown={(e) => {
					if (e.key === "Enter") onAdd();
					if (e.key === "Escape") onCancel();
				}}
				placeholder={t("issueDetail.urlPlaceholder")}
				autoFocus
				disabled={linking}
				class="flex-1 min-w-[10rem] max-sm:w-full"
			/>
			<Input
				type="text"
				value={labelValue}
				onInput={(e) => setLabelValue((e.target as HTMLInputElement).value)}
				onKeyDown={(e) => {
					if (e.key === "Enter") onAdd();
					if (e.key === "Escape") onCancel();
				}}
				placeholder={t("issueDetail.urlLabelPlaceholder")}
				disabled={linking}
				class="w-40 max-sm:w-full"
			/>
			<div class="flex gap-2 max-sm:w-full">
				<Button
					onClick={onAdd}
					disabled={linking || !urlValue.trim()}
					variant="primary"
					class="max-sm:flex-1"
				>
					{linking ? t("issueDetail.adding") : t("common.add")}
				</Button>
				<Button onClick={onCancel} disabled={linking} variant="outline" class="max-sm:flex-1">
					{t("common.cancel")}
				</Button>
			</div>
			{linkError && (
				<FormError as="span" class="self-center">
					{linkError}
				</FormError>
			)}
		</div>
	);
}

type AttachMode = "none" | "file" | "wiki" | "url";

function useAttachmentUpload(
	issueId: string,
	workspaceSlug: string | undefined,
	onDone: () => void,
	fetchAttachments: () => Promise<void>
) {
	const [uploadFile, setUploadFile] = useState<File | null>(null);
	const [uploading, setUploading] = useState(false);
	const [uploadError, setUploadError] = useState<string | null>(null);

	function reset() {
		setUploadFile(null);
		setUploadError(null);
	}

	async function uploadAttachment() {
		if (!uploadFile) return;
		setUploading(true);
		setUploadError(null);
		try {
			const form = new FormData();
			form.append("file", uploadFile);
			form.append("entityType", "issue");
			form.append("entityId", issueId);
			await apiFetch("/api/files", { workspaceSlug, method: "POST", body: form });
			onDone();
			await fetchAttachments();
		} catch (e) {
			setUploadError(String(e));
		} finally {
			setUploading(false);
		}
	}

	return {
		uploadFile,
		setUploadFile,
		uploading,
		uploadError,
		setUploadError,
		uploadAttachment,
		reset,
	};
}

function useAttachmentLinks(
	issueId: string,
	workspaceSlug: string | undefined,
	onDone: () => void,
	fetchAttachments: () => Promise<void>
) {
	const [linking, setLinking] = useState(false);
	const [linkError, setLinkError] = useState<string | null>(null);
	const [urlValue, setUrlValue] = useState("");
	const [labelValue, setLabelValue] = useState("");

	function reset() {
		setLinkError(null);
		setUrlValue("");
		setLabelValue("");
	}

	async function linkWikiPage(wikiPageId: string) {
		setLinking(true);
		setLinkError(null);
		try {
			await apiFetch("/api/files/links", {
				workspaceSlug,
				method: "POST",
				body: { kind: "wiki_ref", entityType: "issue", entityId: issueId, wikiPageId },
			});
			onDone();
			await fetchAttachments();
		} catch (e) {
			setLinkError(String(e));
		} finally {
			setLinking(false);
		}
	}

	async function addUrl() {
		if (!urlValue.trim()) return;
		setLinking(true);
		setLinkError(null);
		try {
			await apiFetch("/api/files/links", {
				workspaceSlug,
				method: "POST",
				body: {
					kind: "url",
					entityType: "issue",
					entityId: issueId,
					url: urlValue.trim(),
					label: labelValue.trim() || undefined,
				},
			});
			onDone();
			await fetchAttachments();
		} catch (e) {
			setLinkError(String(e));
		} finally {
			setLinking(false);
		}
	}

	return {
		linking,
		linkError,
		setLinkError,
		urlValue,
		setUrlValue,
		labelValue,
		setLabelValue,
		linkWikiPage,
		addUrl,
		reset,
	};
}

function useAttachmentForms(
	issueId: string,
	workspaceSlug: string | undefined,
	fetchAttachments: () => Promise<void>
) {
	const [mode, setMode] = useState<AttachMode>("none");

	function resetForms() {
		setMode("none");
		upload.reset();
		links.reset();
	}

	const upload = useAttachmentUpload(issueId, workspaceSlug, resetForms, fetchAttachments);
	const links = useAttachmentLinks(issueId, workspaceSlug, resetForms, fetchAttachments);

	// PROJ-876: a failed delete is shown, not swallowed.
	const [deleteError, setDeleteError] = useState<UiError | null>(null);
	async function deleteAttachment(attachmentId: string) {
		setDeleteError(null);
		try {
			await apiFetch(`/api/files/${attachmentId}`, { workspaceSlug, method: "DELETE" });
		} catch (e) {
			setDeleteError(messageRef("issueDetail.deleteAttachmentFailed", { error: String(e) }));
			return;
		}
		await fetchAttachments();
	}

	return { mode, setMode, upload, links, resetForms, deleteAttachment, deleteError };
}

export function AttachmentsSection({
	issueId,
	workspaceSlug,
	attachments,
	fetchAttachments,
}: {
	issueId: string;
	workspaceSlug?: string;
	attachments: Attachment[];
	fetchAttachments: () => Promise<void>;
}) {
	const { mode, setMode, upload, links, resetForms, deleteAttachment, deleteError } =
		useAttachmentForms(issueId, workspaceSlug, fetchAttachments);

	return (
		<section class="mb-8">
			<SectionDivider title={t("issueDetail.attachments", { count: attachments.length })} />

			{deleteError && <FormError class="mb-2">{renderUiError(deleteError)}</FormError>}
			{attachments.length > 0 && (
				<div class="mb-4 flex flex-col gap-2">
					{attachments.map((a) => (
						<AttachmentRow
							key={a.id}
							attachment={a}
							workspaceSlug={workspaceSlug}
							onDelete={() => deleteAttachment(a.id)}
						/>
					))}
				</div>
			)}

			{mode === "file" && (
				<AttachmentUploadForm
					uploadFile={upload.uploadFile}
					setUploadFile={upload.setUploadFile}
					uploadError={upload.uploadError}
					setUploadError={upload.setUploadError}
					uploading={upload.uploading}
					onUpload={upload.uploadAttachment}
					onCancel={resetForms}
				/>
			)}
			{mode === "wiki" && (
				<WikiPageLinkForm
					workspaceSlug={workspaceSlug}
					linking={links.linking}
					linkError={links.linkError}
					setLinkError={links.setLinkError}
					onLink={links.linkWikiPage}
					onCancel={resetForms}
				/>
			)}
			{mode === "url" && (
				<UrlLinkForm
					urlValue={links.urlValue}
					setUrlValue={links.setUrlValue}
					labelValue={links.labelValue}
					setLabelValue={links.setLabelValue}
					linkError={links.linkError}
					setLinkError={links.setLinkError}
					linking={links.linking}
					onAdd={links.addUrl}
					onCancel={resetForms}
				/>
			)}

			{mode === "none" && (
				// One wrapping row on every width — stacked, three one-word actions ate half
				// a phone screen. Each keeps a 44px tap height on phones.
				<div class="flex flex-wrap gap-x-4 gap-y-0" data-testid="attachment-actions">
					<Button variant="ghost" onClick={() => setMode("file")}>
						<PlusIcon className="h-4 w-4" aria-hidden="true" />
						<span>{t("issueDetail.attachFile")}</span>
					</Button>
					<Button variant="ghost" onClick={() => setMode("wiki")}>
						<PlusIcon className="h-4 w-4" aria-hidden="true" />
						<span>{t("issueDetail.linkWikiPage")}</span>
					</Button>
					<Button variant="ghost" onClick={() => setMode("url")}>
						<PlusIcon className="h-4 w-4" aria-hidden="true" />
						<span>{t("issueDetail.addUrl")}</span>
					</Button>
				</div>
			)}
		</section>
	);
}

function CommentItem({
	comment,
	workspaceSlug,
	isEditing,
	editBody,
	editError,
	saving,
	canModify,
	onStartEdit,
	onCancelEdit,
	onChangeBody,
	onSave,
	onDelete,
}: {
	comment: Comment;
	workspaceSlug?: string;
	isEditing: boolean;
	editBody: string;
	editError: UiError | null;
	saving: boolean;
	canModify: boolean;
	onStartEdit: () => void;
	onCancelEdit: () => void;
	onChangeBody: (v: string) => void;
	onSave: () => void;
	onDelete: () => void;
}) {
	const bodyRef = useRef<HTMLDivElement>(null);

	const html = isEditing ? "" : renderMd(comment.body);

	// Hydrate ```mermaid code blocks into rendered diagrams (mirrors WikiPage's effect).
	// isEditing is a dep because cancelling an edit remounts the rendered container
	// with the body unchanged — hydration must run again for the fresh DOM.
	useEffect(() => {
		if (isEditing) return;
		const container = bodyRef.current;
		if (!container) return;
		void drawBlocks(container);
		void hydrateLinkCards(container, workspaceSlug);
	}, [html, isEditing, workspaceSlug]);

	const attribution = formatCommentAttribution(comment, t("issueDetail.attribution.agent"));

	return (
		<div class="px-4 py-3 border border-border rounded-lg mb-3 bg-surface shadow-elevation-sm">
			<div class="flex justify-between gap-2 mb-[0.375rem]">
				<div class="flex items-baseline flex-wrap gap-x-1.5 min-w-0">
					<span class="font-semibold text-sm text-text-base">{attribution.primary}</span>
					{attribution.onBehalfOf && (
						<span class="text-xs text-text-muted">
							{t("issueDetail.attribution.onBehalfOf", { name: attribution.onBehalfOf })}
						</span>
					)}
				</div>
				<div class="flex items-center gap-2 shrink-0">
					<span class="text-xs text-text-muted" title={formatDate(comment.created_at)}>
						{relativeTime(comment.created_at)}
					</span>
					{canModify && !isEditing && (
						<>
							<Button onClick={onStartEdit} variant="outline" size="sm">
								{t("common.edit")}
							</Button>
							<Button
								onClick={onDelete}
								size="sm"
								class="bg-transparent border border-danger-text text-danger-text"
							>
								{t("common.delete")}
							</Button>
						</>
					)}
				</div>
			</div>
			{isEditing ? (
				// The key keeps Preact from reusing this div for the rendered comment, which
				// would drop the editor without unmounting it (PROJ-1280).
				<div key="editor">
					{editError && <FormError class="mb-2">{renderUiError(editError)}</FormError>}
					{/* PROJ-1037: the markdown editor, so a pasted link becomes a card here too. */}
					<div class="mb-2">
						<MarkdownEditor
							value={editBody}
							onChange={onChangeBody}
							minHeight="120px"
							ariaLabel={t("issueDetail.editComment")}
							workspaceSlug={workspaceSlug}
						/>
					</div>
					<div class="flex gap-2">
						<Button onClick={onSave} disabled={saving} variant="primary">
							{saving ? t("common.saving") : t("common.save")}
						</Button>
						<Button onClick={onCancelEdit} disabled={saving} variant="outline">
							{t("common.cancel")}
						</Button>
					</div>
				</div>
			) : (
				<div
					ref={bodyRef}
					class="prose prose-sm max-w-none break-words"
					dangerouslySetInnerHTML={{ __html: html }}
				/>
			)}
		</div>
	);
}

function useCommentEditing(
	issueId: string,
	workspaceSlug: string | undefined,
	fetchComments: () => Promise<void>
) {
	const { ask, dialog } = useConfirm();
	const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
	const [editCommentBody, setEditCommentBody] = useState("");
	const [savingComment, setSavingComment] = useState(false);
	const [editCommentError, setEditCommentError] = useState<UiError | null>(null);

	function startEditComment(comment: Comment) {
		setEditingCommentId(comment.id);
		setEditCommentBody(comment.body);
		setEditCommentError(null);
	}

	function cancelEditComment() {
		setEditingCommentId(null);
		setEditCommentError(null);
	}

	async function saveEditComment(commentId: string) {
		setSavingComment(true);
		setEditCommentError(null);
		try {
			await apiFetch(`/api/issues/${issueId}/comments/${commentId}`, {
				workspaceSlug,
				method: "PATCH",
				body: { body: editCommentBody },
			});
			setEditingCommentId(null);
			await fetchComments();
		} catch (e) {
			setEditCommentError(messageRef("issueDetail.saveFailed", { error: String(e) }));
		} finally {
			setSavingComment(false);
		}
	}

	async function doDeleteComment(commentId: string) {
		const ok = await ask({
			title: t("issueDetail.deleteCommentTitle"),
			confirmLabel: t("common.delete"),
			message: t("issueDetail.deleteCommentMessage"),
		});
		if (!ok) return;
		try {
			await apiFetch(`/api/issues/${issueId}/comments/${commentId}`, {
				workspaceSlug,
				method: "DELETE",
			});
			await fetchComments();
		} catch {
			// non-fatal
		}
	}

	return {
		editingCommentId,
		editCommentBody,
		setEditCommentBody,
		savingComment,
		editCommentError,
		startEditComment,
		cancelEditComment,
		saveEditComment,
		doDeleteComment,
		confirmDialog: dialog,
	};
}

function useNewCommentForm(
	issueId: string,
	workspaceSlug: string | undefined,
	fetchComments: () => Promise<void>
) {
	const [newComment, setNewComment] = useState("");
	const [postingComment, setPostingComment] = useState(false);
	const [commentError, setCommentError] = useState<UiError | null>(null);
	const key = draftKey(workspaceSlug, issueId, "comment");

	// Restore any unsent comment. Keyed on issueId so switching issues picks up that
	// issue's own draft rather than carrying text across.
	useEffect(() => {
		setNewComment(loadDraft(key) ?? "");
	}, [key]);

	function updateComment(value: string) {
		setNewComment(value);
		saveDraft(key, value);
	}

	async function submitComment(e: Event) {
		e.preventDefault();
		if (!newComment.trim()) return;
		setPostingComment(true);
		setCommentError(null);
		try {
			await apiFetch(`/api/issues/${issueId}/comments`, {
				workspaceSlug,
				method: "POST",
				body: { body: newComment.trim() },
			});
			// Only discard the draft once the server has it — a failed post keeps the text.
			clearDraft(key);
			setNewComment("");
			await fetchComments();
		} catch (e) {
			setCommentError(messageRef("issueDetail.postCommentFailed", { error: String(e) }));
		} finally {
			setPostingComment(false);
		}
	}

	return { newComment, setNewComment: updateComment, postingComment, commentError, submitComment };
}

export function CommentsSection({
	issueId,
	workspaceSlug,
	comments,
	currentUserId,
	fetchComments,
}: {
	issueId: string;
	workspaceSlug?: string;
	comments: Comment[];
	currentUserId: string | null;
	fetchComments: () => Promise<void>;
}) {
	const {
		editingCommentId,
		editCommentBody,
		setEditCommentBody,
		savingComment,
		editCommentError,
		startEditComment,
		cancelEditComment,
		saveEditComment,
		doDeleteComment,
		confirmDialog,
	} = useCommentEditing(issueId, workspaceSlug, fetchComments);

	const { newComment, setNewComment, postingComment, commentError, submitComment } =
		useNewCommentForm(issueId, workspaceSlug, fetchComments);
	// Open straight away when a saved draft exists, so it's never hidden behind a prompt.
	const [composing, setComposing] = useState(() => newComment.trim() !== "");
	useEffect(() => {
		if (newComment.trim() !== "") setComposing(true);
	}, [newComment]);

	return (
		<section>
			<SectionDivider title={t("issueDetail.comments", { count: comments.length })} />

			{comments.length === 0 ? (
				<EmptyState compact title={t("issueDetail.noComments")} />
			) : (
				<div class="mb-6">
					{comments.map((c) => (
						<CommentItem
							key={c.id}
							comment={c}
							workspaceSlug={workspaceSlug}
							isEditing={editingCommentId === c.id}
							editBody={editCommentBody}
							editError={editCommentError}
							saving={savingComment}
							canModify={!!currentUserId && c.author_id === currentUserId}
							onStartEdit={() => startEditComment(c)}
							onCancelEdit={cancelEditComment}
							onChangeBody={setEditCommentBody}
							onSave={() => saveEditComment(c.id)}
							onDelete={() => doDeleteComment(c.id)}
						/>
					))}
				</div>
			)}

			<form onSubmit={submitComment}>
				{commentError && <FormError class="mb-2">{renderUiError(commentError)}</FormError>}
				{composing ? (
					<>
						{/* PROJ-1037: the markdown editor (16px text on phones, like the textarea it
						    replaced), so a pasted link becomes a card here too. */}
						<div class="mb-2">
							<MarkdownEditor
								value={newComment}
								onChange={setNewComment}
								minHeight="120px"
								ariaLabel={t("issueDetail.addComment")}
								workspaceSlug={workspaceSlug}
								autoFocus={!newComment}
							/>
						</div>
						<div class="flex gap-2 max-sm:flex-col">
							<Button
								type="submit"
								disabled={postingComment || !newComment.trim()}
								variant="primary"
								class="max-sm:w-full"
							>
								{postingComment ? t("issueDetail.posting") : t("issueDetail.comment")}
							</Button>
							{!newComment.trim() && (
								<Button
									type="button"
									variant="outline"
									class="max-sm:w-full"
									onClick={() => setComposing(false)}
								>
									{t("common.cancel")}
								</Button>
							)}
						</div>
					</>
				) : (
					// Progressive disclosure: a one-line prompt until you choose to write. The
					// full editor (toolbar, preview pane, CodeMirror chunk) loads on demand.
					<button
						type="button"
						onClick={() => setComposing(true)}
						class="w-full min-h-[44px] px-3 py-2 text-left text-sm text-text-muted bg-bg
							border border-border-control rounded-sm cursor-text hover:border-text-muted"
					>
						{t("issueDetail.addCommentPrompt")}
					</button>
				)}
			</form>
			{confirmDialog}
		</section>
	);
}

function StatusField({
	issue,
	statuses,
	updatingStatus,
	changeStatus,
}: {
	issue: IssueData;
	statuses: TaskStatus[];
	updatingStatus: boolean;
	changeStatus: (statusId: string) => void;
}) {
	if (statuses.length > 0) {
		return (
			<Select
				ariaLabel={t("issueDetail.changeStatus")}
				value={issue.status_id ?? ""}
				disabled={updatingStatus}
				compact
				onChange={(v) => changeStatus(v)}
				options={statuses.map((s) => ({ value: s.id, label: s.name }))}
				buttonStyle={{ color: categoryColor(issue.status_category), fontWeight: 500 }}
			/>
		);
	}
	if (issue.status_name) {
		return (
			<span class="text-sm font-medium" style={{ color: categoryColor(issue.status_category) }}>
				{issue.status_name}
			</span>
		);
	}
	return <span class="text-sm text-text-muted">—</span>;
}

function TypeField({
	issue,
	taskTypes,
	updatingType,
	typeChangeError,
	changeType,
}: {
	issue: IssueData;
	taskTypes: TaskType[];
	updatingType: boolean;
	typeChangeError: string | null;
	changeType: (typeId: string) => void;
}) {
	if (taskTypes.length > 0) {
		return (
			<>
				<Select
					ariaLabel={t("issueDetail.changeType")}
					value={issue.type_id ?? ""}
					disabled={updatingType}
					compact
					onChange={(v) => changeType(v)}
					options={[
						{ value: "", label: t("issueDetail.noType") },
						...taskTypes.map((t) => ({ value: t.id, label: t.name })),
					]}
				/>
				{/* PROJ-602: without this, a rejected type change (e.g. demoting an epic
					that still has children) reverts the dropdown with zero explanation. */}
				{typeChangeError && <FormError class="mt-1">{typeChangeError}</FormError>}
			</>
		);
	}
	if (issue.type_name) {
		return <span class="text-sm text-text-base">{issue.type_name}</span>;
	}
	return <span class="text-sm text-text-muted">—</span>;
}

function PointsField({
	issueId,
	workspaceSlug,
	storyPointsValue,
	fetchIssue,
}: {
	issueId: string;
	workspaceSlug?: string;
	storyPointsValue: string;
	fetchIssue: () => Promise<void>;
}) {
	const [editingPoints, setEditingPoints] = useState(false);
	const [pointsValue, setPointsValue] = useState("");
	const [savingPoints, setSavingPoints] = useState(false);
	const [pointsError, setPointsError] = useState<UiError | null>(null);

	function startEditPoints() {
		setPointsValue(storyPointsValue);
		setPointsError(null);
		setEditingPoints(true);
	}

	const savingRef = useRef(false);

	async function savePoints() {
		if (savingRef.current) return;
		const parsed = parseStoryPoints(pointsValue);
		if (pointsValue.trim() !== "" && parsed === null) {
			setPointsError(messageRef("issueDetail.pointsErrorInvalid"));
			return;
		}
		setPointsError(null);
		savingRef.current = true;
		setSavingPoints(true);
		try {
			await apiFetch(`/api/issues/${issueId}`, {
				workspaceSlug,
				method: "PATCH",
				body: { customFields: { story_points: parsed === null ? null : String(parsed) } },
			});
			setEditingPoints(false);
			await fetchIssue();
		} catch {
			setPointsError(messageRef("issueDetail.pointsErrorSave"));
		} finally {
			savingRef.current = false;
			setSavingPoints(false);
		}
	}

	if (editingPoints) {
		return (
			<span class="inline-flex flex-col gap-1">
				<span class="inline-flex items-center gap-1">
					<Input
						type="text"
						inputMode="decimal"
						spellcheck={false}
						autoComplete="off"
						aria-label={t("issueDetail.storyPoints")}
						aria-invalid={pointsError ? true : undefined}
						aria-describedby={pointsError ? "points-error" : undefined}
						value={pointsValue}
						onInput={(e) => {
							setPointsValue((e.target as HTMLInputElement).value);
							setPointsError(null);
						}}
						onKeyDown={(e) => {
							if (e.key === "Enter") savePoints();
							if (e.key === "Escape") setEditingPoints(false);
						}}
						onBlur={savePoints}
						disabled={savingPoints}
						autoFocus
						class="w-16 text-center"
					/>
					<span class="text-xs text-text-muted">{t("issueDetail.pointsUnit")}</span>
				</span>
				{pointsError && (
					<FormError as="span" id="points-error">
						{renderUiError(pointsError)}
					</FormError>
				)}
			</span>
		);
	}

	return (
		<Button
			variant="ghost"
			onClick={startEditPoints}
			title={t("issueDetail.editStoryPoints")}
			aria-label={
				storyPointsValue
					? t("issueDetail.storyPointsEdit", { value: storyPointsValue })
					: t("issueDetail.setStoryPoints")
			}
			class="text-text-base"
		>
			<span>
				{storyPointsValue ? t("issueDetail.pointsValue", { value: storyPointsValue }) : "—"}
			</span>
			<span class="text-text-muted">
				<PencilIcon className="h-3.5 w-3.5" aria-hidden="true" />
			</span>
		</Button>
	);
}

export function SidebarPanel({
	issue,
	issueId,
	workspaceSlug,
	statuses,
	taskTypes,
	members,
	sprints,
	updatingStatus,
	updatingPriority,
	updatingSprint,
	updatingType,
	typeChangeError,
	changeStatus,
	changePriority,
	changeAssignees,
	changeSprint,
	changeType,
	projectTags,
	tagsError,
	changeTags,
	canEditTags = true,
	fetchIssue,
}: {
	issue: IssueData;
	issueId: string;
	workspaceSlug?: string;
	statuses: TaskStatus[];
	taskTypes: TaskType[];
	members: Member[];
	sprints: SprintOption[];
	updatingStatus: boolean;
	updatingPriority: boolean;
	updatingAssignee: boolean;
	updatingSprint: boolean;
	updatingType: boolean;
	typeChangeError: string | null;
	changeStatus: (statusId: string) => void;
	changePriority: (priority: string) => void;
	changeAssignees: (assigneeIds: string[]) => void;
	changeSprint: (sprintId: string) => void;
	changeType: (typeId: string) => void;
	projectTags: ReadonlyArray<TagChipData> | null;
	tagsError: string | null;
	changeTags: (names: string[]) => void;
	/** False for the read-only public viewer: chips only, no picker. */
	canEditTags?: boolean;
	fetchIssue: () => Promise<void>;
}) {
	const priorityStyle = PRIORITY_COLORS[issue.priority] ?? PRIORITY_COLORS.none;
	const storyPointsField = (issue.customFields ?? []).find((f) => f.key === "story_points");

	return (
		<div class="w-[264px] shrink-0 max-sm:w-full sticky top-4 self-start">
			<div class="rounded-lg border border-border bg-surface px-4 py-2 divide-y divide-border">
				<SidebarField label={t("issueDetail.field.status")}>
					<StatusField
						issue={issue}
						statuses={statuses}
						updatingStatus={updatingStatus}
						changeStatus={changeStatus}
					/>
				</SidebarField>

				<SidebarField label={t("issueDetail.field.type")}>
					<TypeField
						issue={issue}
						taskTypes={taskTypes}
						updatingType={updatingType}
						typeChangeError={typeChangeError}
						changeType={changeType}
					/>
				</SidebarField>

				<SidebarField label={t("issueDetail.field.priority")}>
					<Select
						ariaLabel={t("issueDetail.changePriority")}
						value={issue.priority}
						disabled={updatingPriority}
						compact
						capitalize
						onChange={(v) => changePriority(v)}
						options={PRIORITY_OPTIONS}
						buttonStyle={{
							color: priorityStyle.text,
							background: priorityStyle.bg,
							fontWeight: 500,
							borderColor: "transparent",
						}}
					/>
				</SidebarField>

				<SidebarField label={t("issueDetail.field.assignees")}>
					{members.length > 0 ? (
						<MultiSelect
							ariaLabel={t("issueDetail.changeAssignees")}
							values={issueAssignees(issue).map((a) => a.id)}
							compact
							onChange={changeAssignees}
							options={[
								...members.map((m) => ({ value: m.id, label: m.name ?? m.email })),
								...issueAssignees(issue)
									.filter((a) => !members.some((m) => m.id === a.id))
									.map((a) => ({ value: a.id, label: a.name ?? a.id })),
							]}
						/>
					) : (
						<span class="text-sm text-text-base" title={assigneeNames(issueAssignees(issue))}>
							{assigneeLabel(issueAssignees(issue)) === t("common.unassigned")
								? "—"
								: assigneeLabel(issueAssignees(issue))}
						</span>
					)}
				</SidebarField>

				<SidebarField label={t("issueDetail.field.tags")}>
					{canEditTags ? (
						<TagPicker
							ariaLabel={t("issueDetail.field.tags")}
							values={issueTagNames(issue)}
							knownTags={[...(projectTags ?? []), ...(issue.tags ?? [])]}
							onChange={changeTags}
							compact
						/>
					) : issue.tags?.length ? (
						<TagChips tags={issue.tags} />
					) : (
						<span class="text-sm text-text-base">—</span>
					)}
					{tagsError && <FormError class="mt-1">{tagsError}</FormError>}
				</SidebarField>

				<SidebarField label={t("issueDetail.field.sprint")}>
					{sprints.length > 0 ? (
						<Select
							ariaLabel={t("issueDetail.changeSprint")}
							value={issue.sprint_id ?? ""}
							disabled={updatingSprint}
							compact
							onChange={changeSprint}
							options={[
								{ value: "", label: t("issueDetail.noSprint") },
								...sprints.map((s) => ({ value: s.id, label: s.name })),
							]}
						/>
					) : (
						<span class="text-sm text-text-base">—</span>
					)}
				</SidebarField>

				<SidebarField label={t("issueDetail.field.points")}>
					<PointsField
						issueId={issueId}
						workspaceSlug={workspaceSlug}
						storyPointsValue={storyPointsField?.value ?? ""}
						fetchIssue={fetchIssue}
					/>
				</SidebarField>

				{issue.project_name && (
					<SidebarField label={t("issueDetail.field.project")}>
						<span class="text-sm text-text-base">
							{issue.project_name}
							{issue.project_key && <span class="text-text-muted"> ({issue.project_key})</span>}
						</span>
					</SidebarField>
				)}

				<SidebarField label={t("issueDetail.field.created")}>
					<span class="text-sm text-text-base">{formatDate(issue.created_at)}</span>
				</SidebarField>

				<SidebarField label={t("issueDetail.field.updated")}>
					<span class="text-sm text-text-base">{formatDate(issue.updated_at)}</span>
				</SidebarField>
			</div>
		</div>
	);
}
