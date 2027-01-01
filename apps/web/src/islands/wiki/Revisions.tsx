import { useState } from "preact/hooks";
import { messageRef, renderUiError, t, type UiError } from "../../i18n";
import { formatDateTime } from "../../lib/date";
import { apiFetch } from "../../utils/api-client";
import { Button } from "../ui/Button";
import { FormError } from "../ui/FormError";
import { Loading } from "../ui/Loading";
import type { ActionError, Ask, WikiPageData, WikiRevision } from "./types";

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

export function RevisionsHistory({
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

export function useWikiRestore(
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
