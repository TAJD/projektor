import { useState } from "preact/hooks";
import { apiFetch } from "../utils/api-client";
import { Button } from "./ui/Button";
import { Field } from "./ui/Field";
import { FormError } from "./ui/FormError";
import { Input } from "./ui/Input";

export interface CredentialLimits {
	maxTokenLifetimeDays: number;
	credentialLapseDays: number;
	lapseEnforced: boolean;
	canEdit: boolean;
}

const LIFETIME = { label: "Longest token lifetime (days)", max: 365 };
const LAPSE = { label: "Days without a sign-in before credentials lapse", max: 90 };
const LIFETIME_HELP =
	"1 to 365. Applies to new tokens only; revoke an older token to end it sooner.";
const LAPSE_HELP =
	"1 to 90. Applies to API tokens and connected apps. Signing in to the web app renews them.";

function daysError(value: string, max: number): string | undefined {
	const n = Number(value.trim());
	if (/^\d+$/.test(value.trim()) && n >= 1 && n <= max) return undefined;
	return `Enter a whole number of days from 1 to ${max}`;
}

function ReadOnlyLimits({ limits }: Readonly<{ limits: CredentialLimits }>) {
	return (
		<>
			<dl class="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm text-text-base m-0 sm:max-w-[420px]">
				<dt>{LIFETIME.label}</dt>
				<dd class="m-0 font-semibold">{limits.maxTokenLifetimeDays}</dd>
				<dt>{LAPSE.label}</dt>
				<dd class="m-0 font-semibold">{limits.credentialLapseDays}</dd>
			</dl>
			<p class="mb-0 mt-3 text-xs text-text-muted">Only an owner can change these.</p>
		</>
	);
}

interface FormProps {
	workspaceSlug: string;
	limits: CredentialLimits;
	onSaved: (limits: CredentialLimits) => void;
}

function LimitsForm({ workspaceSlug, limits, onSaved }: Readonly<FormProps>) {
	const [lifetime, setLifetime] = useState(String(limits.maxTokenLifetimeDays));
	const [lapse, setLapse] = useState(String(limits.credentialLapseDays));
	const [submitted, setSubmitted] = useState(false);
	const [saving, setSaving] = useState(false);
	const [status, setStatus] = useState("");
	const [error, setError] = useState<string | null>(null);

	const lifetimeError = submitted ? daysError(lifetime, LIFETIME.max) : undefined;
	const lapseError = submitted ? daysError(lapse, LAPSE.max) : undefined;

	async function save(e: Event) {
		e.preventDefault();
		setSubmitted(true);
		setStatus("");
		setError(null);
		if (daysError(lifetime, LIFETIME.max) || daysError(lapse, LAPSE.max)) return;
		setSaving(true);
		const next = { maxTokenLifetimeDays: Number(lifetime), credentialLapseDays: Number(lapse) };
		try {
			await apiFetch(`/api/workspaces/${workspaceSlug}/credential-limits`, {
				method: "PATCH",
				workspaceSlug,
				body: next,
			});
			setStatus("Saved.");
			onSaved({ ...limits, ...next });
		} catch (err) {
			setError(`Could not save: ${String(err)}`);
		} finally {
			setSaving(false);
		}
	}

	return (
		<form onSubmit={save} noValidate>
			<div class="grid gap-x-4 sm:grid-cols-2">
				<Field
					label={LIFETIME.label}
					htmlFor="limit-lifetime"
					help={LIFETIME_HELP}
					error={lifetimeError}
				>
					<Input
						id="limit-lifetime"
						class="sm:max-w-[240px]"
						type="text"
						inputMode="numeric"
						autoComplete="off"
						value={lifetime}
						onInput={(e) => setLifetime((e.target as HTMLInputElement).value)}
					/>
				</Field>
				<Field label={LAPSE.label} htmlFor="limit-lapse" help={LAPSE_HELP} error={lapseError}>
					<Input
						id="limit-lapse"
						class="sm:max-w-[240px]"
						type="text"
						inputMode="numeric"
						autoComplete="off"
						value={lapse}
						onInput={(e) => setLapse((e.target as HTMLInputElement).value)}
					/>
				</Field>
			</div>
			{error && <FormError class="m-0 mb-3">{error}</FormError>}
			<div class="flex items-center gap-3">
				<Button type="submit" variant="primary" disabled={saving}>
					{saving ? "Saving…" : "Save limits"}
				</Button>
				<span role="status" class="text-sm text-text-muted">
					{status}
				</span>
			</div>
		</form>
	);
}

export function CredentialLimitsPanel(props: Readonly<FormProps>) {
	return (
		<section class="mb-6 px-5 py-4 bg-surface border border-border rounded-lg">
			<h3 class="subsection-title m-0 mb-3">Token limits</h3>
			{!props.limits.lapseEnforced && (
				<p class="mt-0 mb-3 text-sm text-text-muted">
					Nothing lapses on this deployment, because Cloudflare Access is not set up.
				</p>
			)}
			{props.limits.canEdit ? <LimitsForm {...props} /> : <ReadOnlyLimits limits={props.limits} />}
		</section>
	);
}
