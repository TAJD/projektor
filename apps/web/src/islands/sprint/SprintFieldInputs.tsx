import { t } from "../../i18n";
import type { Member } from "../issue-detail-helpers";
import { Field } from "../ui/Field";
import { Input } from "../ui/Input";
import Select from "../ui/Select";
import { personName } from "./field-display";
import type { SprintFieldDef } from "./fields";

interface Props {
	field: SprintFieldDef;
	value: string;
	members: readonly Member[] | null;
	onChange: (value: string) => void;
}

function choicesFor(field: SprintFieldDef, value: string, members: readonly Member[] | null) {
	const known =
		field.type === "user"
			? (members ?? []).map((m) => ({ value: m.id, label: m.name || m.email }))
			: (field.options ?? []).map((o) => ({ value: o, label: o }));
	// A stored value the list lacks (someone who left) still shows, and is kept unless changed.
	if (value && !known.some((o) => o.value === value)) {
		let label = value;
		if (field.type === "user") {
			label = members ? personName(value, members) : t("common.loading");
		}
		known.push({ value, label });
	}
	return [{ value: "", label: t("planning.sprintFields.notSet") }, ...known];
}

export function SprintFieldInput({ field, value, members, onChange }: Readonly<Props>) {
	if (field.type === "select" || field.type === "user") {
		return (
			<Field label={field.label} class="[overflow-wrap:anywhere]">
				<Select
					wrap
					ariaLabel={field.label}
					value={value}
					onChange={onChange}
					options={choicesFor(field, value, members)}
				/>
			</Field>
		);
	}
	const id = `sprint-field-${field.key}`;
	return (
		<Field label={field.label} htmlFor={id} class="[overflow-wrap:anywhere]">
			<Input
				id={id}
				type={field.type}
				step={field.type === "number" ? "any" : undefined}
				value={value}
				onInput={(e) => onChange((e.target as HTMLInputElement).value)}
			/>
		</Field>
	);
}
