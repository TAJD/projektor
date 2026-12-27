import { t } from "../../i18n";
import { Field } from "../ui/Field";
import Select from "../ui/Select";
import { type SprintChoices, type SprintFieldDef, selectFields } from "./fields";

/** One dropdown per select-type sprint field. Shared by the board and the sprints page. */
export function SprintFieldFilters({
	fields,
	choices,
	onChange,
}: Readonly<{
	fields: readonly SprintFieldDef[];
	choices: SprintChoices;
	onChange: (choices: SprintChoices) => void;
}>) {
	function choose(key: string, value: string) {
		const { [key]: _, ...rest } = choices;
		onChange(value ? { ...rest, [key]: value } : rest);
	}

	return (
		<>
			{selectFields(fields).map((field) => (
				<Field
					key={field.key}
					label={field.label}
					flush
					class="min-w-0 max-w-full max-sm:w-full sm:max-w-[16rem]"
				>
					<Select
						wrap
						ariaLabel={field.label}
						value={choices[field.key] ?? ""}
						onChange={(value) => choose(field.key, value)}
						options={[
							{ value: "", label: t("common.all") },
							...(field.options ?? []).map((o) => ({ value: o, label: o })),
						]}
					/>
				</Field>
			))}
		</>
	);
}
