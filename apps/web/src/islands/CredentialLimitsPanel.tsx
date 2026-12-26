import { useState } from "preact/hooks";
import { type MessageKey, messageRef, renderUiError, t, type UiError } from "../i18n";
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

interface Limit {
	labelKey: MessageKey;
	max: number;
}

const LIFETIME: Limit = { labelKey: "settings.limits.lifetime", max: 365 };
const LAPSE: Limit = { labelKey: "settings.limits.lapse", max: 90 };

function daysError(value: string, max: number): string | undefined {
	const n = Number(value.trim());
	if (/^\d+$/.test(value.trim()) && n >= 1 && n <= max) return undefined;
	return t("settings.limits.daysError", { max });
}

function ReadOnlyLimits({ limits }: Readonly<{ limits: CredentialLimits }>) {
	return (
		<>
			<dl class="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm text-text-base m-0 sm:max-w-[420px]">
				<dt>{t(LIFETIME.labelKey)}</dt>
				<dd class="m-0 font-semibold">{limits.maxTokenLifetimeDays}</dd>
				<dt>{t(LAPSE.labelKey)}</dt>
				<dd class="m-0 font-semibold">{limits.credentialLapseDays}</dd>
			</dl>
			<p class="mb-0 mt-3 text-xs text-text-muted">{t("settings.limits.ownerOnly")}</p>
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
	const [status, setStatus] = useState<UiError | null>(null);
	const [error, setError] = useState<UiError | null>(null);

	const lifetimeError = submitted ? daysError(lifetime, LIFETIME.max) : undefined;
	const lapseError = submitted ? daysError(lapse, LAPSE.max) : undefined;

	async function save(e: Event) {
		e.preventDefault();
		setSubmitted(true);
		setStatus(null);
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
			setStatus(messageRef("settings.limits.saved"));
			onSaved({ ...limits, ...next });
		} catch (err) {
			setError(messageRef("settings.limits.saveFailed", { error: String(err) }));
		} finally {
			setSaving(false);
		}
	}

	return (
		<form onSubmit={save} noValidate>
			<div class="grid gap-x-4 sm:grid-cols-2">
				<Field
					label={t(LIFETIME.labelKey)}
					htmlFor="limit-lifetime"
					help={t("settings.limits.lifetimeHelp")}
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
				<Field
					label={t(LAPSE.labelKey)}
					htmlFor="limit-lapse"
					help={t("settings.limits.lapseHelp")}
					error={lapseError}
				>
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
			{error && <FormError class="m-0 mb-3">{renderUiError(error)}</FormError>}
			<div class="flex items-center gap-3">
				<Button type="submit" variant="primary" disabled={saving}>
					{saving ? t("common.saving") : t("settings.limits.save")}
				</Button>
				<span role="status" class="text-sm text-text-muted">
					{renderUiError(status)}
				</span>
			</div>
		</form>
	);
}

export function CredentialLimitsPanel(props: Readonly<FormProps>) {
	return (
		<section class="mb-6 px-5 py-4 bg-surface border border-border rounded-lg">
			<h3 class="subsection-title m-0 mb-3">{t("settings.limits.heading")}</h3>
			{!props.limits.lapseEnforced && (
				<p class="mt-0 mb-3 text-sm text-text-muted">{t("settings.limits.notEnforced")}</p>
			)}
			{props.limits.canEdit ? <LimitsForm {...props} /> : <ReadOnlyLimits limits={props.limits} />}
		</section>
	);
}
