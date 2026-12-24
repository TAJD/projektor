import { useEffect, useRef, useState } from "preact/hooks";
import { messageRef, renderUiError, t, type UiError } from "../i18n";
import {
	foldTagName,
	type ProjectTag,
	TAG_NAME_MAX,
	trimTagName,
	useProjectTags,
} from "../lib/project-tags";
import { ApiError, apiFetch } from "../utils/api-client";
import { PROJECT_COLORS } from "../utils/project-color";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { Button } from "./ui/Button";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { EmptyState } from "./ui/EmptyState";
import { FormError } from "./ui/FormError";
import { Input } from "./ui/Input";
import { CheckIcon } from "./ui/icons";
import { Loading } from "./ui/Loading";
import { TagChip } from "./ui/TagChips";

const HEADING_CLASS = "subsection-title m-0 mb-2 outline-none";
const INPUT_CLASS = "flex-1 min-w-0";

const issueCount = (n: number) => t("shared.issueCount", { count: n });
const colorName = (value: string) =>
	PROJECT_COLORS.find((c) => c.value === value.toLowerCase())?.name ?? value;

function errorText(e: unknown): string {
	if (e instanceof ApiError && e.detail && e.detail !== String(e.status)) return e.detail;
	return e instanceof Error ? e.message : String(e);
}

const errorStatus = (e: unknown) => (e instanceof ApiError ? e.status : null);

function focusFirstButton(el: HTMLElement | null) {
	el?.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus();
}

function focusIsFree(scope: Element | null) {
	const active = document.activeElement;
	return !active || active === document.body || Boolean(scope?.contains(active));
}

function findMergeTarget(
	list: readonly ProjectTag[],
	tag: ProjectTag,
	newName: string
): ProjectTag | undefined {
	const fold = foldTagName(newName);
	if (fold === foldTagName(tag.name)) return undefined;
	return list.find((t) => t.id !== tag.id && foldTagName(t.name) === fold);
}

interface MergePlan {
	target: ProjectTag;
	count: number;
}

function mergeMessage(
	tag: ProjectTag,
	plan: MergePlan,
	newName: string,
	color: string | undefined
): string {
	const { target } = plan;
	const params = {
		target: target.name,
		tag: tag.name,
		newName,
		color: color ? colorName(color) : "",
		count: plan.count,
	};
	const renames = newName !== target.name;
	const recolours =
		color !== undefined && color !== "" && color.toLowerCase() !== target.color.toLowerCase();
	if (renames && recolours) return t("settings.tags.mergeRenameRecolour", params);
	if (renames) return t("settings.tags.mergeRename", params);
	if (recolours) return t("settings.tags.mergeRecolour", params);
	return t("settings.tags.mergePlain", params);
}

function useSwallowEscape(active: boolean) {
	useEffect(() => {
		if (!active) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") e.preventDefault();
		};
		document.addEventListener("keydown", onKeyDown, true);
		return () => document.removeEventListener("keydown", onKeyDown, true);
	}, [active]);
}

type Permission = "loading" | "admin" | "member" | "error";

function useTagPermission(projectId: string, workspaceSlug: string | undefined) {
	const [permission, setPermission] = useState<Permission>("loading");
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		setPermission("loading");
		let cancelled = false;
		const ws = encodeURIComponent(resolveWorkspaceSlug(workspaceSlug));
		apiFetch<Array<{ id: string; role?: string }>>(
			`/api/workspaces/${ws}/projects?writable=true&includeArchived=true`,
			{ workspaceSlug }
		)
			.then((rows) => {
				const row = Array.isArray(rows) ? rows.find((p) => p.id === projectId) : undefined;
				if (!cancelled) setPermission(row?.role === "admin" ? "admin" : "member");
			})
			.catch(() => {
				if (!cancelled) setPermission("error");
			});
		return () => {
			cancelled = true;
		};
	}, [projectId, workspaceSlug, attempt]);
	return { permission, retry: () => setAttempt((a) => a + 1) };
}

function ColorSwatches({
	value,
	disabled,
	onPick,
}: Readonly<{ value: string; disabled: boolean; onPick: (color: string) => void }>) {
	return (
		<fieldset
			class="border-0 p-0 m-0 flex items-center flex-wrap"
			aria-label={t("settings.tags.tagColour")}
		>
			{PROJECT_COLORS.map((c) => {
				const selected = value.toLowerCase() === c.value;
				return (
					<button
						key={c.value}
						type="button"
						title={c.name}
						aria-label={t("settings.tags.colourSwatch", { color: c.name })}
						aria-pressed={selected}
						disabled={disabled}
						onClick={() => onPick(c.value)}
						class="w-10 h-11 p-0 border-0 bg-transparent rounded-full cursor-pointer disabled:opacity-(--disabled-opacity) inline-flex items-center justify-center"
					>
						<span
							aria-hidden="true"
							class="w-7 h-7 rounded-full border-2 inline-flex items-center justify-center"
							style={{
								backgroundColor: c.value,
								borderColor: selected ? "var(--text-base)" : "transparent",
								color: "#fff",
								textShadow: "0 1px 2px rgba(0,0,0,0.55)",
							}}
						>
							{selected ? <CheckIcon className="h-3 w-3" aria-hidden="true" /> : null}
						</span>
					</button>
				);
			})}
		</fieldset>
	);
}

