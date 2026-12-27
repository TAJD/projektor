import { type MessageKey, t } from "../../i18n";
import type { Member } from "../issue-detail-helpers";
import Select, { type SelectOption } from "../ui/Select";
import { fieldText } from "./field-display";
import type { SprintFieldValue } from "./fields";

export interface SprintChoice {
	id: string;
	name: string;
	status: string;
	customFields?: readonly SprintFieldValue[];
}

const GROUPS: ReadonlyArray<[string, MessageKey]> = [
	["active", "planning.sprintSwitcher.group.active"],
	["planned", "planning.sprintSwitcher.group.planned"],
	["completed", "planning.sprintSwitcher.group.completed"],
];

function toOptions(
	sprints: readonly SprintChoice[],
	members: readonly Member[] | null
): SelectOption[] {
	return GROUPS.flatMap(([status, key]) =>
		sprints
			.filter((s) => s.status === status)
			.map((s) => ({
				value: s.id,
				label: s.name,
				group: t(key),
				description: (s.customFields ?? [])
					.map((f) => fieldText(f, members))
					.filter(Boolean)
					.join(" · "),
			}))
	);
}

/** Sprints grouped Active, Planned, Completed, each showing its field values. */
export function SprintSelect({
	sprints,
	value,
	onChange,
	members,
	ariaLabel,
	allLabel,
	placeholder,
}: Readonly<{
	sprints: readonly SprintChoice[];
	value: string;
	onChange: (sprintId: string) => void;
	members: readonly Member[] | null;
	ariaLabel: string;
	/** Adds an entry, with the value "", for no sprint filter. */
	allLabel?: string;
	placeholder?: string;
}>) {
	const options = toOptions(sprints, members);
	return (
		<Select
			wrap
			ariaLabel={ariaLabel}
			value={value}
			onChange={onChange}
			placeholder={placeholder}
			options={allLabel ? [{ value: "", label: allLabel }, ...options] : options}
		/>
	);
}
