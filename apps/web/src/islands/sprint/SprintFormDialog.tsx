import { useState } from "preact/hooks";
import { renderUiError, t, type UiError } from "../../i18n";
import { ApiError, apiFetch } from "../../utils/api-client";
import { dateInputToUnix, unixToDateInput } from "../../utils/date-input";
import { Button } from "../ui/Button";
import { ButtonRow } from "../ui/ButtonRow";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { FormError } from "../ui/FormError";
import { Input } from "../ui/Input";
import { useMembers, useSprintFields } from "./fields";
import { SprintFieldInput } from "./SprintFieldInputs";
import type { SprintRecord } from "./types";

// Matches what the API sends (apps/api/src/schemas/sprints.ts). Shown translated.
const DATE_ORDER_MESSAGE = "End date can't be before the start date";

export interface SprintFormValues {
	name: string;
	goal: string;
	start: string;
	end: string;
}

export type SprintPatch = Partial<Pick<SprintRecord, "name" | "goal" | "startDate" | "endDate">> & {
	customFields?: Record<string, string | null>;
};

type FieldValues = Record<string, string>;

function fieldValuesOf(sprint: SprintRecord | undefined): FieldValues {
	return Object.fromEntries((sprint?.customFields ?? []).map((f) => [f.key, f.value]));
}

/** Only what changed; an emptied control clears the value. */
export function buildFieldPatch(before: FieldValues, after: FieldValues) {
	return Object.fromEntries(
		Object.entries(after)
			.filter(([key, value]) => value !== (before[key] ?? ""))
			.map(([key, value]) => [key, value || null])
	);
}

function valuesOf(sprint: SprintRecord | undefined): SprintFormValues {
	return {
		name: sprint?.name ?? "",
		goal: sprint?.goal ?? "",
		start: unixToDateInput(sprint?.startDate),
		end: unixToDateInput(sprint?.endDate),
	};
}

export function buildCreateSprintBody(
	projectId: string,
	{ name, goal, start, end }: SprintFormValues
): Record<string, unknown> {
	const body: Record<string, unknown> = { name: name.trim(), projectId };
	if (goal.trim()) body.goal = goal.trim();
	// PROJ-875: the API takes unix seconds, not the date input's "YYYY-MM-DD" string.
	const startDate = dateInputToUnix(start);
	const endDate = dateInputToUnix(end);
	if (startDate !== null) body.startDate = startDate;
	if (endDate !== null) body.endDate = endDate;
	return body;
}

// Only what changed: a date set elsewhere may not be at local midnight, and resending
// it from the input would move it.
export function buildSprintPatch(before: SprintFormValues, after: SprintFormValues): SprintPatch {
	const patch: SprintPatch = {};
	if (after.name !== before.name) patch.name = after.name.trim();
	if (after.goal !== before.goal) patch.goal = after.goal.trim() || null;
	if (after.start !== before.start) patch.startDate = dateInputToUnix(after.start);
	if (after.end !== before.end) patch.endDate = dateInputToUnix(after.end);
	return patch;
}

type Props = Readonly<
	{
		workspaceSlug?: string;
		onClose: () => void;
	} & (
		| { sprint: SprintRecord; onSaved: (patch: SprintPatch) => void | Promise<void> }
		| { sprint?: undefined; projectId: string; onSaved: () => void | Promise<void> }
	)
>;

function useFieldValues(
	sprint: SprintRecord | undefined,
	projectId: string,
	workspaceSlug: string | undefined
) {
	const { fields, failed } = useSprintFields(projectId, workspaceSlug);
	const members = useMembers(
		workspaceSlug,
		fields.some((f) => f.type === "user")
	);
	const [initial] = useState(() => fieldValuesOf(sprint));
	const [values, setValues] = useState(initial);
	const set = (key: string, value: string) => setValues((prev) => ({ ...prev, [key]: value }));
	const changes = () => buildFieldPatch(initial, values);

	return { fields, failed, members, values, set, changes };
}

