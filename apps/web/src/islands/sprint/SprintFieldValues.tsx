import type { Member } from "../issue-detail-helpers";
import { fieldText } from "./field-display";
import type { SprintFieldValue } from "./fields";

export function SprintFieldValues({
	values,
	members,
}: Readonly<{ values?: readonly SprintFieldValue[]; members: readonly Member[] | null }>) {
	if (!values?.length) return null;
	return (
		<ul class="list-none m-0 p-0 flex flex-wrap gap-x-4 gap-y-1" data-testid="sprint-field-values">
			{values.map((field) => (
				<li key={field.key} class="min-w-0 text-sm text-text-muted [overflow-wrap:anywhere]">
					{fieldText(field, members)}
				</li>
			))}
		</ul>
	);
}
