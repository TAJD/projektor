import { useState } from "preact/hooks";
import { apiFetch } from "../../utils/api-client";
import type { Page } from "../../utils/paginate";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { FormError } from "../ui/FormError";
import type { CompletionSummary } from "./CompletionSummaryPanel";
import { SprintFormDialog, type SprintPatch } from "./SprintFormDialog";
import { fetchSprintIssues } from "./sprint-issues";
import type { SprintRecord } from "./types";

interface Props {
	sprint: SprintRecord;
	workspaceSlug?: string;
	onChanged: (patch: SprintPatch & { status?: SprintRecord["status"] }) => void | Promise<void>;
	onCompleted: (summary: CompletionSummary) => void;
	onDeleted: () => void | Promise<void>;
}

function deleteWarning(count: number): string {
	if (count === 0) return "No issues are in this sprint.";
	const what = count === 1 ? "1 issue will leave" : `${count} issues will leave`;
	return `${what} this sprint. The ${count === 1 ? "issue itself is" : "issues themselves are"} kept.`;
}

function useStatusChange({ sprint, workspaceSlug, onChanged, onCompleted }: Props) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [confirming, setConfirming] = useState(false);

	async function setStatus(status: SprintRecord["status"]) {
		setBusy(true);
		setError(null);
		try {
			const issues =
				status === "completed" ? await fetchSprintIssues(sprint.id, workspaceSlug) : [];
			await apiFetch(`/api/sprints/${sprint.id}`, {
				method: "PATCH",
				workspaceSlug,
				body: { status },
			});
			setConfirming(false);
			if (status === "completed") onCompleted({ sprint, issues });
			await onChanged({ status });
		} catch (e) {
			setError(String(e));
		} finally {
			setBusy(false);
		}
	}

	function ask(open: boolean) {
		setError(null);
		setConfirming(open);
	}

	return { busy, error, confirming, ask, setStatus };
}

function useSprintDelete({ sprint, workspaceSlug, onDeleted }: Props) {
	const [open, setOpen] = useState(false);
	const [count, setCount] = useState<number | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function ask() {
		setOpen(true);
		setCount(null);
		setError(null);
		try {
			const page = await apiFetch<Page<unknown> & { total: number }>(
				`/api/issues?sprintId=${encodeURIComponent(sprint.id)}&limit=1`,
				{ workspaceSlug }
			);
			setCount(page.total);
		} catch {
			setError("Couldn't count the issues in this sprint. Close this and try again.");
		}
	}

	async function confirm() {
		setBusy(true);
		setError(null);
		try {
			await apiFetch(`/api/sprints/${sprint.id}`, { method: "DELETE", workspaceSlug });
			await onDeleted();
			setOpen(false);
		} catch (e) {
			setError(String(e));
		} finally {
			setBusy(false);
		}
	}

	return { open, count, busy, error, ask, confirm, cancel: () => setOpen(false) };
}

/** Start, complete or reopen, edit and delete. Render only for people who can write. */
export function SprintActions(props: Readonly<Props>) {
	const { sprint, workspaceSlug, onChanged } = props;
	const status = useStatusChange(props);
	const del = useSprintDelete(props);
	const [editing, setEditing] = useState(false);

	return (
		<>
			{sprint.status === "planned" && (
				<Button variant="outline" disabled={status.busy} onClick={() => status.setStatus("active")}>
					Start sprint
				</Button>
			)}
			{sprint.status === "active" && (
				<Button variant="outline" onClick={() => status.ask(true)}>
					Complete sprint
				</Button>
			)}
			{sprint.status === "completed" && (
				<Button variant="outline" disabled={status.busy} onClick={() => status.setStatus("active")}>
					Reopen sprint
				</Button>
			)}
			<Button
				variant="outline"
				aria-label={`Edit sprint ${sprint.name}`}
				onClick={() => setEditing(true)}
			>
				Edit
			</Button>
			<Button variant="danger" aria-label={`Delete sprint ${sprint.name}`} onClick={del.ask}>
				Delete
			</Button>
			{status.error && !status.confirming && (
				<FormError class="w-full m-0">{status.error}</FormError>
			)}

			{editing && (
				<SprintFormDialog
					sprint={sprint}
					workspaceSlug={workspaceSlug}
					onClose={() => setEditing(false)}
					onSaved={onChanged}
				/>
			)}
			<ConfirmDialog
				open={status.confirming}
				title="Mark complete?"
				confirmLabel={status.busy ? "…" : "Yes, complete"}
				busy={status.busy}
				tone="primary"
				onConfirm={() => status.setStatus("completed")}
				onCancel={() => status.ask(false)}
			>
				<span class="[overflow-wrap:anywhere]">Complete “{sprint.name}”?</span>
				{status.error && <FormError class="mt-2">{status.error}</FormError>}
			</ConfirmDialog>
			<ConfirmDialog
				open={del.open}
				title="Delete sprint?"
				confirmLabel={del.busy ? "Deleting…" : "Delete sprint"}
				busy={del.busy}
				confirmDisabled={del.count === null}
				onConfirm={del.confirm}
				onCancel={del.cancel}
			>
				<p class="m-0 mb-2 [overflow-wrap:anywhere]">Delete “{sprint.name}”?</p>
				{del.count === null ? (
					!del.error && <p class="m-0">Counting issues…</p>
				) : (
					<p class="m-0">{deleteWarning(del.count)} This can't be undone.</p>
				)}
				{del.error && <FormError class="mt-2">{del.error}</FormError>}
			</ConfirmDialog>
		</>
	);
}
