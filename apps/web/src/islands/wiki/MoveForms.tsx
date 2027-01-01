import { useEffect, useState } from "preact/hooks";
import { messageRef, renderUiError, t, type UiError } from "../../i18n";
import { ApiError, apiFetch } from "../../utils/api-client";
import { resolveWorkspaceSlug } from "../../utils/workspace";
import type { ProjectLookup as ProjectOption } from "../board-utils";
import { Button } from "../ui/Button";
import { FormError } from "../ui/FormError";
import type { SelectOption } from "../ui/Select";
import Select from "../ui/Select";
import type { WikiPageData } from "./types";

export function MovePageForm({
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

// PROJ-237: re-parent a page from the page menu. Backend validation (cycle guard,
// workspace scoping) already exists on PUT /api/wiki/:slug — this is UI-only.
export function useMovePage(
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
