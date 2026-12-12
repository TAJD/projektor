import type { Ref } from "preact";
import { useCallback, useEffect, useId, useRef, useState } from "preact/hooks";
import { CheckIcon, ChevronDownIcon } from "./icons";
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
}

/**
 * A multi-select dropdown in the same hand-rolled style as Select: a <button>
 * trigger + a positioned listbox with a checkbox mark per option. Clicking an
 * option toggles it without closing the menu, so several assignees can be
 * picked in one pass; deselecting everything leaves the field unassigned.
 * Keyboard: arrows move the highlight, Enter/Space toggles, Escape closes.
 * Styling lives in Base.astro (`.select`, `.select-button`, `.select-menu`,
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
}: Props) {
	const [open, setOpen] = useState(false);
	const [highlight, setHighlight] = useState(0);
	const [menuPos, setMenuPos] = useState<MenuPos | null>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const baseId = useId();
	const pointerStart = useRef<{ x: number; y: number } | null>(null);
	const dragged = useRef(false);

	// Selected options in the caller's order (for assignees: the position order
	// the API returns), not the options list's order.
	const selectedOptions = values.flatMap((v) => {
		const opt = options.find((o) => o.value === v);
		return opt ? [opt] : [];
	});
	const label =
		selectedOptions.length === 0
			? (placeholder ?? "Unassigned")
			: selectedOptions.length === 1
				? selectedOptions[0].label
				: `${selectedOptions[0].label} +${selectedOptions.length - 1}`;
	const fullLabel = selectedOptions.map((o) => o.label).join(", ");

	const close = useCallback(() => setOpen(false), []);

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
		setOpen(true);
	}

	function toggle(index: number) {
		const opt = options[index];
		if (!opt || disabled) return;
		onChange(
			values.includes(opt.value) ? values.filter((v) => v !== opt.value) : [...values, opt.value]
		);
	}

	// Clamp the highlight when `options` shrinks while the menu is open.
	useEffect(() => {
		if (highlight > options.length - 1) setHighlight(Math.max(0, options.length - 1));
	}, [options.length, highlight]);

	const menuRef = useRef<HTMLUListElement | null>(null);
	useCloseOnOutside(open, close, reposition, rootRef, menuRef);
	// menuPos === null ⇔ mobile sheet mode (see reposition above).
	const sheet = open && menuPos === null;
	useBodyScrollLock(sheet);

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
			ArrowDown: () => {
				e.preventDefault();
				setHighlight((h) => Math.min(h + 1, options.length - 1));
			},
			ArrowUp: () => {
				e.preventDefault();
				setHighlight((h) => Math.max(h - 1, 0));
			},
			Home: () => {
				e.preventDefault();
				setHighlight(0);
			},
			End: () => {
				e.preventDefault();
				setHighlight(options.length - 1);
			},
			Enter: () => {
				e.preventDefault();
				toggle(highlight);
			},
			" ": () => {
				e.preventDefault();
				toggle(highlight);
			},
			Escape: () => {
				e.preventDefault();
				close();
			},
			Tab: () => close(),
		};
		handlers[e.key]?.();
	}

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
				aria-controls={`${baseId}-menu`}
				aria-activedescendant={open ? `${baseId}-opt-${highlight}` : undefined}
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
			{open &&
				(() => {
					const menu = (
						<ul
							ref={menuRef as Ref<HTMLUListElement>}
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
							onScroll={() => {
								if (pointerStart.current) dragged.current = true;
							}}
							id={`${baseId}-menu`}
							class="select-menu"
							role="listbox"
							aria-label={ariaLabel}
							aria-multiselectable="true"
							style={
								menuPos
									? {
											position: "fixed",
											top: `${menuPos.top}px`,
											left: `${menuPos.left}px`,
											minWidth: `${menuPos.width}px`,
											maxHeight: `${menuPos.maxHeight}px`,
										}
									: undefined
							}
						>
							{options.map((opt, i) => {
								const selected = values.includes(opt.value);
								return (
									<li
										key={opt.value}
										id={`${baseId}-opt-${i}`}
										role="option"
										aria-selected={selected}
										data-selected={selected || undefined}
										class={i === highlight ? "select-option highlighted" : "select-option"}
										onMouseEnter={() => setHighlight(i)}
										onClick={() => {
											if (dragged.current) {
												dragged.current = false;
												return;
											}
											toggle(i);
										}}
									>
										<span class="select-option-check" aria-hidden="true">
											{selected ? <CheckIcon className="h-4 w-4" /> : null}
										</span>
										<span class="grow">{opt.label}</span>
									</li>
								);
							})}
						</ul>
					);
					// PROJ-848: the mobile sheet renders on <body>, so a transformed or
					// overflow-clipping ancestor can't re-anchor it, clip it, or steal
					// its touch scroll.
					return sheet ? <Portal into={document.body} vnode={menu} /> : menu;
				})()}
		</div>
	);
}
