import { useEffect, useRef } from "preact/hooks";
import { t } from "../../i18n";
import { foldTagName, MAX_LABELS, TAG_NAME_MAX, trimTagName } from "../../lib/project-tags";
import { localeLower } from "../../utils/locale-text";
import { projectBadgeStyle } from "../../utils/project-color";
import { XMarkIcon } from "./icons";
import MultiSelect from "./MultiSelect";
import { TagChip, type TagChipData } from "./TagChips";

interface Props {
	ariaLabel: string;
	/** Tag names on the issue, in display order. */
	values: string[];
	/** The tags to offer and colour chips from: the project's, plus any the caller already has. */
	knownTags: ReadonlyArray<TagChipData>;
	onChange: (names: string[]) => void;
	disabled?: boolean;
	compact?: boolean;
}

const sameName = (a: string, b: string) => foldTagName(a) === foldTagName(b);

function uniqueByName(names: readonly string[]): string[] {
	const out: string[] = [];
	for (const n of names) if (!out.some((o) => sameName(o, n))) out.push(n);
	return out;
}

/**
 * PROJ-1165: the issue tag field. Selected tags show as coloured chips with a
 * remove button; the searchable MultiSelect adds, removes and creates them
 * (an unknown name is auto-created in the issue's project when saved). Names
 * match and trim by the API's rules (foldTagName, trimTagName) and take a known
 * tag's spelling.
 */
export default function TagPicker({
	ariaLabel,
	values,
	knownTags,
	onChange,
	disabled = false,
	compact = false,
}: Props) {
	const known: TagChipData[] = [];
	for (const t of knownTags) if (!known.some((k) => sameName(k.name, t.name))) known.push(t);
	const canonical = (name: string) => known.find((t) => sameName(t.name, name))?.name ?? name;
	const colorOf = (name: string) => known.find((t) => sameName(t.name, name))?.color ?? null;
	const selected = uniqueByName(values.map(canonical));
	const options = [
		...known.map((t) => ({ value: t.name, label: t.name })),
		...selected
			.filter((v) => !known.some((t) => sameName(t.name, v)))
			.map((v) => ({ value: v, label: v })),
	];
	const atLimit = selected.length >= MAX_LABELS;
	const rootRef = useRef<HTMLDivElement>(null);
	const focusAfterRemove = useRef<number | null>(null);

	useEffect(() => {
		const index = focusAfterRemove.current;
		if (index === null) return;
		focusAfterRemove.current = null;
		const removeButtons = rootRef.current?.querySelectorAll<HTMLButtonElement>("li button");
		const target =
			removeButtons?.[Math.min(index, removeButtons.length - 1)] ??
			rootRef.current?.querySelector<HTMLButtonElement>("[role=combobox]");
		target?.focus();
	}, [values]);

	function commit(names: readonly string[]) {
		const next = uniqueByName(names.map(canonical));
		if (next.length > MAX_LABELS && next.length > selected.length) return;
		onChange(next);
	}

	function remove(index: number) {
		focusAfterRemove.current = index;
		commit(selected.filter((_, i) => i !== index));
	}

	return (
		<div ref={rootRef} class="flex flex-col items-start gap-1.5 min-w-0">
			{selected.length > 0 && (
				<ul
					aria-label={t("ui.selectedAria", { label: localeLower(ariaLabel) })}
					class="m-0 p-0 list-none flex flex-wrap gap-1.5 min-w-0"
				>
					{selected.map((name, index) => (
						<li
							key={name}
							class={[
								"inline-flex items-center max-w-full rounded-full border border-border bg-bg pl-2",
								"text-xs leading-tight text-text-base max-sm:pl-3 max-sm:text-sm",
							].join(" ")}
							style={projectBadgeStyle(colorOf(name))}
						>
							<span class="truncate">{name}</span>
							<button
								type="button"
								aria-label={t("ui.removeTagAria", { name })}
								title={t("ui.removeNamed", { name })}
								disabled={disabled}
								onClick={() => remove(index)}
								class={[
									"inline-flex items-center justify-center h-6 w-6 shrink-0 rounded-full",
									"border-none bg-transparent p-0 text-text-muted cursor-pointer hover:text-text-base",
									"max-sm:h-11 max-sm:w-11",
								].join(" ")}
							>
								<XMarkIcon className="h-3.5 w-3.5 max-sm:h-4 max-sm:w-4" aria-hidden="true" />
							</button>
						</li>
					))}
				</ul>
			)}
			<MultiSelect
				ariaLabel={ariaLabel}
				values={selected}
				options={options}
				onChange={commit}
				disabled={disabled}
				compact={compact}
				triggerLabel={selected.length > 0 ? t("ui.editTags") : t("ui.addTags")}
				searchable
				onCreate={(text) => commit([...selected, text])}
				normalizeCreate={trimTagName}
				foldName={foldTagName}
				maxCreateLength={TAG_NAME_MAX}
				notice={atLimit ? t("ui.tagLimit", { max: MAX_LABELS }) : null}
				renderOption={(opt) => <TagChip tag={{ name: opt.label, color: colorOf(opt.label) }} />}
			/>
		</div>
	);
}
