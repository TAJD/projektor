import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { type MessageKey, t } from "../i18n";
import { ApiError, apiFetch } from "../utils/api-client";
import { fetchProjects } from "../utils/resolve-project-id";
import { useIsWorkspaceAdmin } from "../utils/workspace-role";
import type { FieldType, SprintFieldDef } from "./sprint/fields";
import { Button } from "./ui/Button";
import { ButtonRow } from "./ui/ButtonRow";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { Dialog } from "./ui/Dialog";
import { EmptyState } from "./ui/EmptyState";
import { Field } from "./ui/Field";
import { FormError } from "./ui/FormError";
import { Input, Textarea } from "./ui/Input";
import { PlusIcon } from "./ui/icons";
import { Loading } from "./ui/Loading";
import Select from "./ui/Select";

// What these fields are on. Issue fields would need their own wording and value counts.
const APPLIES_TO = "sprint";

interface Project {
	id: string;
	name: string;
	key: string;
}

const TYPE_KEYS: Record<FieldType, MessageKey> = {
	text: "settings.sprintFields.type.text",
	number: "settings.sprintFields.type.number",
	select: "settings.sprintFields.type.select",
	date: "settings.sprintFields.type.date",
	user: "settings.sprintFields.type.user",
};

function errorText(e: unknown): string {
	if (e instanceof ApiError && e.detail && e.detail !== String(e.status)) return e.detail;
	return e instanceof Error ? e.message : String(e);
}

/** The API key for a new field, unique among the ones already in its scope. */
export function fieldKey(label: string, taken: readonly string[]): string {
	const slug = label
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "");
	const base = (/^[a-z]/.test(slug) ? slug : slug ? `field_${slug}` : "field").slice(0, 45);
	let key = base;
	for (let n = 2; taken.includes(key); n++) key = `${base}_${n}`;
	return key;
}

function parseOptions(text: string): string[] {
	return [
		...new Set(
			text
				.split("\n")
				.map((o) => o.trim())
				.filter(Boolean)
		),
	];
}

/** Runs one write for a dialog: keeps it open with the message when it fails. */
function useSubmit() {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function run(write: () => Promise<void>, describe: (e: unknown) => string = errorText) {
		setBusy(true);
		setError(null);
		try {
			await write();
		} catch (e) {
			setError(describe(e));
		} finally {
			setBusy(false);
		}
	}

	return { busy, error, run };
}

function RenameDialog({
	title,
	label,
	initial,
	onSave,
	onClose,
}: Readonly<{
	title: string;
	label: string;
	initial: string;
	onSave: (value: string) => Promise<void>;
	onClose: () => void;
}>) {
	const [value, setValue] = useState(initial);
	const { busy, error, run } = useSubmit();

	function submit(e: Event) {
		e.preventDefault();
		const next = value.trim();
		if (!next) return;
		if (next === initial) onClose();
		else run(() => onSave(next));
	}

	return (
		<Dialog open onClose={() => !busy && onClose()} ariaLabel={title}>
			<h2 class="section-title m-0 mb-3 [overflow-wrap:anywhere]">{title}</h2>
			<form onSubmit={submit}>
				<Field label={label} htmlFor="sprint-field-rename" required>
					<Input
						id="sprint-field-rename"
						maxLength={100}
						value={value}
						onInput={(e) => setValue((e.target as HTMLInputElement).value)}
					/>
				</Field>
				{error && <FormError class="m-0 mb-3">{error}</FormError>}
				<ButtonRow class="flex justify-end gap-2">
					<Button type="button" variant="outline" disabled={busy} onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button type="submit" variant="primary" disabled={busy || !value.trim()}>
						{t("common.save")}
					</Button>
				</ButtonRow>
			</form>
		</Dialog>
	);
}

