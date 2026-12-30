import { useEffect, useRef, useState } from "preact/hooks";
import { messageRef, renderUiError, t, type UiError } from "../i18n";
import { useAccessGate } from "../utils/access-gate";
import { apiFetch, PROJECTS_PATH } from "../utils/api-client";
import { projectBadgeStyle } from "../utils/project-color";
import { usePublicViewer } from "../utils/public-viewer";
import AccessPending from "./AccessPending";
import NoAdministrator, { useNeedsAdministrator } from "./NoAdministrator";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { Card } from "./ui/Card";
import { EmptyState } from "./ui/EmptyState";
import { Field } from "./ui/Field";
import { FormError } from "./ui/FormError";
import { Input } from "./ui/Input";
import { PlusIcon } from "./ui/icons";
import { Loading } from "./ui/Loading";
import { Switch } from "./ui/Switch";

interface Project {
	id: string;
	name: string;
	key: string;
	slug: string | null;
	description: string | null;
	/** Optional display colour (hex or named); null = no colour. */
	color: string | null;
	workspace_id: string;
	workspace_name: string;
	workspace_slug: string;
	open_issue_count: number;
	backlog_issue_count: number;
	archived_at: number | null;
	created_at: number;
	updated_at: number;
}

function deriveKey(name: string): string {
	return name
		.toUpperCase()
		.replace(/[^A-Z0-9]/g, "")
		.slice(0, 10);
}

const KEY_BADGE_CLASS =
	"font-mono font-medium bg-surface border border-border text-text-muted leading-6";

interface ProjectCreateFormProps {
	nameRef: { current: HTMLInputElement | null };
	formName: string;
	onNameInput: (v: string) => void;
	formKey: string;
	onKeyInput: (v: string) => void;
	formDesc: string;
	onDescInput: (v: string) => void;
	formError: UiError | null;
	submitting: boolean;
	onSubmit: (e: Event) => void;
	onCancel: () => void;
}

function ProjectCreateForm({
	nameRef,
	formName,
	onNameInput,
	formKey,
	onKeyInput,
	formDesc,
	onDescInput,
	formError,
	submitting,
	onSubmit,
	onCancel,
}: ProjectCreateFormProps) {
	return (
		<form
			onSubmit={onSubmit}
			class="bg-surface border border-border rounded-lg p-4 mb-5 flex flex-col gap-3"
		>
			<div class="flex gap-3 flex-wrap">
				<Field
					label={t("projects.field.name")}
					htmlFor="new-project-name"
					required
					class="flex-[2_1_160px] min-w-0"
				>
					<Input
						inputRef={nameRef}
						id="new-project-name"
						type="text"
						required
						maxLength={100}
						placeholder={t("projects.create.namePlaceholder")}
						value={formName}
						onInput={(e) => onNameInput((e.target as HTMLInputElement).value)}
					/>
				</Field>
				<Field
					label={t("projects.field.key")}
					htmlFor="new-project-key"
					required
					class="flex-[1_1_100px] min-w-0"
				>
					<Input
						id="new-project-key"
						type="text"
						required
						maxLength={10}
						placeholder={t("projects.create.keyPlaceholder")}
						value={formKey}
						onInput={(e) => onKeyInput((e.target as HTMLInputElement).value.toUpperCase())}
						class="font-mono uppercase"
					/>
				</Field>
				<Field
					label={t("projects.field.description")}
					htmlFor="new-project-desc"
					class="flex-[3_1_220px] min-w-0"
				>
					<Input
						id="new-project-desc"
						type="text"
						maxLength={500}
						placeholder={t("projects.create.descriptionPlaceholder")}
						value={formDesc}
						onInput={(e) => onDescInput((e.target as HTMLInputElement).value)}
					/>
				</Field>
			</div>

			{formError && <FormError class="m-0">{renderUiError(formError)}</FormError>}

			<div class="flex gap-2 justify-end">
				<Button type="button" variant="outline" onClick={onCancel} disabled={submitting}>
					{t("common.cancel")}
				</Button>
				<Button type="submit" variant="primary" disabled={submitting}>
					{submitting ? t("projects.create.creating") : t("projects.create.submit")}
				</Button>
			</div>
		</form>
	);
}

function useProjectCreateForm(workspaceSlug: string | undefined, onCreated: (p: Project) => void) {
	const [formOpen, setFormOpen] = useState(false);
	const [formName, setFormName] = useState("");
	const [formKey, setFormKey] = useState("");
	const [formKeyTouched, setFormKeyTouched] = useState(false);
	const [formDesc, setFormDesc] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [formError, setFormError] = useState<UiError | null>(null);
	const nameRef = useRef<HTMLInputElement>(null);

	// Auto-derive key from name unless the user has manually edited it
	useEffect(() => {
		if (!formKeyTouched) {
			setFormKey(deriveKey(formName));
		}
	}, [formName, formKeyTouched]);

	function open() {
		setFormName("");
		setFormKey("");
		setFormKeyTouched(false);
		setFormDesc("");
		setFormError(null);
		setFormOpen(true);
		// Focus the name input on next tick
		setTimeout(() => nameRef.current?.focus(), 0);
	}

	function close() {
		setFormOpen(false);
		setFormError(null);
	}

	function handleKeyInput(v: string) {
		setFormKey(v.toUpperCase());
		setFormKeyTouched(true);
	}

	async function submit(e: Event) {
		e.preventDefault();
		if (submitting) return;

		const name = formName.trim();
		const key = formKey.trim().toUpperCase();
		const description = formDesc.trim() || undefined;

		if (!name) {
			setFormError(messageRef("projects.create.errorName"));
			return;
		}
		if (!key || !/^[A-Z0-9]+$/.test(key) || key.length > 10) {
			setFormError(messageRef("projects.create.errorKey"));
			return;
		}

		setFormError(null);
		setSubmitting(true);

		try {
			const created = await apiFetch<{
				id: string;
				name: string;
				key: string;
				slug: string;
				color: string | null;
			}>("/api/projects", {
				method: "POST",
				workspaceSlug,
				body: { name, key, description },
			});

			onCreated({
				id: created.id,
				name: created.name,
				key: created.key,
				slug: created.slug,
				description: description ?? null,
				color: created.color ?? null,
				archived_at: null,
				workspace_id: "",
				workspace_name: "",
				workspace_slug: workspaceSlug ?? "",
				open_issue_count: 0,
				backlog_issue_count: 0,
				created_at: Math.floor(Date.now() / 1000),
				updated_at: Math.floor(Date.now() / 1000),
			});
			close();
		} catch (err) {
			setFormError(String(err));
		} finally {
			setSubmitting(false);
		}
	}

	return {
		formOpen,
		formName,
		setFormName,
		formKey,
		formDesc,
		setFormDesc,
		submitting,
		formError,
		nameRef,
		open,
		close,
		handleKeyInput,
		submit,
	};
}

