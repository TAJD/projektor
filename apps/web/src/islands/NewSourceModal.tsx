import { useEffect, useState } from "preact/hooks";
import { t } from "../i18n";
import { ApiError, apiFetch } from "../utils/api-client";
import FeedbackSetupSnippet from "./FeedbackSetupSnippet";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { Field } from "./ui/Field";
import { FormError } from "./ui/FormError";
import { Input, Textarea } from "./ui/Input";
import Select from "./ui/Select";

interface Props {
	projectId: string;
	/** Global mode passes the workspace's projects so the new source can be
	 * aimed at one project via a picker (default: the first). When omitted
	 * the modal posts to projectId exactly as before. */
	projects?: Array<{ id: string; name: string }>;
	workspaceSlug?: string;
	onClose: () => void;
	onCreated: () => void;
}

interface NewSourceResult {
	id: string;
	token: string;
}

function parseOrigins(raw: string): string[] | undefined {
	const list = raw
		.split(/[\n,]/)
		.map((s) => s.trim())
		.filter(Boolean);
	return list.length > 0 ? list : undefined;
}

function NewSourceForm({
	name,
	setName,
	description,
	setDescription,
	origins,
	setOrigins,
	creating,
	error,
	onSubmit,
	onCancel,
	projects,
	selectedProjectId,
	onProjectChange,
}: {
	name: string;
	setName: (v: string) => void;
	description: string;
	setDescription: (v: string) => void;
	origins: string;
	setOrigins: (v: string) => void;
	creating: boolean;
	error: string | null;
	onSubmit: (e: Event) => void;
	onCancel: () => void;
	projects?: Array<{ id: string; name: string }>;
	selectedProjectId: string;
	onProjectChange: (v: string) => void;
}) {
	return (
		<form onSubmit={onSubmit}>
			{error && <FormError class="mb-3">{error}</FormError>}
			{projects && projects.length > 1 && (
				<Field label={t("feedback.field.project")} class="mb-[0.875rem]">
					<Select
						ariaLabel={t("feedback.newSource.selectProject")}
						value={selectedProjectId}
						onChange={onProjectChange}
						options={projects.map((p) => ({ value: p.id, label: p.name }))}
					/>
				</Field>
			)}
			<Field label={t("feedback.field.name")} htmlFor="fs-name" required class="mb-[0.875rem]">
				<Input
					id="fs-name"
					value={name}
					onInput={(e) => setName((e.target as HTMLInputElement).value)}
					required
					maxLength={100}
				/>
			</Field>
			<Field label={t("feedback.field.description")} htmlFor="fs-desc" class="mb-[0.875rem]">
				<Input
					id="fs-desc"
					value={description}
					onInput={(e) => setDescription((e.target as HTMLInputElement).value)}
					maxLength={500}
				/>
			</Field>
			<Field
				label={t("feedback.field.allowedOriginsOptional")}
				htmlFor="fs-origins"
				class="mb-[0.875rem]"
			>
				<Textarea
					id="fs-origins"
					rows={2}
					placeholder="https://app.example.com"
					aria-describedby="fs-origins-help"
					value={origins}
					onInput={(e) => setOrigins((e.target as HTMLTextAreaElement).value)}
				/>
				<p id="fs-origins-help" class="mt-1 text-xs text-text-muted">
					{t("feedback.newSource.originsHelp")}
				</p>
			</Field>
			<div class="flex gap-2">
				<Button type="submit" variant="primary" disabled={creating || !name.trim()}>
					{creating ? t("feedback.newSource.creating") : t("feedback.newSource.create")}
				</Button>
				<Button type="button" variant="outline" onClick={onCancel} disabled={creating}>
					{t("common.cancel")}
				</Button>
			</div>
		</form>
	);
}

export default function NewSourceModal({
	projectId,
	projects,
	workspaceSlug,
	onClose,
	onCreated,
}: Props) {
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [origins, setOrigins] = useState("");
	const [creating, setCreating] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [newToken, setNewToken] = useState<string | null>(null);
	const [selectedProjectId, setSelectedProjectId] = useState(projectId);

	// Keep the picker on a valid project as the list loads.
	useEffect(() => {
		if (!projects || projects.length === 0) return;
		if (!projects.some((p) => p.id === selectedProjectId)) {
			setSelectedProjectId(projects[0].id);
		}
	}, [projects, selectedProjectId]);

	async function handleCreate(e: Event) {
		e.preventDefault();
		if (!name.trim()) return;
		setCreating(true);
		setError(null);
		try {
			const body: Record<string, unknown> = { name: name.trim() };
			if (description.trim()) body.description = description.trim();
			const parsed = parseOrigins(origins);
			if (parsed) body.allowedOrigins = parsed;
			const result = await apiFetch<NewSourceResult>(
				`/api/projects/${selectedProjectId}/feedback-sources`,
				{ method: "POST", workspaceSlug, body }
			);
			setNewToken(result.token);
			onCreated();
		} catch (e) {
			setError(e instanceof ApiError ? e.detail : String(e));
		} finally {
			setCreating(false);
		}
	}

	return (
		<Dialog
			open={true}
			onClose={() => {
				if (!newToken) onClose();
			}}
			ariaLabel={t("feedback.newSource.title")}
		>
			<h2 class="section-title mb-5">{t("feedback.newSource.title")}</h2>

			{newToken ? (
				<div class="flex flex-col gap-3">
					<p class="m-0 text-ui text-danger-text">{t("feedback.newSource.tokenWarning")}</p>
					<FeedbackSetupSnippet token={newToken} />
					<Button type="button" variant="primary" class="w-fit" onClick={onClose}>
						{t("feedback.newSource.done")}
					</Button>
				</div>
			) : (
				<NewSourceForm
					name={name}
					setName={setName}
					description={description}
					setDescription={setDescription}
					origins={origins}
					setOrigins={setOrigins}
					creating={creating}
					error={error}
					onSubmit={handleCreate}
					onCancel={onClose}
					projects={projects}
					selectedProjectId={selectedProjectId}
					onProjectChange={setSelectedProjectId}
				/>
			)}
		</Dialog>
	);
}