function AddFieldDialog({
	onCreate,
	onClose,
}: Readonly<{
	onCreate: (field: { label: string; type: FieldType; options?: string[] }) => Promise<void>;
	onClose: () => void;
}>) {
	const [label, setLabel] = useState("");
	const [type, setType] = useState<FieldType>("select");
	const [options, setOptions] = useState("");
	const { busy, error, run } = useSubmit();
	const list = parseOptions(options);
	const complete = !!label.trim() && (type !== "select" || list.length > 0);

	function submit(e: Event) {
		e.preventDefault();
		if (!complete) return;
		run(() => onCreate({ label: label.trim(), type, ...(type === "select" && { options: list }) }));
	}

	return (
		<Dialog open onClose={() => !busy && onClose()} ariaLabel={t("settings.sprintFields.add")}>
			<h2 class="section-title m-0 mb-3">{t("settings.sprintFields.add")}</h2>
			<form onSubmit={submit}>
				<Field label={t("settings.sprintFields.name")} htmlFor="sprint-field-name" required>
					<Input
						id="sprint-field-name"
						maxLength={100}
						value={label}
						onInput={(e) => setLabel((e.target as HTMLInputElement).value)}
					/>
				</Field>
				<Field label={t("settings.sprintFields.type")}>
					<Select
						ariaLabel={t("settings.sprintFields.type")}
						value={type}
						onChange={(value) => setType(value as FieldType)}
						options={Object.entries(TYPE_KEYS).map(([value, key]) => ({ value, label: t(key) }))}
					/>
				</Field>
				{type === "select" && (
					<Field
						label={t("settings.sprintFields.optionsPerLine")}
						htmlFor="sprint-field-options"
						required
					>
						<Textarea
							id="sprint-field-options"
							rows={4}
							value={options}
							onInput={(e) => setOptions((e.target as HTMLTextAreaElement).value)}
						/>
					</Field>
				)}
				{error && <FormError class="m-0 mb-3">{error}</FormError>}
				<ButtonRow class="flex justify-end gap-2">
					<Button type="button" variant="outline" disabled={busy} onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button type="submit" variant="primary" disabled={busy || !complete}>
						{t("common.create")}
					</Button>
				</ButtonRow>
			</form>
		</Dialog>
	);
}

interface CardProps {
	field: SprintFieldDef;
	canEdit: boolean;
	workspaceSlug?: string;
	onChanged: () => Promise<void>;
	onDeleted: () => void;
}

function Options({
	field,
	canEdit,
	patch,
}: Readonly<{
	field: SprintFieldDef;
	canEdit: boolean;
	patch: (body: Record<string, unknown>) => Promise<void>;
}>) {
	const options = field.options ?? [];
	const [adding, setAdding] = useState("");
	const [renaming, setRenaming] = useState<string | null>(null);
	const { busy, error, run } = useSubmit();
	const next = adding.trim();
	const inputId = `add-option-${field.id}`;

	function add(e: Event) {
		e.preventDefault();
		if (!next || options.includes(next)) return;
		run(async () => {
			await patch({ options: [...options, next] });
			setAdding("");
		});
	}

	function remove(option: string) {
		run(
			() => patch({ options: options.filter((o) => o !== option) }),
			(e) =>
				e instanceof ApiError && e.status === 409
					? t("settings.sprintFields.optionInUse", { option })
					: errorText(e)
		);
	}

	return (
		<div class="mt-2">
			<ul class="list-none m-0 p-0">
				{options.map((option, i) => (
					// Keyed by position, so focus stays on the button after a rename.
					// biome-ignore lint/suspicious/noArrayIndexKey: see above
					<li key={i} class="flex flex-wrap items-center gap-2 py-1 border-t border-border">
						<span class="grow min-w-0 text-sm [overflow-wrap:anywhere]">{option}</span>
						{canEdit && (
							<>
								<Button
									variant="outline"
									aria-label={t("settings.sprintFields.renameNamed", { name: option })}
									onClick={() => setRenaming(option)}
								>
									{t("settings.sprintFields.rename")}
								</Button>
								<Button
									variant="outline"
									aria-label={t("settings.sprintFields.removeNamed", { name: option })}
									disabled={busy || options.length === 1}
									onClick={() => remove(option)}
								>
									{t("settings.sprintFields.remove")}
								</Button>
							</>
						)}
					</li>
				))}
			</ul>
			{canEdit && (
				<form class="flex flex-wrap items-end gap-2 mt-2" onSubmit={add}>
					<label class="sr-only" htmlFor={inputId}>
						{t("settings.sprintFields.newOptionFor", { name: field.label })}
					</label>
					<Input
						id={inputId}
						class="grow min-w-0"
						maxLength={100}
						placeholder={t("settings.sprintFields.newOption")}
						value={adding}
						onInput={(e) => setAdding((e.target as HTMLInputElement).value)}
					/>
					<Button type="submit" variant="outline" disabled={busy || !next}>
						{t("settings.sprintFields.addOption")}
					</Button>
				</form>
			)}
			{error && <FormError class="mt-2">{error}</FormError>}
			{renaming !== null && (
				<RenameDialog
					title={t("settings.sprintFields.renameNamed", { name: renaming })}
					label={t("settings.sprintFields.name")}
					initial={renaming}
					onSave={async (to) => {
						await patch({ renameOption: { from: renaming, to } });
						setRenaming(null);
					}}
					onClose={() => setRenaming(null)}
				/>
			)}
		</div>
	);
}

