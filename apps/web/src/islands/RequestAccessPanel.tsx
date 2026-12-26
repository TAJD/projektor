import { useEffect, useState } from "preact/hooks";
import { messageRef, renderUiError, t, type UiError } from "../i18n";
import { formatDateTime } from "../lib/date";
import {
	describeRequesterError,
	isAlreadyPendingError,
	type MyAccessRequestResponse,
	myAccessRequestPath,
	type RequestAccessResponse,
} from "../utils/access-requests";
import { apiFetch } from "../utils/api-client";
import { resolveWorkspaceSlug } from "../utils/workspace";
import { Button } from "./ui/Button";
import { Field } from "./ui/Field";
import { FormError } from "./ui/FormError";
import { Input, Textarea } from "./ui/Input";
import { CheckIcon } from "./ui/icons";

const CARD = "border border-border rounded-lg bg-surface p-4 max-w-2xl";
const SLUG_PATTERN = /^[a-z0-9-]{2,50}$/;

interface PendingRequest {
	workspaceSlug: string;
	message: string | null;
	createdAt?: number;
	alreadyPending: boolean;
}

function validateSlug(value: string): UiError | null {
	if (!value) return messageRef("accessRequests.form.slugRequired");
	if (!SLUG_PATTERN.test(value)) {
		return messageRef("accessRequests.form.slugInvalid");
	}
	return null;
}

export default function RequestAccessPanel({ workspaceSlug }: { workspaceSlug?: string }) {
	const [slug, setSlug] = useState(workspaceSlug ?? "");
	const [message, setMessage] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<UiError | null>(null);
	const [pending, setPending] = useState<PendingRequest | null>(null);

	useEffect(() => {
		setSlug((prev) => (prev ? prev : resolveWorkspaceSlug(workspaceSlug)));
	}, [workspaceSlug]);

	useEffect(() => {
		let cancelled = false;
		const target = workspaceSlug?.trim() || resolveWorkspaceSlug(workspaceSlug);
		if (!target) return;
		apiFetch<MyAccessRequestResponse>(myAccessRequestPath(target), { on401: "throw" })
			.then((result) => {
				if (cancelled || !result.request) return;
				setSlug(result.request.workspaceSlug);
				setPending({
					workspaceSlug: result.request.workspaceSlug,
					message: result.request.message,
					createdAt: result.request.createdAt,
					alreadyPending: false,
				});
			})
			.catch(() => {
				// A failed lookup only means the form opens fresh; it must stay usable.
			});
		return () => {
			cancelled = true;
		};
	}, [workspaceSlug]);

	async function submit(e: Event) {
		e.preventDefault();
		if (submitting) return;
		const workspace = slug.trim();
		const validation = validateSlug(workspace);
		if (validation) {
			setError(validation);
			return;
		}

		setSubmitting(true);
		setError(null);
		const note = message.trim();
		try {
			const created = await apiFetch<RequestAccessResponse>("/api/access-requests", {
				method: "POST",
				body: note ? { workspaceSlug: workspace, message: note } : { workspaceSlug: workspace },
			});
			setPending({
				workspaceSlug: created.workspaceSlug ?? workspace,
				message: created.message ?? (note || null),
				createdAt: created.createdAt,
				alreadyPending: false,
			});
		} catch (err) {
			if (isAlreadyPendingError(err)) {
				setPending({ workspaceSlug: workspace, message: null, alreadyPending: true });
			} else {
				setError(describeRequesterError(err, workspace));
			}
		} finally {
			setSubmitting(false);
		}
	}

	function startAnother() {
		setPending(null);
		setSlug("");
		setMessage("");
		setError(null);
	}

	if (pending) {
		return (
			<section class={CARD} aria-labelledby="access-request-pending-heading" aria-live="polite">
				<div role="status" class="flex flex-col gap-2">
					<div class="flex items-center gap-2">
						<CheckIcon className="h-5 w-5" aria-hidden="true" />
						<h2 id="access-request-pending-heading" class="section-title m-0">
							{pending.alreadyPending
								? t("accessRequests.pending.alreadyTitle")
								: t("accessRequests.pending.sentTitle")}
						</h2>
					</div>
					<p class="m-0 text-sm text-text-base">
						{pending.alreadyPending
							? t("accessRequests.pending.already", { workspace: pending.workspaceSlug })
							: t("accessRequests.pending.pending", { workspace: pending.workspaceSlug })}
					</p>
					{pending.createdAt !== undefined && (
						<p class="m-0 text-xs text-text-muted">
							{t("accessRequests.pending.sentAt", {
								date: formatDateTime(pending.createdAt),
							})}
						</p>
					)}
					{pending.message && (
						<p class="m-0 text-sm text-text-muted whitespace-pre-wrap break-words">
							{t("accessRequests.pending.note", { message: pending.message })}
						</p>
					)}
					<div class="mt-2">
						<Button variant="outline" onClick={startAnother}>
							{t("accessRequests.pending.requestAnother")}
						</Button>
					</div>
				</div>
			</section>
		);
	}

	return (
		<section class={CARD} aria-labelledby="request-access-heading">
			<h2 id="request-access-heading" class="section-title m-0 mb-1">
				{t("accessRequests.form.heading")}
			</h2>
			<p class="m-0 mb-4 text-sm text-text-muted">{t("accessRequests.form.description")}</p>
			<form onSubmit={submit} noValidate>
				<Field
					label={t("accessRequests.form.slugLabel")}
					htmlFor="access-request-workspace-slug"
					required
					help={t("accessRequests.form.slugHelp")}
				>
					<Input
						id="access-request-workspace-slug"
						name="workspaceSlug"
						value={slug}
						maxLength={50}
						placeholder={t("accessRequests.form.slugPlaceholder")}
						autoCapitalize="none"
						autoCorrect="off"
						spellcheck={false}
						required
						disabled={submitting}
						aria-invalid={error ? "true" : undefined}
						aria-describedby={error ? "access-request-error" : undefined}
						onInput={(e) => {
							setSlug((e.target as HTMLInputElement).value);
							if (error) setError(null);
						}}
					/>
				</Field>
				<Field
					label={t("accessRequests.form.messageLabel")}
					htmlFor="access-request-message"
					help={t("accessRequests.form.messageHelp")}
				>
					<Textarea
						id="access-request-message"
						name="message"
						value={message}
						rows={3}
						maxLength={500}
						placeholder={t("accessRequests.form.messagePlaceholder")}
						disabled={submitting}
						onInput={(e) => setMessage((e.target as HTMLTextAreaElement).value)}
					/>
				</Field>
				{error && (
					<FormError id="access-request-error" class="mb-3">
						{renderUiError(error)}
					</FormError>
				)}
				<Button type="submit" variant="primary" disabled={submitting}>
					{submitting ? t("accessRequests.form.submitting") : t("accessRequests.form.submit")}
				</Button>
			</form>
		</section>
	);
}
