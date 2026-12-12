// Select island — canonical interaction test.
//
// Select renders no network, so this is the simplest pattern: render with props,
// drive it with fireEvent, assert on rendered text and the onChange spy.
// Cleanup + global restore happen in src/test/setup.ts.
import { fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import Select, { computeMenuPosition, type SelectOption } from "./Select";

const OPTIONS: SelectOption[] = [
	{ value: "open", label: "Open" },
	{ value: "done", label: "Done" },
];

/** jsdom has no layout: every rect is 0×0 unless stubbed. */
function stubRect(el: Element, top: number, height = 24) {
	(el as HTMLElement).getBoundingClientRect = () =>
		({
			top,
			bottom: top + height,
			left: 10,
			right: 110,
			width: 100,
			height,
			x: 10,
			y: top,
			toJSON: () => ({}),
		}) as DOMRect;
}

function rectAt(top: number, height = 24): DOMRect {
	return {
		top,
		bottom: top + height,
		left: 10,
		right: 110,
		width: 100,
		height,
		x: 10,
		y: top,
		toJSON: () => ({}),
	} as DOMRect;
}

describe("Select", () => {
	it("is full-width-on-phones by default; `compact` opts out (stays chip-sized)", () => {
		const { container, rerender } = render(
			<Select value="open" options={OPTIONS} onChange={() => {}} ariaLabel="Status" />
		);
		expect(container.querySelector(".select")?.classList.contains("select--compact")).toBe(false);
		rerender(
			<Select value="open" options={OPTIONS} onChange={() => {}} ariaLabel="Status" compact />
		);
		expect(container.querySelector(".select")?.classList.contains("select--compact")).toBe(true);
	});

	it("renders the placeholder (raw value) when no option matches", () => {
		render(<Select value="" options={OPTIONS} onChange={() => {}} ariaLabel="Status" />);
		// No option has value "", so the trigger falls back to the raw value ("").
		const button = screen.getByRole("combobox", { name: "Status" });
		// The caret is a Heroicons chevron now, not a text glyph.
		expect(button.querySelector(".select-caret svg")).not.toBeNull();
	});

	it("renders the selected option's label when value matches", () => {
		render(<Select value="done" options={OPTIONS} onChange={() => {}} ariaLabel="Status" />);
		expect(screen.getByText("Done")).toBeTruthy();
	});

	it("calls onChange with the option value when an option is clicked", () => {
		const onChange = vi.fn();
		render(<Select value="open" options={OPTIONS} onChange={onChange} ariaLabel="Status" />);
		// Open the menu, then click the "Done" option.
		fireEvent.click(screen.getByRole("combobox", { name: "Status" }));
		fireEvent.click(screen.getByRole("option", { name: "Done" }));
		expect(onChange).toHaveBeenCalledWith("done");
	});

	it("renders a disabled trigger when disabled", () => {
		render(
			<Select value="open" options={OPTIONS} onChange={() => {}} ariaLabel="Status" disabled />
		);
		const button = screen.getByRole("combobox", { name: "Status" });
		// The native `disabled` attribute is what blocks pointer interaction in the
		// browser; keyboard handling also early-returns on `disabled`.
		expect((button as HTMLButtonElement).disabled).toBe(true);
	});

	it("shows the placeholder when value matches no option", () => {
		render(
			<Select
				value=""
				options={OPTIONS}
				onChange={() => {}}
				ariaLabel="Status"
				placeholder="Pick one"
			/>
		);
		expect(screen.getByRole("combobox", { name: "Status" }).textContent).toContain("Pick one");
	});
});

// PROJ-565: SavedViewsControl needs a per-item trailing action (delete a saved view)
// without regressing plain value-driven usages elsewhere (priority/status pickers etc.).
describe("Select — per-item action (PROJ-565)", () => {
	const OPTIONS_WITH_ACTION: SelectOption[] = [
		{
			value: "a",
			label: "Alpha",
			action: { ariaLabel: "Delete Alpha", onClick: vi.fn() },
		},
		{ value: "b", label: "Beta" },
	];

	it("renders a trailing action button only for options that declare one", () => {
		render(
			<Select value="a" options={OPTIONS_WITH_ACTION} onChange={() => {}} ariaLabel="Views" />
		);
		fireEvent.click(screen.getByRole("combobox", { name: "Views" }));

		expect(screen.getByRole("button", { name: "Delete Alpha" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: /Delete Beta/ })).toBeNull();
	});

	it("clicking the action fires its onClick without selecting the option", () => {
		const onAction = vi.fn();
		const onChange = vi.fn();
		const options: SelectOption[] = [
			{ value: "a", label: "Alpha", action: { ariaLabel: "Delete Alpha", onClick: onAction } },
		];
		render(<Select value="a" options={options} onChange={onChange} ariaLabel="Views" />);
		fireEvent.click(screen.getByRole("combobox", { name: "Views" }));
		fireEvent.click(screen.getByRole("button", { name: "Delete Alpha" }));

		expect(onAction).toHaveBeenCalledTimes(1);
		expect(onChange).not.toHaveBeenCalled();
	});

	it("clicking the option row itself still selects it", () => {
		const onChange = vi.fn();
		render(
			<Select value="a" options={OPTIONS_WITH_ACTION} onChange={onChange} ariaLabel="Views" />
		);
		fireEvent.click(screen.getByRole("combobox", { name: "Views" }));
		fireEvent.click(screen.getByRole("option", { name: "Beta" }));

		expect(onChange).toHaveBeenCalledWith("b");
	});

	it("gives an option with an action a name that is just its label, not the action's too", () => {
		render(
			<Select value="a" options={OPTIONS_WITH_ACTION} onChange={() => {}} ariaLabel="Views" />
		);
		fireEvent.click(screen.getByRole("combobox", { name: "Views" }));

		// Without an explicit aria-label, the nested "Delete Alpha" button's own
		// accessible name would fold into the option's, per the accname spec.
		expect(screen.getByRole("option", { name: "Alpha" })).toBeTruthy();
	});

	it("still marks the selected option (checkmark) when it also has an action", () => {
		render(
			<Select value="a" options={OPTIONS_WITH_ACTION} onChange={() => {}} ariaLabel="Views" />
		);
		fireEvent.click(screen.getByRole("combobox", { name: "Views" }));

		expect(screen.getByRole("option", { name: "Alpha" }).getAttribute("data-selected")).toBe(
			"true"
		);
		expect(screen.getByRole("option", { name: "Beta" }).getAttribute("data-selected")).toBeNull();
		// Exactly one Heroicons check, in the left slot — the old CSS ::after
		// check plus an inline check rendered two (Dec 2026, DFCC-1). The
		// action button's own X is outside the check slot, so it is not counted.
		expect(
			screen.getByRole("option", { name: "Alpha" }).querySelectorAll(".select-option-check svg")
		).toHaveLength(1);
		expect(
			screen.getByRole("option", { name: "Beta" }).querySelectorAll(".select-option-check svg")
		).toHaveLength(0);
	});

	it("runs the highlighted option's action on Backspace/Delete, keyboard-only", () => {
		const onAction = vi.fn();
		const options: SelectOption[] = [
			{ value: "a", label: "Alpha", action: { ariaLabel: "Delete Alpha", onClick: onAction } },
		];
		render(<Select value="a" options={options} onChange={() => {}} ariaLabel="Views" />);
		const trigger = screen.getByRole("combobox", { name: "Views" });
		fireEvent.click(trigger);

		fireEvent.keyDown(trigger, { key: "Backspace" });
		expect(onAction).toHaveBeenCalledTimes(1);

		fireEvent.keyDown(trigger, { key: "Delete" });
		expect(onAction).toHaveBeenCalledTimes(2);
	});

	it("targets the highlighted option, not just the first one", () => {
		const onA = vi.fn();
		const onB = vi.fn();
		const options: SelectOption[] = [
			{ value: "a", label: "Alpha", action: { ariaLabel: "Delete Alpha", onClick: onA } },
			{ value: "b", label: "Beta", action: { ariaLabel: "Delete Beta", onClick: onB } },
		];
		render(<Select value="a" options={options} onChange={() => {}} ariaLabel="Views" />);
		const trigger = screen.getByRole("combobox", { name: "Views" });
		fireEvent.click(trigger);

		fireEvent.keyDown(trigger, { key: "ArrowDown" });
		fireEvent.keyDown(trigger, { key: "Backspace" });

		expect(onA).not.toHaveBeenCalled();
		expect(onB).toHaveBeenCalledTimes(1);
	});

	it("does not swallow Backspace/Delete on plain options with no action", () => {
		const onChange = vi.fn();
		render(<Select value="open" options={OPTIONS} onChange={onChange} ariaLabel="Status" />);
		const trigger = screen.getByRole("combobox", { name: "Status" });
		fireEvent.click(trigger);

		const event = new KeyboardEvent("keydown", {
			key: "Backspace",
			bubbles: true,
			cancelable: true,
		});
		fireEvent(trigger, event);

		expect(event.defaultPrevented).toBe(false);
	});

	it("clamps highlight when the highlighted option's action removes it from the list", () => {
		const options: SelectOption[] = [
			{ value: "a", label: "Alpha" },
			{ value: "b", label: "Beta" },
			{
				value: "c",
				label: "Gamma",
				action: { ariaLabel: "Delete Gamma", onClick: () => {} },
			},
		];
		const { rerender } = render(
			<Select value="a" options={options} onChange={() => {}} ariaLabel="Views" />
		);
		const trigger = screen.getByRole("combobox", { name: "Views" });
		fireEvent.click(trigger);
		fireEvent.keyDown(trigger, { key: "End" });
		expect(trigger.getAttribute("aria-activedescendant")).toMatch(/-opt-2$/);

		// Simulate the action removing "Gamma" from the list, as a real delete would.
		rerender(
			<Select value="a" options={options.slice(0, 2)} onChange={() => {}} ariaLabel="Views" />
		);

		const after = trigger.getAttribute("aria-activedescendant");
		expect(after).toMatch(/-opt-1$/);
		// The regression: aria-activedescendant pointing at a removed <li> id,
		// stranding a screen-reader user. Confirm the id it points to still exists.
		expect(after && document.getElementById(after)).toBeTruthy();
	});
});

// CD-294: the real iOS failure mode. Safari fires `resize` when the on-screen
// keyboard opens and when its own chrome collapses/expands during a scroll, and
// the old handler closed the menu on ANY resize or ancestor scroll — so a
// dropdown vanished the moment it was tapped. These encode "reposition, don't
// close" while keeping genuine dismissals intact.
describe("Select — menu survives viewport churn (CD-294)", () => {
	const originalHeight = window.innerHeight;
	const originalWidth = window.innerWidth;

	afterEach(() => {
		window.innerHeight = originalHeight;
		window.innerWidth = originalWidth;
	});

	function openAt(top: number) {
		const view = render(
			<Select value="open" options={OPTIONS} onChange={() => {}} ariaLabel="Status" />
		);
		const button = screen.getByRole("combobox", { name: "Status" });
		stubRect(button, top);
		fireEvent.click(button);
		return { ...view, button };
	}

	it("repositions (not closes) when an ancestor scrolls", () => {
		const { container, button } = openAt(100);
		const menu = screen.getByRole("listbox", { name: "Status" });
		expect(menu.style.top).toBe("128px");

		stubRect(button, 300);
		// `container` wraps the Select root, so this is an *ancestor* scroll.
		fireEvent.scroll(container);

		const after = screen.getByRole("listbox", { name: "Status" });
		expect(after).toBeTruthy();
		expect(after.style.top).toBe("328px");
	});

	it("repositions (not closes) on a height-only resize, flipping above when below runs out", () => {
		openAt(300);
		expect(screen.getByRole("listbox", { name: "Status" }).style.top).toBe("328px");

		// Keyboard opens: height shrinks, width is untouched.
		window.innerHeight = 400;
		fireEvent.resize(window);

		const after = screen.getByRole("listbox", { name: "Status" });
		expect(after).toBeTruthy();
		// Only 64px below the trigger, so it flips above it: 300 - 4 - 256.
		expect(after.style.top).toBe("40px");
		expect(after.style.maxHeight).toBe("256px");
	});

	it("closes on a width-changing resize (orientation change)", () => {
		openAt(100);
		expect(screen.queryByRole("listbox", { name: "Status" })).toBeTruthy();

		window.innerWidth = 375;
		fireEvent.resize(window);

		expect(screen.queryByRole("listbox", { name: "Status" })).toBeNull();
	});

	// jsdom implements no PointerEvent, and `fireEvent.pointerDown` silently
	// dispatches nothing as a result — hand-roll a bubbling Event instead.
	function pointerDown(target: Element) {
		fireEvent(target, new Event("pointerdown", { bubbles: true }));
	}

	it("closes on an outside pointerdown", () => {
		openAt(100);
		expect(screen.queryByRole("listbox", { name: "Status" })).toBeTruthy();

		pointerDown(document.body);

		expect(screen.queryByRole("listbox", { name: "Status" })).toBeNull();
	});

	it("stays open when the pointerdown lands inside the menu itself", () => {
		openAt(100);
		pointerDown(screen.getByRole("option", { name: "Done" }));
		expect(screen.queryByRole("listbox", { name: "Status" })).toBeTruthy();
	});
});

describe("computeMenuPosition (CD-294)", () => {
	const originalHeight = window.innerHeight;
	afterEach(() => {
		window.innerHeight = originalHeight;
	});

	it("opens below and clamps maxHeight to the space available", () => {
		window.innerHeight = 400;
		// 400 - 224 - 4 - 8 = 164px below.
		expect(computeMenuPosition(rectAt(200))).toEqual({
			top: 228,
			left: 10,
			width: 100,
			maxHeight: 164,
		});
	});

	it("never exceeds the menu's 16rem CSS ceiling when there is ample room", () => {
		window.innerHeight = 2000;
		expect(computeMenuPosition(rectAt(100)).maxHeight).toBe(256);
	});

	it("prefers the visual viewport height over innerHeight when available", () => {
		window.innerHeight = 800;
		Object.defineProperty(window, "visualViewport", {
			value: { height: 300 },
			configurable: true,
		});
		try {
			// 300 - 224 - 12 = 64px below (< the 80px floor), 188px above → flips.
			expect(computeMenuPosition(rectAt(200)).top).toBeLessThan(200);
		} finally {
			Object.defineProperty(window, "visualViewport", {
				value: undefined,
				configurable: true,
			});
		}
	});
});

// PROJ-848: on phones the option list is a bottom sheet that must scroll by touch.
describe("mobile sheet (PROJ-848)", () => {
	const MANY: SelectOption[] = Array.from({ length: 30 }, (_, i) => ({
		value: `v${i}`,
		label: `Option ${i}`,
	}));

	function mockMobile() {
		vi.stubGlobal(
			"matchMedia",
			vi.fn().mockImplementation((q: string) => ({
				matches: true,
				media: q,
				addEventListener: () => {},
				removeEventListener: () => {},
			}))
		);
	}
	afterEach(() => {
		vi.unstubAllGlobals();
		document.body.style.overflow = "";
	});

	function open(onChange = vi.fn()) {
		mockMobile();
		const { container } = render(
			<Select value="v0" options={MANY} onChange={onChange} ariaLabel="Pick" />
		);
		fireEvent.click(screen.getByRole("combobox"));
		return { container, onChange, list: screen.getByRole("listbox") };
	}

	it("renders the sheet on <body>, outside any clipping/transformed ancestor", () => {
		const { container, list } = open();
		expect(container.contains(list)).toBe(false);
		expect(list.parentElement).toBe(document.body);
	});

	it("locks page scroll while open and restores it on close", () => {
		open();
		expect(document.body.style.overflow).toBe("hidden");
		fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
		expect(document.body.style.overflow).toBe("");
	});

	it("a drag across options scrolls — it never selects", () => {
		const { list, onChange } = open();
		const last = screen.getByRole("option", { name: "Option 29" });
		fireEvent.pointerDown(list, { clientX: 10, clientY: 300 });
		fireEvent.pointerMove(list, { clientX: 10, clientY: 200 });
		fireEvent.click(last);
		expect(onChange).not.toHaveBeenCalled();
		expect(screen.getByRole("listbox")).toBeTruthy();
	});

	it("a tap without movement selects, including the last option", () => {
		const { list, onChange } = open();
		fireEvent.pointerDown(list, { clientX: 10, clientY: 300 });
		fireEvent.click(screen.getByRole("option", { name: "Option 29" }));
		expect(onChange).toHaveBeenCalledWith("v29");
	});

	it("tapping inside the portaled sheet doesn't count as an outside tap", () => {
		const { list } = open();
		fireEvent.pointerDown(list);
		expect(screen.queryByRole("listbox")).toBeTruthy();
	});
});