function FieldCard({ field, canEdit, workspaceSlug, onChanged, onDeleted }: Readonly<CardProps>) {
	const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
	const { busy, error, run } = useSubmit();
	const url = `/api/custom-fields/${field.id}`;

	async function patch(body: Record<string, unknown>) {
		await apiFetch(url, { method: "PATCH", workspaceSlug, body });
		await onChanged();
	}

	async function askDelete() {
		// Re-read first, so the count of sprints about to lose a value is current.
		await onChanged();
		setDialog("delete");
	}

	return (
		<li
			class="px-4 py-3 bg-surface border border-border rounded-lg mb-3"
			data-testid="sprint-field"
		>
			<div class="flex flex-wrap items-center gap-2">
				<h2 class="grow min-w-0 m-0 text-base font-semibold [overflow-wrap:anywhere]">
					{field.label}
					<span class="ml-2 text-sm font-normal text-text-muted">{t(TYPE_KEYS[field.type])}</span>
				</h2>
				{canEdit && (
					<>
						<Button
							variant="outline"
							aria-label={t("settings.sprintFields.renameNamed", { name: field.label })}
							onClick={() => setDialog("rename")}
						>
							{t("settings.sprintFields.rename")}
						</Button>
						<Button
							variant="outline"
							aria-label={t("settings.sprintFields.deleteNamed", { name: field.label })}
							onClick={askDelete}
						>
							{t("common.delete")}
						</Button>
					</>
				)}
			</div>
			{field.type === "select" && <Options field={field} canEdit={canEdit} patch={patch} />}
			{dialog === "rename" && (
				<RenameDialog
					title={t("settings.sprintFields.renameNamed", { name: field.label })}
					label={t("settings.sprintFields.name")}
					initial={field.label}
					onSave={async (label) => {
						await patch({ label });
						setDialog(null);
					}}
					onClose={() => setDialog(null)}
				/>
			)}
			<ConfirmDialog
				open={dialog === "delete"}
				title={t("settings.sprintFields.deleteNamed", { name: field.label })}
				confirmLabel={t("settings.sprintFields.delete")}
				busy={busy}
				onCancel={() => setDialog(null)}
				onConfirm={() =>
					run(async () => {
						await apiFetch(url, { method: "DELETE", workspaceSlug });
						setDialog(null);
						await onChanged();
						onDeleted();
					})
				}
			>
				<p class="m-0 [overflow-wrap:anywhere]">
					{t("settings.sprintFields.deleteImpact", { count: field.sprintCount ?? 0 })}
				</p>
				{error && <FormError class="mt-2">{error}</FormError>}
			</ConfirmDialog>
		</li>
	);
}

