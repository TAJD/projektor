import { useEffect, useRef, useState } from "preact/hooks";
import { type ProjectTag, useProjectTags } from "../lib/project-tags";
import { ApiError, apiFetch } from "../utils/api-client";
import { PROJECT_COLORS } from "../utils/project-color";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { Button } from "./ui/Button";
import { CheckIcon } from "./ui/icons";
import { TagChip } from "./ui/TagChips";

const TAG_NAME_MAX = 50;
const HEADING_CLASS =
	"text-xs font-semibold text-text-muted uppercase tracking-[0.05em] m-0 mb-2 outline-none";
const INPUT_CLASS =
	"flex-1 min-w-0 px-2 py-1 border border-border rounded text-sm bg-bg text-text-base font-[inherit]";
const ALERT_CLASS = "m-0 mt-1 text-xs text-danger-text";

const foldTagName = (name: string) => name.replace(/[A-Z]/g, (c) => c.toLowerCase());
const trimTagName = (name: string) => name.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
const issueCount = (n: number) => `${n} issue${n === 1 ? "" : "s"}`;

function errorText(e: unknown): string {
	if (e instanceof ApiError && e.detail && e.detail !== String(e.status)) return e.detail;
	return e instanceof Error ? e.message : String(e);
}

function mergeMessage(tag: ProjectTag, target: ProjectTag, newName: string): string {
	const rename = newName === target.name ? "" : `, renames it “${newName}”`;
	return (
		`“${target.name}” already exists. Merging moves ${issueCount(tag.usageCount)} from ` +
		`“${tag.name}” to “${target.name}”${rename} and deletes “${tag.name}”.`
	);
}

function focusFirstButton(el: HTMLElement | null) {
	el?.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus();
}

function useCanManageTags(projectId: string, workspaceSlug: string | undefined): boolean | null {
	const [canManage, setCanManage] = useState<boolean | null>(null);
	useEffect(() => {
		setCanManage(null);
		let cancelled = false;
		const ws = encodeURIComponent(resolveWorkspaceSlug(workspaceSlug));
		apiFetch<Array<{ id: string; role?: string }>>(
			`/api/workspaces/${ws}/projects?writable=true&includeArchived=true`,
			{ workspaceSlug }
		)
			.then((rows) => {
				const row = Array.isArray(rows) ? rows.find((p) => p.id === projectId) : undefined;
				if (!cancelled) setCanManage(row?.role === "admin");
			})
			.catch(() => {
				if (!cancelled) setCanManage(false);
			});
		return () => {
			cancelled = true;
		};
	}, [projectId, workspaceSlug]);
	return canManage;
}

function ColorSwatches({
	value,
	disabled,
	onPick,
}: Readonly<{ value: string; disabled: boolean; onPick: (color: string) => void }>) {
	return (
		<fieldset class="border-0 p-0 m-0 flex items-center gap-2 flex-wrap" aria-label="Tag colour">
			{PROJECT_COLORS.map((c) => {
				const selected = value.toLowerCase() === c.value;
				return (
					<button
						key={c.value}
						type="button"
						title={c.name}
						aria-label={`Colour ${c.name}`}
						aria-pressed={selected}
						disabled={disabled}
						onClick={() => onPick(c.value)}
						class="w-7 h-7 rounded-full border-2 cursor-pointer disabled:opacity-50 inline-flex items-center justify-center"
						style={{
							backgroundColor: c.value,
							borderColor: selected ? "var(--text-base)" : "transparent",
							color: "#fff",
							textShadow: "0 1px 2px rgba(0,0,0,0.55)",
						}}
					>
						{selected ? <CheckIcon className="h-3 w-3" aria-hidden="true" /> : null}
					</button>
				);
			})}
		</fieldset>
	);
}

type TagApi = (method: "PATCH" | "DELETE", tagId: string, body?: unknown) => Promise<void>;
type Done = (notice: string | null) => void;

