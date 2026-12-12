import { useState } from "preact/hooks";
import { apiFetch } from "../utils/api-client";
import FeedbackSetupSnippet from "./FeedbackSetupSnippet";
import { Button } from "./ui/Button";
import { Field } from "./ui/Field";
import { Input, Textarea } from "./ui/Input";

export interface FeedbackSource {
	id: string;
	name: string;
	description: string | null;
	isActive: boolean;
	allowedOrigins: string[] | null;
	tokenPreview: string | null;
	createdAt: number;
	revokedAt: number | null;
}

export interface FeedbackVersionSummary {
	appVersion: string | null;
	totalCount: number;
	withCommentCount: number;
	thumbsUpPct: number | null;
	avgFiveStar: number | null;
	lastSeenAt: number;
}

interface Props {
	source: FeedbackSource;
	projectId: string;
	workspaceSlug?: string;
	onChanged: () => void;
}

type Confirming = "rotate" | "revoke" | null;

const LABEL = "text-[0.8rem] font-semibold text-text-muted";
const SECTION = "flex flex-col gap-2";
const H2 = "m-0 text-[0.95rem] font-bold text-text-base";

function formatDate(ts: number): string {
	return new Date(ts * 1000).toLocaleDateString();
}

export function parseOrigins(raw: string): string[] {
	return raw
		.split(/[\n,]/)
		.map((s) => s.trim())
		.filter(Boolean);
}

function DetailsForm({
	source,
	onSave,
}: Readonly<{ source: FeedbackSource; onSave: (body: Record<string, unknown>) => Promise<void> }>) {
	const initialOrigins = (source.allowedOrigins ?? []).join("\n");
	const [name, setName] = useState(source.name);
	const [description, setDescription] = useState(source.description ?? "");
	const [origins, setOrigins] = useState(initialOrigins);
	const [saving, setSaving] = useState(false);

	const body: Record<string, unknown> = {};
	if (name.trim() !== source.name) body.name = name.trim();
	if (description.trim() !== (source.description ?? "")) {
		body.description = description.trim() || null;
	}
	if (parseOrigins(origins).join("\n") !== initialOrigins) {
		const list = parseOrigins(origins);
		body.allowedOrigins = list.length > 0 ? list : null;
	}
	const dirty = Object.keys(body).length > 0;

	async function submit(e: Event) {
		e.preventDefault();
		if (!dirty || !name.trim()) return;
		setSaving(true);
		try {
			await onSave(body);
		} finally {
			setSaving(false);
		}
	}

	return (
		<form onSubmit={submit} class={SECTION}>
			<h2 class={H2}>Details</h2>
			<Field label="Name" htmlFor="fs-edit-name" required>
				<Input
					id="fs-edit-name"
					value={name}
					maxLength={100}
					required
					onInput={(e) => setName((e.target as HTMLInputElement).value)}
				/>
			</Field>
			<Field label="Description" htmlFor="fs-edit-desc">
				<Input
					id="fs-edit-desc"
					value={description}
					maxLength={500}
					onInput={(e) => setDescription((e.target as HTMLInputElement).value)}
				/>
			</Field>
			<Field
				label="Allowed origins"
				htmlFor="fs-edit-origins"
				help="One per line, e.g. https://app.example.com. Browsers on other origins get no CORS header. Empty accepts any origin."
			>
				<Textarea
					id="fs-edit-origins"
					rows={3}
					value={origins}
					onInput={(e) => setOrigins((e.target as HTMLTextAreaElement).value)}
				/>
			</Field>
			<Button
				type="submit"
				variant="primary"
				size="sm"
				class="w-fit"
				disabled={!dirty || !name.trim() || saving}
			>
				{saving ? "Saving…" : "Save changes"}
			</Button>
		</form>
	);
}

function ReadOnlyDetails({ source }: Readonly<{ source: FeedbackSource }>) {
	return (
		<div class={SECTION}>
			<h2 class={H2}>Details</h2>
			{source.description && <p class="m-0 text-[0.875rem]">{source.description}</p>}
			<span class={LABEL}>Allowed origins</span>
			<span class="text-[0.875rem] text-text-base break-all">
				{source.allowedOrigins?.length ? source.allowedOrigins.join(", ") : "Any origin"}
			</span>
		</div>
	);
}

function StatusControl({
	source,
	onToggle,
}: Readonly<{ source: FeedbackSource; onToggle: () => void }>) {
	return (
		<div class={SECTION}>
			<h2 class={H2}>Status</h2>
			<p class="m-0 text-[0.875rem] text-text-base">
				{source.isActive
					? "Active: accepting submissions."
					: "Paused: submissions are rejected with 403 until you resume. The token is unchanged."}
			</p>
			<Button variant="outline" size="sm" class="w-fit" onClick={onToggle}>
				{source.isActive ? "Pause source" : "Resume source"}
			</Button>
		</div>
	);
}

