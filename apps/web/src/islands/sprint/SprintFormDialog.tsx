import { useState } from "preact/hooks";
import { ApiError, apiFetch } from "../../utils/api-client";
import { dateInputToUnix, unixToDateInput } from "../../utils/date-input";
import { Button } from "../ui/Button";
import { ButtonRow } from "../ui/ButtonRow";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { FormError } from "../ui/FormError";
import { Input } from "../ui/Input";
import type { SprintRecord } from "./types";

// Must match the message the API sends (apps/api/src/schemas/sprints.ts).
const DATE_ORDER_MESSAGE = "End date can't be before the start date";

export interface SprintFormValues {
	name: string;
	goal: string;
	start: string;
	end: string;
}

export type SprintPatch = Partial<Pick<SprintRecord, "name" | "goal" | "startDate" | "endDate">>;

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

/** The one create and edit form. Mount it to open it. */
export function SprintFormDialog(props: Props) {
	const { sprint, workspaceSlug, onClose } = props;
	const [initial] = useState(() => valuesOf(sprint));
	const [values, setValues] = useState(initial);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [serverDateError, setServerDateError] = useState(false);

	const datesChanged = values.start !== initial.start || values.end !== initial.end;
	const badOrder =
		datesChanged && values.start !== "" && values.end !== "" && values.end < values.start;
	const dateError = badOrder || serverDateError ? DATE_ORDER_MESSAGE : undefined;
	const title = sprint ? `Edit ${sprint.name}` : "New sprint";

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
			if (props.sprint) {
				const patch = buildSprintPatch(initial, values);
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
					body: buildCreateSprintBody(props.projectId, values),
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
				<Field label="Name" htmlFor="sprint-name" required>
					<Input
						id="sprint-name"
						type="text"
						placeholder="e.g. Sprint 1"
						value={values.name}
						onInput={set("name")}
						required
						maxLength={255}
					/>
				</Field>
				<Field label="Goal (optional)" htmlFor="sprint-goal">
					<Input
						id="sprint-goal"
						type="text"
						placeholder="What do you want to achieve this sprint?"
						value={values.goal}
						onInput={set("goal")}
						maxLength={2000}
					/>
				</Field>
				<div class="flex flex-col sm:flex-row sm:gap-4">
					<Field label="Start date (optional)" htmlFor="sprint-start" class="sm:flex-1 min-w-0">
						<Input id="sprint-start" type="date" value={values.start} onInput={set("start")} />
					</Field>
					<Field
						label="End date (optional)"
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
				{error && <FormError class="m-0 mb-3">{error}</FormError>}
				<ButtonRow class="flex justify-end gap-2 mt-1">
					<Button variant="outline" onClick={close} disabled={saving}>
						Cancel
					</Button>
					<Button type="submit" variant="primary" disabled={saving || !values.name.trim()}>
						{sprint ? (saving ? "Saving…" : "Save") : saving ? "Creating…" : "Create sprint"}
					</Button>
				</ButtonRow>
			</form>
		</Dialog>
	);
}