/** The one create and edit form. Mount it to open it. */
export function SprintFormDialog(props: Props) {
	const { sprint, workspaceSlug, onClose } = props;
	const [initial] = useState(() => valuesOf(sprint));
	const [values, setValues] = useState(initial);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<UiError | null>(null);
	const [serverDateError, setServerDateError] = useState(false);
	const custom = useFieldValues(
		sprint,
		props.sprint ? props.sprint.projectId : props.projectId,
		workspaceSlug
	);

	const datesChanged = values.start !== initial.start || values.end !== initial.end;
	const badOrder =
		datesChanged && values.start !== "" && values.end !== "" && values.end < values.start;
	const dateError = badOrder || serverDateError ? t("planning.sprints.dateOrderError") : undefined;
	const title = sprint
		? t("planning.sprints.editTitle", { name: sprint.name })
		: t("planning.sprints.new");

	function set(key: keyof SprintFormValues) {
		return (e: Event) => {
			const { value } = e.target as HTMLInputElement;
			setValues((prev) => ({ ...prev, [key]: value }));
			setServerDateError(false);
		};
	}

	function close() {
		if (!saving) onClose();
	}

	async function submit(e: Event) {
		e.preventDefault();
		if (!values.name.trim() || badOrder) return;
		setSaving(true);
		setError(null);
		try {
			const customFields = custom.changes();
			const hasFields = Object.keys(customFields).length > 0;
			if (props.sprint) {
				const patch = buildSprintPatch(initial, values);
				if (hasFields) patch.customFields = customFields;
				if (Object.keys(patch).length > 0) {
					await apiFetch(`/api/sprints/${props.sprint.id}`, {
						method: "PATCH",
						workspaceSlug,
						body: patch,
					});
					await props.onSaved(patch);
				}
			} else {
				await apiFetch("/api/sprints", {
					method: "POST",
					workspaceSlug,
					body: {
						...buildCreateSprintBody(props.projectId, values),
						...(hasFields && { customFields }),
					},
				});
				await props.onSaved();
			}
			onClose();
		} catch (err) {
			if (err instanceof ApiError && err.detail === DATE_ORDER_MESSAGE) setServerDateError(true);
			else setError(String(err));
		} finally {
			setSaving(false);
		}
	}

	return (
		<Dialog open onClose={close} ariaLabel={title}>
			<h2 class="section-title m-0 mb-4 [overflow-wrap:anywhere]">{title}</h2>
			<form onSubmit={submit}>
				<Field label={t("planning.sprints.field.name")} htmlFor="sprint-name" required>
					<Input
						id="sprint-name"
						type="text"
						placeholder={t("planning.sprints.namePlaceholder")}
						value={values.name}
						onInput={set("name")}
						required
						maxLength={255}
					/>
				</Field>
				<Field label={t("planning.sprints.field.goal")} htmlFor="sprint-goal">
					<Input
						id="sprint-goal"
						type="text"
						placeholder={t("planning.sprints.goalPlaceholder")}
						value={values.goal}
						onInput={set("goal")}
						maxLength={2000}
					/>
				</Field>
				<div class="flex flex-col sm:flex-row sm:gap-4">
					<Field
						label={t("planning.sprints.field.startDate")}
						htmlFor="sprint-start"
						class="sm:flex-1 min-w-0"
					>
						<Input id="sprint-start" type="date" value={values.start} onInput={set("start")} />
					</Field>
					<Field
						label={t("planning.sprints.field.endDate")}
						htmlFor="sprint-end"
						class="sm:flex-1 min-w-0"
						error={dateError}
					>
						<Input
							id="sprint-end"
							type="date"
							value={values.end}
							onInput={set("end")}
							aria-invalid={dateError ? "true" : undefined}
						/>
					</Field>
				</div>
				{custom.fields.map((field) => (
					<SprintFieldInput
						key={field.key}
						field={field}
						value={custom.values[field.key] ?? ""}
						members={custom.members}
						onChange={(value) => custom.set(field.key, value)}
					/>
				))}
				{custom.failed && (
					<FormError class="m-0 mb-3">{t("planning.sprintFields.loadError")}</FormError>
				)}
				{error && <FormError class="m-0 mb-3">{renderUiError(error)}</FormError>}
				<ButtonRow class="flex justify-end gap-2 mt-1">
					<Button variant="outline" onClick={close} disabled={saving}>
						{t("common.cancel")}
					</Button>
					<Button type="submit" variant="primary" disabled={saving || !values.name.trim()}>
						{sprint
							? saving
								? t("common.saving")
								: t("common.save")
							: saving
								? t("planning.sprints.create.creating")
								: t("planning.sprints.create.submit")}
					</Button>
				</ButtonRow>
			</form>
		</Dialog>
	);
}