type TagApi = (
	method: "PATCH" | "DELETE",
	tagId: string,
	body?: unknown
) => Promise<{ mergedFrom?: string } | null>;

interface TagActions {
	api: TagApi;
	fetchTags: () => Promise<ProjectTag[]>;
	reload: () => void;
}

type Done = (notice: string | null) => void;

function TagEditForm({
	tag,
	actions,
	onDone,
}: Readonly<{ tag: ProjectTag; actions: TagActions; onDone: Done }>) {
	const [name, setName] = useState(tag.name);
	const [color, setColor] = useState(tag.color);
	const [merge, setMerge] = useState<MergePlan | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<UiError | null>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const confirmRef = useRef<HTMLDivElement>(null);
	const formRef = useRef<HTMLFormElement>(null);
	const focusedOnce = useRef(false);
	useSwallowEscape(busy);

	useEffect(() => {
		if (busy) return;
		if (focusedOnce.current && !focusIsFree(formRef.current)) return;
		focusedOnce.current = true;
		if (merge) focusFirstButton(confirmRef.current);
		else inputRef.current?.focus();
	}, [merge, busy, error]);

	async function planMerge(newName: string): Promise<MergePlan | null> {
		const fresh = await actions.fetchTags();
		const target = findMergeTarget(fresh, tag, newName);
		if (!target) return null;
		actions.reload();
		const self = fresh.find((t) => t.id === tag.id);
		return { target, count: self?.usageCount ?? tag.usageCount };
	}

	async function submit(confirmed: MergePlan | null) {
		const trimmed = trimTagName(name);
		if (!trimmed) {
			setError(messageRef("settings.tags.nameRequired"));
			return;
		}
		const body: { name?: string; color?: string } = {};
		if (trimmed !== tag.name) body.name = trimmed;
		if (color !== tag.color) body.color = color;
		if (body.name === undefined && body.color === undefined) return onDone(null);
		setBusy(true);
		setError(null);
		try {
			if (body.name !== undefined && !confirmed) {
				const plan = await planMerge(trimmed);
				if (plan) {
					setMerge(plan);
					setBusy(false);
					return;
				}
			}
			const res = await actions.api("PATCH", tag.id, body);
			const merged = confirmed !== null || Boolean(res?.mergedFrom);
			onDone(
				merged
					? t("settings.tags.noticeMerged", { from: tag.name, to: trimmed })
					: t("settings.tags.noticeSaved", { name: trimmed })
			);
		} catch (e) {
			const status = errorStatus(e);
			if (status === 404) return onDone(t("settings.tags.noticeMissing", { name: tag.name }));
			if (status === 409 && body.name !== undefined && !confirmed) {
				const plan = await planMerge(trimmed).catch(() => null);
				if (plan) {
					setMerge(plan);
					setBusy(false);
					return;
				}
			}
			if (status === 409) actions.reload();
			setError(errorText(e));
			setMerge(null);
			setBusy(false);
		}
	}

	function cancel() {
		if (busy) return;
		if (merge) setMerge(null);
		else onDone(null);
	}

	const locked = busy || merge !== null;
	return (
		<form
			ref={formRef}
			class="flex flex-col gap-2 w-full"
			aria-label={t("settings.tags.editTag", { name: tag.name })}
			onSubmit={(e) => {
				e.preventDefault();
				submit(null);
			}}
			onKeyDown={(e) => {
				if (e.key === "Escape") {
					e.preventDefault();
					cancel();
				}
			}}
		>
			<Input
				inputRef={inputRef}
				class={INPUT_CLASS}
				value={name}
				maxLength={TAG_NAME_MAX}
				aria-label={t("settings.tags.tagName")}
				disabled={locked}
				onInput={(e) => setName((e.target as HTMLInputElement).value)}
			/>
			<ColorSwatches value={color} disabled={locked} onPick={setColor} />
			{merge ? (
				<div ref={confirmRef} class="flex flex-col gap-2">
					<p class="m-0 text-sm text-text-base">
						{mergeMessage(tag, merge, trimTagName(name), color !== tag.color ? color : undefined)}
					</p>
					<div class="flex gap-2 flex-wrap">
						<Button type="button" variant="danger" disabled={busy} onClick={() => submit(merge)}>
							{busy
								? t("settings.tags.merging")
								: t("settings.tags.mergeInto", { target: merge.target.name })}
						</Button>
						<Button type="button" variant="outline" disabled={busy} onClick={cancel}>
							{t("common.back")}
						</Button>
					</div>
				</div>
			) : (
				<div class="flex gap-2 flex-wrap">
					<Button type="submit" variant="primary" disabled={busy}>
						{busy ? t("common.saving") : t("common.save")}
					</Button>
					<Button type="button" variant="outline" disabled={busy} onClick={cancel}>
						{t("common.cancel")}
					</Button>
				</div>
			)}
			{error && <FormError class="m-0 mt-1">{renderUiError(error)}</FormError>}
		</form>
	);
}

