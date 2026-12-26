import { formatNumber } from "../../i18n";
import { projectBadgeStyle } from "../../utils/project-color";

export interface TagChipData {
	name: string;
	color?: string | null;
}

const CHIP_CLASS =
	"inline-block align-middle max-w-full px-2 py-[0.1rem] rounded-full border border-border " +
	"bg-bg text-xs leading-tight text-text-base truncate";

export function TagChip({ tag }: Readonly<{ tag: TagChipData }>) {
	return (
		<span class={CHIP_CLASS} style={projectBadgeStyle(tag.color)} title={tag.name}>
			{tag.name}
		</span>
	);
}

export function TagChips({
	tags,
	max,
	class: extraClass,
}: Readonly<{
	tags: ReadonlyArray<TagChipData> | null | undefined;
	max?: number;
	class?: string;
}>) {
	if (!tags || tags.length === 0) return null;
	const shown = max !== undefined && tags.length > max ? tags.slice(0, max) : tags;
	const hidden = tags.slice(shown.length);
	return (
		<span class={`flex flex-wrap gap-1 min-w-0 ${extraClass ?? ""}`}>
			{shown.map((t) => (
				<TagChip key={t.name} tag={t} />
			))}
			{hidden.length > 0 && (
				<span class={CHIP_CLASS} title={hidden.map((t) => t.name).join(", ")}>
					+{formatNumber(hidden.length)}
				</span>
			)}
		</span>
	);
}
