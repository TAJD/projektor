import type { Dispatch, StateUpdater } from "preact/hooks";
import { useRef, useState } from "preact/hooks";
import { messageRef, type UiError } from "../../i18n";
import { apiFetch } from "../../utils/api-client";
import {
	type AssigneeRef,
	type Issue,
	localRank,
	type RankTarget,
	type TaskStatus,
} from "../board-utils";

/** Owns the status/priority/assignee PATCH flows shared by the board, backlog, and list views. */
export function useIssueMutations(
	workspaceSlug: string | undefined,
	statuses: readonly TaskStatus[],
	setIssues: Dispatch<StateUpdater<Issue[]>>,
	fetchIssues: () => Promise<void>
) {
	const [updatingId, setUpdatingId] = useState<string | null>(null);
	const [updatingPriorityId, setUpdatingPriorityId] = useState<string | null>(null);
	const [updateError, setUpdateError] = useState<UiError | null>(null);
	const statusInFlight = useRef(new Set<string>());
	const priorityInFlight = useRef(new Set<string>());
	const assigneePending = useRef(new Map<string, string[] | null>());
	const moveQueue = useRef<Promise<void>>(Promise.resolve());

	async function changeStatus(issueId: string, statusId: string) {
		const status = statuses.find((s) => s.id === statusId);
		if (!status || statusInFlight.current.has(issueId)) return;
		statusInFlight.current.add(issueId);

		setUpdateError(null);
		setIssues((prev) =>
			prev.map((i) =>
				i.id === issueId
					? {
							...i,
							status_id: status.id,
							status_key: status.key,
							status_name: status.name,
							status_category: status.category,
						}
					: i
			)
		);

		setUpdatingId(issueId);
		try {
			await apiFetch(`/api/issues/${issueId}`, {
				method: "PATCH",
				workspaceSlug,
				body: { statusId },
			});
		} catch (e) {
			setUpdateError(messageRef("issues.error.statusUpdate", { error: String(e) }));
			// Revert by refetching authoritative data
			await fetchIssues();
		} finally {
			statusInFlight.current.delete(issueId);
			setUpdatingId((cur) => (cur === issueId ? null : cur));
		}
	}

	async function changePriority(issueId: string, priority: string) {
		if (priorityInFlight.current.has(issueId)) return;
		priorityInFlight.current.add(issueId);
		setUpdateError(null);
		setIssues((prev) => prev.map((i) => (i.id === issueId ? { ...i, priority } : i)));

		setUpdatingPriorityId(issueId);
		try {
			await apiFetch(`/api/issues/${issueId}`, {
				method: "PATCH",
				workspaceSlug,
				body: { priority },
			});
		} catch (e) {
			setUpdateError(messageRef("issues.error.priorityUpdate", { error: String(e) }));
			await fetchIssues();
		} finally {
			priorityInFlight.current.delete(issueId);
			setUpdatingPriorityId((cur) => (cur === issueId ? null : cur));
		}
	}

	async function changeAssignees(issueId: string, assignees: AssigneeRef[]) {
		setUpdateError(null);
		setIssues((prev) =>
			prev.map((i) =>
				i.id === issueId
					? {
							...i,
							assignee_id: assignees[0]?.id ?? null,
							assignee_name: assignees[0]?.name ?? null,
							assignees,
						}
					: i
			)
		);

		const ids = assignees.map((a) => a.id);
		const pending = assigneePending.current;
		if (pending.has(issueId)) {
			pending.set(issueId, ids);
			return;
		}
		let next: string[] | null = ids;
		while (next) {
			pending.set(issueId, null);
			try {
				await apiFetch(`/api/issues/${issueId}`, {
					method: "PATCH",
					workspaceSlug,
					body: { assigneeIds: next },
				});
			} catch (e) {
				setUpdateError(messageRef("issues.error.assigneeUpdate", { error: String(e) }));
				await fetchIssues();
			}
			next = pending.get(issueId) ?? null;
		}
		pending.delete(issueId);
	}

	function setRank(issueId: string, rank: (prev: Issue[]) => string | undefined) {
		setIssues((prev) => {
			const next = rank(prev);
			return prev.map((i) => (i.id === issueId ? { ...i, rank: next } : i));
		});
	}

	function moveIssue(issueId: string, target: RankTarget) {
		setUpdateError(null);
		let previous: string | undefined;
		setRank(issueId, (prev) => {
			previous = prev.find((i) => i.id === issueId)?.rank;
			return localRank(prev, issueId, target) ?? previous;
		});
		const send = async () => {
			try {
				const res = await apiFetch<{ rank: string }>(`/api/issues/${issueId}/rank`, {
					method: "POST",
					workspaceSlug,
					body: target,
				});
				setRank(issueId, () => res.rank);
			} catch (e) {
				setUpdateError(messageRef("issues.error.reorder", { error: String(e) }));
				setRank(issueId, () => previous);
			}
		};
		moveQueue.current = moveQueue.current.then(send);
		return moveQueue.current;
	}

	return {
		updatingId,
		updatingPriorityId,
		updateError,
		changeStatus,
		changePriority,
		changeAssignees,
		moveIssue,
	};
}