function TagDeleteConfirm({
	tag,
	actions,
	onDone,
}: Readonly<{ tag: ProjectTag; actions: TagActions; onDone: Done }>) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	useSwallowEscape(busy);
	async function remove() {
		setBusy(true);
		setError(null);
		try {
			await actions.api("DELETE", tag.id);
			onDone(t("settings.tags.noticeDeleted", { name: tag.name }));
		} catch (e) {
			if (errorStatus(e) === 404) {
				return onDone(t("settings.tags.noticeWasDeleted", { name: tag.name }));
			}
			setError(errorText(e));
			setBusy(false);
		}
	}

	return (
		<ConfirmDialog
			open
			title={t("settings.tags.deleteTag", { name: tag.name })}
			confirmLabel={busy ? t("settings.tags.deleting") : t("settings.tags.deleteTagLabel")}
			cancelLabel={t("common.cancel")}
			busy={busy}
			onConfirm={remove}
			onCancel={() => onDone(null)}
		>
			<p class="m-0 text-sm text-text-base">
				{t("settings.tags.deleteConfirm", { name: tag.name })}{" "}
				{tag.usageCount > 0
					? t("settings.tags.deleteInUse", { count: tag.usageCount })
					: t("settings.tags.deleteUnused")}
			</p>
			{error && <FormError class="mt-2">{error}</FormError>}
		</ConfirmDialog>
	);
}

function TagRow({
	tag,
	canManage,
	actions,
	onStart,
	onChanged,
}: Readonly<{
	tag: ProjectTag;
	canManage: boolean;
	actions: TagActions;
	onStart: () => void;
	onChanged: (notice: string, takeFocus: boolean) => void;
}>) {
	const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
	const rowRef = useRef<HTMLLIElement>(null);
	const returnFocus = useRef(false);

	useEffect(() => {
		if (mode === "view" && returnFocus.current) {
			returnFocus.current = false;
			focusFirstButton(rowRef.current);
		}
	}, [mode]);

	function start(next: "edit" | "delete") {
		onStart();
		setMode(next);
	}

	function done(notice: string | null) {
		const focusFree = focusIsFree(rowRef.current);
		returnFocus.current = notice === null && focusFree;
		setMode("view");
		if (notice !== null) onChanged(notice, focusFree);
	}

	return (
		<li ref={rowRef} class="flex items-center gap-2 py-2 border-b border-border last:border-b-0">
			{mode === "edit" && <TagEditForm tag={tag} actions={actions} onDone={done} />}
			{mode === "delete" && <TagDeleteConfirm tag={tag} actions={actions} onDone={done} />}
			{mode === "view" && (
				<>
					<span class="flex-1 min-w-0 flex">
						<TagChip tag={tag} />
					</span>
					<span class="text-xs text-text-muted shrink-0">{issueCount(tag.usageCount)}</span>
					{canManage && (
						<span class="flex gap-1 shrink-0">
							<Button
								type="button"
								variant="outline"
								size="sm"
								aria-label={t("settings.tags.editTag", { name: tag.name })}
								onClick={() => start("edit")}
							>
								{t("common.edit")}
							</Button>
							<Button
								type="button"
								variant="outline"
								size="sm"
								aria-label={t("settings.tags.deleteTag", { name: tag.name })}
								onClick={() => start("delete")}
							>
								{t("common.delete")}
							</Button>
						</span>
					)}
				</>
			)}
		</li>
	);
}