function useFieldSettings(workspaceSlug: string | undefined) {
	const [projects, setProjects] = useState<Project[]>([]);
	const [defs, setDefs] = useState<SprintFieldDef[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [projectKey, setProjectKey] = useState(() =>
		typeof window === "undefined"
			? ""
			: (new URLSearchParams(window.location.search).get("project") ?? "")
	);

	// Without projectId the list holds the workspace fields and every visible project's.
	const reload = useCallback(async () => {
		try {
			const list = await apiFetch<SprintFieldDef[]>(`/api/custom-fields?appliesTo=${APPLIES_TO}`, {
				workspaceSlug,
			});
			setDefs(Array.isArray(list) ? list : []);
			setFailed(false);
		} catch {
			setFailed(true);
		}
	}, [workspaceSlug]);

	useEffect(() => {
		reload();
		fetchProjects<Project>(workspaceSlug).then(setProjects, () => setFailed(true));
	}, [reload, workspaceSlug]);

	function chooseProject(key: string) {
		setProjectKey(key);
		const url = key ? `?project=${encodeURIComponent(key)}` : window.location.pathname;
		history.replaceState(history.state, "", url);
	}

	// An unknown project in the address falls back to the workspace.
	const project = projects.find((p) => p.key === projectKey) ?? null;
	return { projects, project, defs, failed, reload, chooseProject };
}

export default function SprintFieldSettings({
	workspaceSlug,
}: Readonly<{ workspaceSlug?: string }>) {
	const canEdit = useIsWorkspaceAdmin(workspaceSlug);
	const { projects, project, defs, failed, reload, chooseProject } =
		useFieldSettings(workspaceSlug);
	const [adding, setAdding] = useState(false);
	const addButton = useRef<HTMLDivElement>(null);

	if (failed) return <FormError>{t("settings.sprintFields.loadError")}</FormError>;
	if (!defs || canEdit === null) return <Loading text={t("common.loading")} />;

	const shown = defs.filter((d) => (d.projectId ?? null) === (project?.id ?? null));
	const inherited = project ? defs.filter((d) => !d.projectId) : [];

	async function create(field: { label: string; type: FieldType; options?: string[] }) {
		const key = fieldKey(
			field.label,
			shown.map((d) => d.key)
		);
		await apiFetch("/api/custom-fields", {
			method: "POST",
			workspaceSlug,
			body: { ...field, key, appliesTo: APPLIES_TO, projectId: project?.id ?? null },
		});
		setAdding(false);
		await reload();
	}

	return (
		<div>
			<div class="flex flex-wrap items-end gap-2 mb-4">
				<Field label={t("settings.sprintFields.scope")} flush class="min-w-0 max-sm:w-full">
					<Select
						wrap
						ariaLabel={t("settings.sprintFields.scope")}
						value={project?.key ?? ""}
						onChange={chooseProject}
						options={[
							{ value: "", label: t("settings.sprintFields.workspaceScope") },
							...projects.map((p) => ({ value: p.key, label: `${p.name} (${p.key})` })),
						]}
					/>
				</Field>
				{canEdit && (
					<div ref={addButton} class="ml-auto max-sm:ml-0">
						<Button variant="primary" onClick={() => setAdding(true)}>
							<PlusIcon className="h-4 w-4" aria-hidden="true" /> {t("settings.sprintFields.add")}
						</Button>
					</div>
				)}
			</div>
			{!canEdit && <p class="text-sm text-text-muted">{t("settings.sprintFields.adminOnly")}</p>}
			{inherited.length > 0 && (
				<p class="text-sm text-text-muted [overflow-wrap:anywhere]">
					{t("settings.sprintFields.inherited", {
						names: inherited.map((d) => d.label).join(", "),
					})}
				</p>
			)}
			{shown.length === 0 ? (
				<EmptyState title={t("settings.sprintFields.empty")} />
			) : (
				<ul class="list-none m-0 p-0">
					{shown.map((field) => (
						<FieldCard
							key={field.id}
							field={field}
							canEdit={canEdit}
							workspaceSlug={workspaceSlug}
							onChanged={reload}
							onDeleted={() => addButton.current?.querySelector("button")?.focus()}
						/>
					))}
				</ul>
			)}
			{adding && <AddFieldDialog onCreate={create} onClose={() => setAdding(false)} />}
		</div>
	);
}