function ProjectCard({ project }: { project: Project }) {
	const open = project.open_issue_count ?? 0;
	const backlog = project.backlog_issue_count ?? 0;
	// "open" on the tile excludes backlog (API open_issue_count includes it).
	const active = open - backlog;
	const countLabel =
		open === 0
			? t("projects.count.none")
			: backlog === 0
				? t("projects.count.open", { count: active })
				: t("projects.count.backlog", { active, backlog });
	const archived = project.archived_at != null;

	return (
		<Card
			as="a"
			href={
				project.slug
					? `/projects/view/${encodeURIComponent(project.slug)}`
					: `/projects/view?projectId=${encodeURIComponent(project.id)}`
			}
			interactive
			class={`shadow-elevation-sm${archived ? " opacity-60" : ""}`}
		>
			<div class="flex items-center gap-2">
				<span class="font-bold text-text-base text-base">{project.name}</span>
				<Badge class={KEY_BADGE_CLASS} style={projectBadgeStyle(project.color)}>
					{project.key}
				</Badge>
				{archived && <Badge class={KEY_BADGE_CLASS}>{t("projects.archived")}</Badge>}
			</div>
			<span class="text-xs text-text-muted">{countLabel}</span>
			{project.description && (
				<span class="text-sm text-text-muted overflow-hidden line-clamp-2">
					{project.description}
				</span>
			)}
		</Card>
	);
}

function ProjectGrid({ projects }: { projects: Project[] }) {
	if (projects.length === 0) {
		return <EmptyState title={t("projects.empty")} />;
	}
	return (
		<div class="grid gap-4 grid-cols-[repeat(auto-fill,minmax(280px,1fr))]">
			{projects.map((p) => (
				<ProjectCard key={p.id} project={p} />
			))}
		</div>
	);
}

export default function ProjectList({ workspaceSlug }: { workspaceSlug?: string }) {
	const [projects, setProjects] = useState<Project[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [showArchived, setShowArchived] = useState(false);

	useEffect(() => {
		setLoading(true);
		setError(null);

		const path = showArchived ? `${PROJECTS_PATH}&includeArchived=true` : PROJECTS_PATH;
		apiFetch<Project[]>(path, { workspaceSlug })
			.then((data) => setProjects(Array.isArray(data) ? data : []))
			.catch((e) => setError(String(e)))
			.finally(() => setLoading(false));
	}, [workspaceSlug, showArchived]);

	const gate = useAccessGate(workspaceSlug);
	const isPublicViewer = usePublicViewer(workspaceSlug);
	const needsAdministrator = useNeedsAdministrator(workspaceSlug);
	const canCreate = !isPublicViewer && gate.canCreateProjects;

	const createForm = useProjectCreateForm(workspaceSlug, (p) =>
		setProjects((prev) => [...prev, p])
	);

	// A delegated creator with no projects yet should get the empty state and the
	// create action instead of the "access pending" panel.
	if (needsAdministrator) return <NoAdministrator />;
	if (gate.pending && !canCreate) return <AccessPending />;
	if (loading) return <Loading text={t("projects.loading")} />;
	if (error) return <FormError>{t("projects.loadFailed", { error })}</FormError>;

	return (
		<>
			<div class="flex justify-between items-center mb-4">
				<Switch
					checked={showArchived}
					onChange={setShowArchived}
					label={t("projects.showArchived")}
				/>
				{isPublicViewer ? (
					<p class="text-xs text-text-muted m-0">{t("projects.publicViewer.readOnly")}</p>
				) : canCreate ? (
					!createForm.formOpen && (
						<Button type="button" variant="primary" onClick={createForm.open}>
							<PlusIcon className="h-4 w-4" aria-hidden="true" /> {t("projects.new")}
						</Button>
					)
				) : null}
			</div>

			{canCreate && createForm.formOpen && (
				<ProjectCreateForm
					nameRef={createForm.nameRef}
					formName={createForm.formName}
					onNameInput={createForm.setFormName}
					formKey={createForm.formKey}
					onKeyInput={createForm.handleKeyInput}
					formDesc={createForm.formDesc}
					onDescInput={createForm.setFormDesc}
					formError={createForm.formError}
					submitting={createForm.submitting}
					onSubmit={createForm.submit}
					onCancel={createForm.close}
				/>
			)}

			<ProjectGrid projects={projects} />
		</>
	);
}