function AddTagForm({
	projectId,
	workspaceSlug,
	onStart,
	onAdded,
	reload,
}: Readonly<{
	projectId: string;
	workspaceSlug: string | undefined;
	onStart: () => void;
	onAdded: (notice: string) => void;
	reload: () => void;
}>) {
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const formRef = useRef<HTMLFormElement>(null);
	useSwallowEscape(busy);

	async function add() {
		const trimmed = trimTagName(name);
		if (!trimmed || busy) return;
		onStart();
		setBusy(true);
		setError(null);
		try {
			await apiFetch(`/api/projects/${encodeURIComponent(projectId)}/tags`, {
				method: "POST",
				workspaceSlug,
				body: { name: trimmed },
			});
			setName("");
			onAdded(t("settings.tags.noticeAdded", { name: trimmed }));
		} catch (e) {
			if (errorStatus(e) === 409) reload();
			setError(errorText(e));
		} finally {
			setBusy(false);
			setTimeout(() => {
				if (focusIsFree(formRef.current)) inputRef.current?.focus();
			}, 0);
		}
	}

	return (
		<form
			ref={formRef}
			class="mb-2"
			aria-label={t("settings.tags.addForm")}
			onSubmit={(e) => {
				e.preventDefault();
				add();
			}}
		>
			<div class="flex gap-2">
				<Input
					inputRef={inputRef}
					class={INPUT_CLASS}
					value={name}
					maxLength={TAG_NAME_MAX}
					placeholder={t("settings.tags.newTag")}
					aria-label={t("settings.tags.newTagName")}
					disabled={busy}
					onInput={(e) => setName((e.target as HTMLInputElement).value)}
				/>
				<Button type="submit" variant="outline" disabled={busy || !trimTagName(name)}>
					{busy ? t("settings.tags.adding") : t("settings.tags.addTag")}
				</Button>
			</div>
			{error && <FormError class="m-0 mt-1">{error}</FormError>}
		</form>
	);
}

export default function ProjectTagSettings({
	projectId,
	workspaceSlug,
}: Readonly<{ projectId: string; workspaceSlug?: string }>) {
	const { tags, error, reload } = useProjectTags(projectId, workspaceSlug);
	const { permission, retry } = useTagPermission(projectId, workspaceSlug);
	const [notice, setNotice] = useState("");
	const headingRef = useRef<HTMLHeadingElement>(null);
	const tagsPath = `/api/projects/${encodeURIComponent(projectId)}/tags`;

	const actions: TagActions = {
		api: (method, tagId, body) =>
			apiFetch<{ mergedFrom?: string } | null>(`${tagsPath}/${encodeURIComponent(tagId)}`, {
				method,
				workspaceSlug,
				body,
			}),
		fetchTags: () =>
			apiFetch<{ items: ProjectTag[] }>(tagsPath, { workspaceSlug }).then((res) =>
				Array.isArray(res?.items) ? res.items : []
			),
		reload,
	};

	const clearNotice = () => setNotice("");

	function rowChanged(message: string, takeFocus: boolean) {
		setNotice(message);
		reload();
		if (takeFocus) headingRef.current?.focus();
	}

	function added(message: string) {
		setNotice(message);
		reload();
	}

	return (
		<section class="mt-6" aria-labelledby="project-tags-heading">
			<h3 id="project-tags-heading" ref={headingRef} tabIndex={-1} class={HEADING_CLASS}>
				{t("settings.tags.heading")}
			</h3>
			{permission === "admin" && (
				<AddTagForm
					projectId={projectId}
					workspaceSlug={workspaceSlug}
					onStart={clearNotice}
					onAdded={added}
					reload={reload}
				/>
			)}
			{permission === "member" && (
				<p class="m-0 mb-2 text-xs text-text-muted">{t("settings.tags.onlyAdmins")}</p>
			)}
			{permission === "error" && (
				<div class="flex items-center gap-2 mb-2 flex-wrap">
					<FormError class="m-0">{t("settings.tags.roleCheckFailed")}</FormError>
					<Button type="button" variant="outline" onClick={retry}>
						{t("common.retry")}
					</Button>
				</div>
			)}
			<p role="status" class="m-0 text-xs text-text-muted">
				{notice}
			</p>
			{error && <FormError class="m-0 mt-1">{t("settings.tags.loadFailed", { error })}</FormError>}
			{!error && tags === null && (
				<Loading text={t("settings.tags.loading")} class="m-0 text-sm text-text-muted" />
			)}
			{tags?.length === 0 && <EmptyState compact title={t("settings.tags.noTags")} />}
			{tags && tags.length > 0 && (
				<ul class="list-none m-0 p-0">
					{tags.map((tag) => (
						<TagRow
							key={tag.id}
							tag={tag}
							canManage={permission === "admin"}
							actions={actions}
							onStart={clearNotice}
							onChanged={rowChanged}
						/>
					))}
				</ul>
			)}
		</section>
	);
}
