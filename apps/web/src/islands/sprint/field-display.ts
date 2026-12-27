import { t } from "../../i18n";
import { formatFullDate } from "../../lib/date";
import type { Member } from "../issue-detail-helpers";
import type { SprintFieldValue } from "./fields";

export function personName(id: string, members: readonly Member[]): string {
	const member = members.find((m) => m.id === id);
	return member ? member.name || member.email : t("planning.sprintFields.unknownPerson");
}

/** "Label: value", or null while a person's name is still unknown. */
export function fieldText(field: SprintFieldValue, members: readonly Member[] | null) {
	let value = field.value;
	if (field.type === "user") {
		if (!members) return null;
		value = personName(value, members);
	} else if (field.type === "date" && /^\d{4}-\d{2}-\d{2}/.test(value)) {
		value = formatFullDate(value.slice(0, 10));
	}
	return t("planning.sprintFields.value", { label: field.label, value });
}
