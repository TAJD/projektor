import type { ComponentChildren, Ref } from "preact";
import { useCallback, useEffect, useId, useRef, useState } from "preact/hooks";
import { formatNumber, t } from "../../i18n";
import { localeLower } from "../../utils/locale-text";
import { CheckIcon, ChevronDownIcon, PlusIcon } from "./icons";
import { Portal } from "./Popover";
import {
	computeMenuPosition,
	type MenuPos,
	type SelectOption,
	useBodyScrollLock,
	useCloseOnOutside,
} from "./Select";

const OPEN_TRIGGER_KEYS = new Set(["ArrowDown", "Enter", " "]);
const TAP_SLOP_PX = 8;
const SEARCH_MENU_WIDTH = 256;
const VIEWPORT_MARGIN = 8;

interface Props {
	/** Selected values, in display order. */
	values: string[];
	options: SelectOption[];
	onChange: (values: string[]) => void;
	ariaLabel: string;
	disabled?: boolean;
	/** Label shown when nothing is selected ("Unassigned" for the assignee field). */
	placeholder?: string;
	/** Keep the trigger shrink-wrapped to its label on phones (see Select). */
	compact?: boolean;
	/** A fixed trigger label, for callers that show the selection themselves (tag chips). */
	triggerLabel?: string;
	/**
	 * PROJ-1165: a filter box at the top of the menu. On phones the menu becomes a
	 * full-height sheet with a Done button, since the keyboard would cover a half one.
	 */
	searchable?: boolean;
	/** Offered as a "Create" row when the filter text matches no option's label exactly. */
	onCreate?: (text: string) => void;
	/** Turns the filter text into the name offered for "Create"; defaults to trimming whitespace. */
	normalizeCreate?: (text: string) => string;
	/**
	 * The key two labels share when they are the same name. Used for both the
	 * filter comparison and the Create-row deduplication; defaults to plain lower
	 * case so stored labels such as English status names stay searchable in every
	 * interface language. Tag callers pass the API's ASCII fold so "API" and "api"
	 * are the same tag, while people search can pass locale-aware lower case.
	 */
	foldName?: (label: string) => string;
	/** Longer filter text gets a hint instead of the "Create" row. */
	maxCreateLength?: number;
	/** A short message shown under the filter box, announced politely (e.g. a limit reached). */
	notice?: string | null;
	/** Renders an option's label (a coloured tag chip); defaults to the plain label. */
	renderOption?: (opt: SelectOption) => ComponentChildren;
}

type Row = { kind: "option"; opt: SelectOption } | { kind: "create"; text: string };

const lowerName = (s: string) => s.toLowerCase();
const trimWhitespace = (s: string) => s.trim();

function visibleRows(
	options: SelectOption[],
	query: string,
	fold: (label: string) => string,
	create: { normalize: (text: string) => string } | null
): ReadonlyArray<Row> {
	const q = fold(query.trim());
	const rows: Row[] = options
		.filter((o) => q === "" || fold(o.label).includes(q))
		.map((opt) => ({ kind: "option", opt }));
	const text = create ? create.normalize(query) : "";
	if (create && text !== "") {
		const key = fold(text);
		if (!options.some((o) => fold(o.label) === key)) rows.push({ kind: "create", text });
	}
	return rows;
}

function withinCreateLimit(rows: ReadonlyArray<Row>, max: number | undefined): ReadonlyArray<Row> {
	if (max === undefined) return rows;
	return rows.filter((r) => r.kind !== "create" || r.text.length <= max);
}

/**
 * A multi-select dropdown in the same hand-rolled style as Select: a <button>
 * trigger + a positioned listbox with a checkbox mark per option. Clicking an
 * option toggles it without closing the menu, so several assignees can be
 * picked in one pass; deselecting everything leaves the field unassigned.
 * Keyboard: arrows move the highlight, Enter/Space toggles, Escape closes.
 * With `searchable`, focus moves into the filter box, which owns the arrows,
 * Enter and Escape (Space types a space).
 * Styling lives in components.css (`.select`, `.select-button`, `.select-menu`,
 * `.select-option`) so islands share one source of truth.
 */
