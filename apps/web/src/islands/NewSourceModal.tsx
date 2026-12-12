import { useEffect, useState } from "preact/hooks";
import { apiFetch } from "../utils/api-client";
import FeedbackSetupSnippet from "./FeedbackSetupSnippet";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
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
			{error && (
				<p role="alert" class="text-danger-text mb-3 text-sm">
					{error}
				</p>
			)}
			{projects && projects.length > 1 && (
				<div class="mb-[0.875rem]">
					{/* biome-ignore lint/a11y/noLabelWithoutControl: Select uses ariaLabel for accessibility */}
					<label class="block text-[0.78rem] font-semibold text-text-muted mb-[0.3rem] uppercase tracking-[0.04em]">
						Project
					</label>
					<Select
						ariaLabel="Select project"
						value={selectedProjectId}
						onChange={onProjectChange}
						options={projects.map((p) => ({ value: p.id, label: p.name }))}
					/>
				</div>
			)}
			<div class="mb-[0.875rem]">
				<label
					class="block text-[0.78rem] font-semibold text-text-muted mb-[0.3rem] uppercase tracking-[0.04em]"
					for="fs-name"
				>
					Name *
				</label>
				<Input
					id="fs-name"
					value={name}
					onInput={(e) => setName((e.target as HTMLInputElement).value)}
					required
					maxLength={100}
				/>
			</div>
			<div class="mb-[0.875rem]">
				<label
					class="block text-[0.78rem] font-semibold text-text-muted mb-[0.3rem] uppercase tracking-[0.04em]"
					for="fs-desc"
				>
					Description
				</label>
				<Input
					id="fs-desc"
					value={description}
					onInput={(e) => setDescription((e.target as HTMLInputElement).value)}
					maxLength={500}
				/>
			</div>
			<div class="mb-[0.875rem]">
				<label
					class="block text-[0.78rem] font-semibold text-text-muted mb-[0.3rem] uppercase tracking-[0.04em]"
					for="fs-origins"
				>
					Allowed origins (one per line, optional)
				</label>
				<Textarea
					id="fs-origins"
					rows={2}
					placeholder="https://app.example.com"
					aria-describedby="fs-origins-help"
					value={origins}
					onInput={(e) => setOrigins((e.target as HTMLTextAreaElement).value)}
				/>
				<p id="fs-origins-help" class="mt-1 text-xs text-text-muted">
					Sites whose browser code may post to this source (scheme and host, no path). Leave empty
					for server-side calls or to accept any origin.
				</p>
			</div>
			<div class="flex gap-2">
				<Button type="submit" variant="primary" size="sm" disabled={creating || !name.trim()}>
					{creating ? "Creating…" : "Create source"}
				</Button>
				<Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={creating}>
					Cancel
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
			setError(String(e));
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
			ariaLabel="New feedback source"
		>
			<h2 class="mb-5 text-lg font-bold text-text-base">New feedback source</h2>

			{newToken ? (
				<div class="flex flex-col gap-3">
					<p class="m-0 text-[0.8rem] text-danger-text">
						Copy the token now. It is shown only once; rotate the source if you lose it.
					</p>
					<FeedbackSetupSnippet token={newToken} />
					<Button type="button" variant="primary" size="sm" class="w-fit" onClick={onClose}>
						Done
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