function DangerZone({
	confirming,
	setConfirming,
	onRotate,
	onRevoke,
}: Readonly<{
	confirming: Confirming;
	setConfirming: (c: Confirming) => void;
	onRotate: () => void;
	onRevoke: () => void;
}>) {
	if (confirming) {
		const rotate = confirming === "rotate";
		return (
			<div class={SECTION}>
				<h2 class={H2}>Danger zone</h2>
				<p class="m-0 text-[0.875rem] text-text-base">
					{rotate
						? "Rotate the token? The current token stops working immediately; update your site with the new one."
						: "Revoke this source permanently? Its token stops working for good. Past feedback is kept."}
				</p>
				<span class="inline-flex gap-2 flex-wrap">
					<Button variant="danger" size="sm" onClick={rotate ? onRotate : onRevoke}>
						{rotate ? "Rotate token" : "Revoke source"}
					</Button>
					<Button variant="outline" size="sm" onClick={() => setConfirming(null)}>
						Cancel
					</Button>
				</span>
			</div>
		);
	}
	return (
		<div class={SECTION}>
			<h2 class={H2}>Danger zone</h2>
			<span class="inline-flex gap-2 flex-wrap">
				<Button variant="outline" size="sm" onClick={() => setConfirming("rotate")}>
					Rotate token…
				</Button>
				<Button
					variant="outline"
					size="sm"
					class="text-danger-text border-danger-border"
					onClick={() => setConfirming("revoke")}
				>
					Revoke source…
				</Button>
			</span>
		</div>
	);
}

export default function FeedbackSourceSettings({
	source,
	projectId,
	workspaceSlug,
	onChanged,
}: Props) {
	const [confirming, setConfirming] = useState<Confirming>(null);
	const [newToken, setNewToken] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [saved, setSaved] = useState(false);
	const path = `/api/projects/${projectId}/feedback-sources/${source.id}`;
	const revoked = source.revokedAt !== null;

	async function run(fn: () => Promise<void>) {
		setError(null);
		setSaved(false);
		try {
			await fn();
		} catch (e) {
			setError(String(e));
		}
	}

	const patch = (body: Record<string, unknown>) =>
		run(async () => {
			await apiFetch(path, { method: "PATCH", workspaceSlug, body });
			onChanged();
		});

	const save = (body: Record<string, unknown>) =>
		run(async () => {
			await apiFetch(path, { method: "PATCH", workspaceSlug, body });
			setSaved(true);
			onChanged();
		});

	const rotate = () =>
		run(async () => {
			const result = await apiFetch<{ token: string }>(`${path}/rotate`, {
				method: "POST",
				workspaceSlug,
			});
			setConfirming(null);
			setNewToken(result.token);
			onChanged();
		});

	const revoke = () =>
		run(async () => {
			await apiFetch(path, { method: "DELETE", workspaceSlug });
			setConfirming(null);
			onChanged();
		});

	return (
		<section class="flex flex-col gap-6 max-w-[640px]">
			{error && (
				<p role="alert" class="m-0 text-danger-text">
					{error}
				</p>
			)}
			{saved && (
				<p role="status" class="m-0 text-[0.875rem] text-text-muted">
					Saved.
				</p>
			)}

			{revoked && (
				<div class="p-3 bg-surface border border-border rounded-md text-[0.875rem] text-text-base">
					Revoked on {formatDate(source.revokedAt as number)}. This source can't accept submissions;
					its past feedback is kept. Create a new source to replace it.
				</div>
			)}

			{revoked ? (
				<ReadOnlyDetails source={source} />
			) : (
				<DetailsForm key={source.id} source={source} onSave={save} />
			)}

			<div class={SECTION}>
				<h2 class={H2}>Token</h2>
				<code class="font-mono text-[0.85rem] w-fit">
					{source.tokenPreview ?? "Hidden (created before token hints; rotate to see one)"}
				</code>
				<span class="text-[0.75rem] text-text-muted">Created {formatDate(source.createdAt)}</span>
			</div>

			{!revoked && (
				<>
					<StatusControl source={source} onToggle={() => patch({ isActive: !source.isActive })} />

					<div class={SECTION}>
						<h2 class={H2}>Send feedback from your site</h2>
						{newToken && (
							<p class="m-0 text-[0.8rem] text-danger-text">
								New token below. Copy it now: it is shown only once.
							</p>
						)}
						<FeedbackSetupSnippet token={newToken} />
					</div>

					<DangerZone
						confirming={confirming}
						setConfirming={setConfirming}
						onRotate={rotate}
						onRevoke={revoke}
					/>
				</>
			)}
		</section>
	);
}