export default function MultiSelect({
	values,
	options,
	onChange,
	ariaLabel,
	disabled = false,
	placeholder,
	compact = false,
	triggerLabel,
	searchable = false,
	onCreate,
	normalizeCreate = trimWhitespace,
	foldName,
	maxCreateLength,
	notice,
	renderOption,
}: Props) {
	const [open, setOpen] = useState(false);
	const [highlight, setHighlight] = useState(0);
	const [query, setQuery] = useState("");
	const [menuPos, setMenuPos] = useState<MenuPos | null>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const baseId = useId();
	const pointerStart = useRef<{ x: number; y: number } | null>(null);
	const dragged = useRef(false);
	const fold = foldName ?? lowerName;

	const allRows = visibleRows(
		options,
		searchable ? query : "",
		fold,
		searchable && onCreate ? { normalize: normalizeCreate } : null
	);
	const rows = withinCreateLimit(allRows, maxCreateLength);
	const status =
		notice ??
		(rows.length < allRows.length ? t("ui.namesMaxLength", { max: maxCreateLength }) : null);

	// Selected options in the caller's order (for assignees: the position order
	// the API returns), not the options list's order.
	const selectedOptions = values.flatMap((v) => {
		const opt = options.find((o) => o.value === v);
		return opt ? [opt] : [];
	});
	const label =
		triggerLabel ??
		(selectedOptions.length === 0
			? (placeholder ?? t("common.unassigned"))
			: selectedOptions.length === 1
				? selectedOptions[0].label
				: `${selectedOptions[0].label} +${formatNumber(selectedOptions.length - 1)}`);
	const fullLabel = selectedOptions.map((o) => o.label).join(", ");

	const close = useCallback(() => {
		setOpen(false);
		setQuery("");
	}, []);

	function closeAndRefocus() {
		close();
		buttonRef.current?.focus();
	}

	// Same positioning split as Select: fixed coordinates on desktop so the menu
	// escapes overflow-clipping ancestors; a CSS-owned bottom sheet on phones.
	const reposition = useCallback(() => {
		const rect =
			typeof window !== "undefined" && window.matchMedia?.("(max-width: 640px)").matches === true
				? undefined
				: buttonRef.current?.getBoundingClientRect();
		setMenuPos(rect ? computeMenuPosition(rect) : null);
	}, []);

	function openMenu() {
		reposition();
		setHighlight(0);
		setQuery("");
		setOpen(true);
	}

	useEffect(() => {
		if (open && searchable) searchRef.current?.focus();
	}, [open, searchable]);

	function choose(index: number) {
		const row = rows[index];
		if (!row || disabled) return;
		if (row.kind === "create") {
			onCreate?.(row.text);
		} else {
			const v = row.opt.value;
			onChange(values.includes(v) ? values.filter((x) => x !== v) : [...values, v]);
		}
		if (searchable && query !== "") {
			setQuery("");
			setHighlight(0);
		}
	}

	// Clamp the highlight when the rows shrink while the menu is open.
	useEffect(() => {
		if (highlight > rows.length - 1) setHighlight(Math.max(0, rows.length - 1));
	}, [rows.length, highlight]);

	const menuRef = useRef<HTMLElement | null>(null);
	useCloseOnOutside(open, close, reposition, rootRef, menuRef);
	// menuPos === null ⇔ mobile sheet mode (see reposition above).
	const sheet = open && menuPos === null;
	useBodyScrollLock(sheet);

	const moveHighlight: Record<string, () => void> = {
		ArrowDown: () => setHighlight((h) => Math.min(h + 1, rows.length - 1)),
		ArrowUp: () => setHighlight((h) => Math.max(h - 1, 0)),
	};

	function onKeyDown(e: KeyboardEvent) {
		if (disabled) return;
		if (!open) {
			if (OPEN_TRIGGER_KEYS.has(e.key)) {
				e.preventDefault();
				openMenu();
			}
			return;
		}
		const handlers: Record<string, () => void> = {
			...moveHighlight,
			Home: () => setHighlight(0),
			End: () => setHighlight(rows.length - 1),
			Enter: () => choose(highlight),
			" ": () => choose(highlight),
			Escape: () => close(),
		};
		if (e.key === "Tab") {
			close();
			return;
		}
		const handler = handlers[e.key];
		if (!handler) return;
		e.preventDefault();
		handler();
	}

	function onSearchKeyDown(e: KeyboardEvent) {
		if (e.key === "Tab") {
			close();
			return;
		}
		const handlers: Record<string, () => void> = {
			...moveHighlight,
			Enter: () => choose(highlight),
			Escape: () => closeAndRefocus(),
		};
		const handler = handlers[e.key];
		if (!handler) return;
		e.preventDefault();
		handler();
	}

	const listId = `${baseId}-menu`;
	const positionStyle = menuPos
		? {
				position: "fixed",
				top: `${menuPos.top}px`,
				left: `${menuPos.left}px`,
				minWidth: `${menuPos.width}px`,
				maxHeight: `${menuPos.maxHeight}px`,
			}
		: undefined;
	const searchWidth = Math.max(menuPos?.width ?? 0, SEARCH_MENU_WIDTH);
	const searchPositionStyle = menuPos
		? {
				...positionStyle,
				width: `${searchWidth}px`,
				left: `${Math.max(VIEWPORT_MARGIN, Math.min(menuPos.left, window.innerWidth - searchWidth - VIEWPORT_MARGIN))}px`,
			}
		: undefined;

	const listbox = (
		<ul
			ref={searchable ? undefined : (menuRef as Ref<HTMLUListElement>)}
			onPointerDown={(e: PointerEvent) => {
				pointerStart.current = { x: e.clientX, y: e.clientY };
				dragged.current = false;
			}}
			onPointerMove={(e: PointerEvent) => {
				const s = pointerStart.current;
				if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > TAP_SLOP_PX) {
					dragged.current = true;
				}
			}}
			onMouseDown={searchable ? (e: MouseEvent) => e.preventDefault() : undefined}
			onScroll={() => {
				if (pointerStart.current) dragged.current = true;
			}}
			id={listId}
			class={searchable ? "m-0 p-0 list-none" : "select-menu"}
			role="listbox"
			aria-label={ariaLabel}
			aria-multiselectable="true"
			style={searchable ? undefined : positionStyle}
		>
			{rows.map((row, i) => {
				const onClick = () => {
					if (dragged.current) {
						dragged.current = false;
						return;
					}
					choose(i);
				};
				const cls = i === highlight ? "select-option highlighted" : "select-option";
				if (row.kind === "create") {
					return (
						<li
							key="__create"
							id={`${baseId}-opt-${i}`}
							role="option"
							aria-selected={false}
							class={cls}
							onMouseEnter={() => setHighlight(i)}
							onClick={onClick}
						>
							<span class="select-option-check" aria-hidden="true">
								<PlusIcon className="h-4 w-4" />
							</span>
							<span class="grow truncate">{t("ui.createOption", { name: row.text })}</span>
						</li>
					);
				}
				const selected = values.includes(row.opt.value);
				return (
					<li
						key={row.opt.value}
						id={`${baseId}-opt-${i}`}
						role="option"
						aria-selected={selected}
						data-selected={selected || undefined}
						class={cls}
						onMouseEnter={() => setHighlight(i)}
						onClick={onClick}
					>
						<span class="select-option-check" aria-hidden="true">
							{selected ? <CheckIcon className="h-4 w-4" /> : null}
						</span>
						<span class="grow min-w-0">{renderOption ? renderOption(row.opt) : row.opt.label}</span>
					</li>
				);
			})}
			{searchable && rows.length === 0 && (
				<li class="px-3 py-2 text-sm text-text-muted" aria-disabled="true">
					{query.trim() ? t("ui.noMatches") : t("ui.nothingToChooseYet")}
				</li>
			)}
		</ul>
	);

	const searchMenu = (
		<div
			ref={menuRef as Ref<HTMLDivElement>}
			class="select-menu select-menu--full flex flex-col"
			style={searchPositionStyle}
		>
			<div class="sticky top-0 z-[1] -mx-1.5 -mt-1.5 mb-1 flex items-center gap-2 bg-bg px-1.5 pt-1.5">
				<input
					ref={searchRef}
					type="text"
					role="combobox"
					aria-label={t("ui.filterAria", { label: localeLower(ariaLabel) })}
					aria-expanded="true"
					aria-controls={listId}
					aria-autocomplete="list"
					aria-activedescendant={rows.length > 0 ? `${baseId}-opt-${highlight}` : undefined}
					placeholder={onCreate ? t("ui.filterOrCreate") : t("ui.filterPlaceholder")}
					autoComplete="off"
					value={query}
					onInput={(e) => {
						setQuery((e.target as HTMLInputElement).value);
						setHighlight(0);
					}}
					onKeyDown={onSearchKeyDown}
					class={[
						"min-w-0 flex-1 rounded-sm border border-border-control bg-bg px-2.5 py-1.5",
						"text-sm text-text-base max-sm:min-h-11 max-sm:text-base",
					].join(" ")}
				/>
				{sheet && (
					<button type="button" class="btn btn-outline" onClick={closeAndRefocus}>
						{t("ui.done")}
					</button>
				)}
			</div>
			<p role="status" class="m-0 px-3 pt-1.5 pb-1 text-xs text-text-muted empty:hidden">
				{status}
			</p>
			{listbox}
		</div>
	);

	const menu = searchable ? searchMenu : listbox;

	return (
		<div class={compact ? "select select--compact" : "select"} ref={rootRef}>
			<button
				ref={buttonRef}
				type="button"
				role="combobox"
				class="select-button"
				aria-label={ariaLabel}
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-controls={listId}
				aria-activedescendant={open && !searchable ? `${baseId}-opt-${highlight}` : undefined}
				disabled={disabled}
				title={fullLabel || undefined}
				onClick={() => (open ? close() : openMenu())}
				onKeyDown={onKeyDown}
			>
				<span>{label}</span>
				<span class="select-caret" aria-hidden="true">
					<ChevronDownIcon className="h-4 w-4" />
				</span>
			</button>
			{/* PROJ-848: the mobile sheet renders on <body>, so a transformed or
			    overflow-clipping ancestor can't re-anchor it, clip it, or steal its touch scroll. */}
			{open && (sheet ? <Portal into={document.body} vnode={menu} /> : menu)}
		</div>
	);
}