function TagEditForm({
	tag,
	tags,
	api,
	onDone,
}: Readonly<{ tag: ProjectTag; tags: readonly ProjectTag[]; api: TagApi; onDone: Done }>) {
	const [name, setName] = useState(tag.name);
	const [color, setColor] = useState(tag.color);
	const [mergeInto, setMergeInto] = useState<ProjectTag | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const confirmRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (mergeInto) focusFirstButton(confirmRef.current);
		else inputRef.current?.focus();
	}, [mergeInto]);

	async function submit(target: ProjectTag | null) {
		const trimmed = trimTagName(name);
		if (!trimmed) {
			setError("A tag needs a name");
			return;
		}
		const body: { name?: string; color?: string } = {};
		if (trimmed !== tag.name) body.name = trimmed;
		if (color !== tag.color) body.color = color;
		if (body.name === undefined && body.color === undefined) return onDone(null);
		if (body.name !== undefined && !target) {
			const fold = foldTagName(trimmed);
			const existing =
				fold === foldTagName(tag.name)
					? undefined
					: tags.find((t) => t.id !== tag.id && foldTagName(t.name) === fold);
			if (existing) {
				setError(null);
				setMergeInto(existing);
				return;
			}
		}
		setBusy(true);
		setError(null);
		try {
			await api("PATCH", tag.id, body);
			onDone(target ? `Merged “${tag.name}” into “${trimmed}”.` : `Saved “${trimmed}”.`);
		} catch (e) {
			setError(errorText(e));
			setMergeInto(null);
			setBusy(false);
		}
	}

	function cancel() {
		if (busy) return;
		if (mergeInto) setMergeInto(null);
		else onDone(null);
	}

	const locked = busy || mergeInto !== null;
	return (
		<form
			class="flex flex-col gap-2 w-full"
			aria-label={`Edit tag ${tag.name}`}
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
			<input
				ref={inputRef}
				class={INPUT_CLASS}
				value={name}
				maxLength={TAG_NAME_MAX}
				aria-label="Tag name"
				disabled={locked}
				onInput={(e) => setName((e.target as HTMLInputElement).value)}
			/>
			<ColorSwatches value={color} disabled={locked} onPick={setColor} />
			{mergeInto ? (
				<div ref={confirmRef} class="flex flex-col gap-2">
					<p class="m-0 text-sm text-text-base">
						{mergeMessage(tag, mergeInto, trimTagName(name))}
					</p>
					<div class="flex gap-2 flex-wrap">
						<Button
							type="button"
							variant="danger"
							size="sm"
							disabled={busy}
							onClick={() => submit(mergeInto)}
						>
							{busy ? "Merging…" : `Merge into “${mergeInto.name}”`}
						</Button>
						<Button type="button" variant="outline" size="sm" disabled={busy} onClick={cancel}>
							Back
						</Button>
					</div>
				</div>
			) : (
				<div class="flex gap-2 flex-wrap">
					<Button type="submit" variant="primary" size="sm" disabled={busy}>
						{busy ? "Saving…" : "Save"}
					</Button>
					<Button type="button" variant="outline" size="sm" disabled={busy} onClick={cancel}>
						Cancel
					</Button>
				</div>
			)}
			{error && (
				<p role="alert" class={ALERT_CLASS}>
					{error}
				</p>
			)}
		</form>
	);
}

function TagDeleteConfirm({
	tag,
	api,
	onDone,
}: Readonly<{ tag: ProjectTag; api: TagApi; onDone: Done }>) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const ref = useRef<HTMLFieldSetElement>(null);
	useEffect(() => focusFirstButton(ref.current), []);

	async function confirm() {
		setBusy(true);
		setError(null);
		try {
			await api("DELETE", tag.id);
			onDone(`Deleted “${tag.name}”.`);
		} catch (e) {
			setError(errorText(e));
			setBusy(false);
		}
	}

	return (
		<fieldset
			ref={ref}
			class="flex flex-col gap-2 w-full min-w-0 border-0 p-0 m-0"
			aria-label={`Delete tag ${tag.name}`}
			onKeyDown={(e) => {
				if (e.key === "Escape" && !busy) {
					e.preventDefault();
					onDone(null);
				}
			}}
		>
			<p class="m-0 text-sm text-text-base">
				Delete “{tag.name}”?{" "}
				{tag.usageCount > 0
					? `It will be removed from ${issueCount(tag.usageCount)}.`
					: "No issues use it."}
			</p>
			<div class="flex gap-2 flex-wrap">
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={busy}
					onClick={() => onDone(null)}
				>
					Cancel
				</Button>
				<Button type="button" variant="danger" size="sm" disabled={busy} onClick={confirm}>
					{busy ? "Deleting…" : "Delete tag"}
				</Button>
			</div>
			{error && (
				<p role="alert" class={ALERT_CLASS}>
					{error}
				</p>
			)}
		</fieldset>
	);
}

