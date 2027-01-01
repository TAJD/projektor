import { useCallback, useEffect, useState } from "preact/hooks";
import { messageRef, renderUiError, t, type UiError } from "../../i18n";
import { ApiError, ApiOfflineError, apiFetch } from "../../utils/api-client";
import { usePublicViewer } from "../../utils/public-viewer";
import { formatBytes } from "../issue-detail-helpers";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { ButtonRow } from "../ui/ButtonRow";
import { FormError } from "../ui/FormError";
import { XMarkIcon } from "../ui/icons";
import type { Attachment, WikiPageData } from "./types";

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

export function AttachmentsPanel({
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

export function useWikiAttachments(workspaceSlug: string | undefined, page: WikiPageData | null) {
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

	// PROJ-494: files added while editing the page. The same endpoint as the "Attach file"
	// form above: an inline file is an attachment that the text also links to. Returns a URL
	// carrying `?workspace=` so the <img> tag rendering it (a plain browser subresource load,
	// no custom headers) can still resolve the workspace — see middleware/workspace.ts.
	async function uploadInlineFile(file: File): Promise<string> {
		if (!page) throw new Error("No page is open");
		const form = new FormData();
		form.append("file", file);
		form.append("entityType", "wiki_page");
		form.append("entityId", page.id);
		try {
			const result = await apiFetch<{ id: string }>("/api/files", {
				workspaceSlug,
				method: "POST",
				body: form,
			});
			void fetchAttachments(page.id);
			const qs = workspaceSlug ? `?workspace=${encodeURIComponent(workspaceSlug)}` : "";
			return `/api/files/${result.id}${qs}`;
		} catch (e) {
			if (e instanceof ApiOfflineError) throw new Error(t("shell.offline"));
			throw e instanceof ApiError ? new Error(e.detail) : e;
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
		uploadInlineFile,
	};
}