function TagRow({
	tag,
	tags,
	canManage,
	api,
	onChanged,
}: Readonly<{
	tag: ProjectTag;
	tags: readonly ProjectTag[];
	canManage: boolean;
	api: TagApi;
	onChanged: (notice: string) => void;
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

	function done(notice: string | null) {
		returnFocus.current = notice === null;
		setMode("view");
		if (notice !== null) onChanged(notice);
	}

	return (
		<li ref={rowRef} class="flex items-center gap-2 py-2 border-b border-border last:border-b-0">
			{mode === "edit" && <TagEditForm tag={tag} tags={tags} api={api} onDone={done} />}
			{mode === "delete" && <TagDeleteConfirm tag={tag} api={api} onDone={done} />}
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
								aria-label={`Edit tag ${tag.name}`}
								onClick={() => setMode("edit")}
							>
								Edit
							</Button>
							<Button
								type="button"
								variant="outline"
								size="sm"
								aria-label={`Delete tag ${tag.name}`}
								onClick={() => setMode("delete")}
							>
								Delete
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
	onAdded,
}: Readonly<{
	projectId: string;
	workspaceSlug: string | undefined;
	onAdded: (notice: string) => void;
}>) {
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const inputRef = useRef<HTMLInputElement>(null);

	async function add() {
		const trimmed = trimTagName(name);
		if (!trimmed || busy) return;
		setBusy(true);
		setError(null);
		try {
			await apiFetch(`/api/projects/${encodeURIComponent(projectId)}/tags`, {
				method: "POST",
				workspaceSlug,
				body: { name: trimmed },
			});
			setName("");
			onAdded(`Added “${trimmed}”.`);
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(false);
			setTimeout(() => inputRef.current?.focus(), 0);
		}
	}

	return (
		<form
			class="mb-2"
			aria-label="Add a tag"
			onSubmit={(e) => {
				e.preventDefault();
				add();
			}}
		>
			<div class="flex gap-2">
				<input
					ref={inputRef}
					class={INPUT_CLASS}
					value={name}
					maxLength={TAG_NAME_MAX}
					placeholder="New tag"
					aria-label="New tag name"
					disabled={busy}
					onInput={(e) => setName((e.target as HTMLInputElement).value)}
				/>
				<Button type="submit" variant="outline" size="sm" disabled={busy || !trimTagName(name)}>
					{busy ? "Adding…" : "Add tag"}
				</Button>
			</div>
			{error && (
				<p role="alert" class={ALERT_CLASS}>
					{error}
				</p>
			)}
		</form>
	);
}

export default function ProjectTagSettings({
	projectId,
	workspaceSlug,
}: Readonly<{ projectId: string; workspaceSlug?: string }>) {
	const { tags, error, reload } = useProjectTags(projectId, workspaceSlug);
	const canManage = useCanManageTags(projectId, workspaceSlug);
	const [notice, setNotice] = useState("");
	const headingRef = useRef<HTMLHeadingElement>(null);

	const api: TagApi = async (method, tagId, body) => {
		await apiFetch(
			`/api/projects/${encodeURIComponent(projectId)}/tags/${encodeURIComponent(tagId)}`,
			{ method, workspaceSlug, body }
		);
	};

	function rowChanged(message: string) {
		setNotice(message);
		reload();
		headingRef.current?.focus();
	}

	function added(message: string) {
		setNotice(message);
		reload();
	}

	return (
		<section class="mt-6" aria-labelledby="project-tags-heading">
			<h3 id="project-tags-heading" ref={headingRef} tabIndex={-1} class={HEADING_CLASS}>
				Tags
			</h3>
			{canManage === true && (
				<AddTagForm projectId={projectId} workspaceSlug={workspaceSlug} onAdded={added} />
			)}
			{canManage === false && (
				<p class="m-0 mb-2 text-xs text-text-muted">Only project admins can change tags.</p>
			)}
			<p role="status" class="m-0 text-xs text-text-muted empty:hidden">
				{notice}
			</p>
			{error && (
				<p role="alert" class={ALERT_CLASS}>
					Couldn't load tags: {error}
				</p>
			)}
			{!error && tags === null && <p class="m-0 text-sm text-text-muted">Loading tags…</p>}
			{!error && tags?.length === 0 && <p class="m-0 text-sm text-text-muted">No tags yet.</p>}
			{!error && tags && tags.length > 0 && (
				<ul class="list-none m-0 p-0">
					{tags.map((t) => (
						<TagRow
							key={t.id}
							tag={t}
							tags={tags}
							canManage={canManage === true}
							api={api}
							onChanged={rowChanged}
						/>
					))}
				</ul>
			)}
		</section>
	);
}
