// MultiSelect island — canonical interaction test.
//
// Same pattern as Select.test.tsx: render with props, drive it with fireEvent,
// assert on rendered text and the onChange spy. Cleanup + global restore happen
// in src/test/setup.ts.
import { fireEvent, render, screen } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import MultiSelect from "./MultiSelect";
import type { SelectOption } from "./Select";

const OPTIONS: SelectOption[] = [
	{ value: "a", label: "Ana" },
	{ value: "b", label: "Ben" },
	{ value: "c", label: "Cid" },
];

function openMenu() {
	fireEvent.click(screen.getByRole("combobox", { name: "Assignees" }));
}

describe("MultiSelect", () => {
	it("shows the placeholder when nothing is selected", () => {
		render(<MultiSelect values={[]} options={OPTIONS} onChange={() => {}} ariaLabel="Assignees" />);
		expect(screen.getByRole("combobox", { name: "Assignees" }).textContent).toContain("Unassigned");
	});

	it("shows one selected label, and first +N for several", () => {
		const { rerender } = render(
			<MultiSelect values={["b"]} options={OPTIONS} onChange={() => {}} ariaLabel="Assignees" />
		);
		expect(screen.getByRole("combobox", { name: "Assignees" }).textContent).toContain("Ben");
		rerender(
			<MultiSelect
				values={["b", "a", "c"]}
				options={OPTIONS}
				onChange={() => {}}
				ariaLabel="Assignees"
			/>
		);
		expect(screen.getByRole("combobox", { name: "Assignees" }).textContent).toContain("Ben +2");
	});

	it("toggles an option on click without closing the menu", () => {
		const onChange = vi.fn();
		render(
			<MultiSelect values={["a"]} options={OPTIONS} onChange={onChange} ariaLabel="Assignees" />
		);
		openMenu();
		fireEvent.click(screen.getByRole("option", { name: "Ben" }));
		expect(onChange).toHaveBeenCalledWith(["a", "b"]);
		// Still open: a second pick in the same pass works.
		fireEvent.click(screen.getByRole("option", { name: "Cid" }));
		expect(onChange).toHaveBeenCalledWith(["a", "c"]);
	});

	it("removing one selected option keeps the others", () => {
		const onChange = vi.fn();
		render(
			<MultiSelect
				values={["a", "b"]}
				options={OPTIONS}
				onChange={onChange}
				ariaLabel="Assignees"
			/>
		);
		openMenu();
		fireEvent.click(screen.getByRole("option", { name: "Ana" }));
		expect(onChange).toHaveBeenCalledWith(["b"]);
	});

	it("marks selected options with aria-selected and exactly one check icon", () => {
		render(
			<MultiSelect
				values={["a", "b"]}
				options={OPTIONS}
				onChange={() => {}}
				ariaLabel="Assignees"
			/>
		);
		openMenu();
		const ana = screen.getByRole("option", { name: "Ana" });
		expect(ana.getAttribute("aria-selected")).toBe("true");
		// One Heroicons check per selected row, in the left slot: the old text
		// check in the slot plus the CSS ::after check rendered two (Dec 2026,
		// DFCC-1 screenshot).
		expect(ana.querySelectorAll(".select-option-check svg")).toHaveLength(1);
		expect(
			screen.getByRole("option", { name: "Ben" }).querySelectorAll(".select-option-check svg")
		).toHaveLength(1);
		const cid = screen.getByRole("option", { name: "Cid" });
		expect(cid.getAttribute("aria-selected")).toBe("false");
		expect(cid.querySelectorAll(".select-option-check svg")).toHaveLength(0);
	});

	it("toggles the highlighted option with Enter and closes with Escape", () => {
		const onChange = vi.fn();
		render(<MultiSelect values={[]} options={OPTIONS} onChange={onChange} ariaLabel="Assignees" />);
		const trigger = screen.getByRole("combobox", { name: "Assignees" });
		fireEvent.keyDown(trigger, { key: "Enter" });
		expect(screen.getByRole("listbox")).toBeTruthy();
		fireEvent.keyDown(trigger, { key: "ArrowDown" });
		fireEvent.keyDown(trigger, { key: "Enter" });
		expect(onChange).toHaveBeenCalledWith(["b"]);
		fireEvent.keyDown(trigger, { key: "Escape" });
		expect(screen.queryByRole("listbox")).toBeNull();
	});

	it("ignores option clicks when disabled while the menu is open", () => {
		const onChange = vi.fn();
		const { rerender } = render(
			<MultiSelect values={["a"]} options={OPTIONS} onChange={onChange} ariaLabel="Assignees" />
		);
		openMenu();
		rerender(
			<MultiSelect
				values={["a"]}
				options={OPTIONS}
				onChange={onChange}
				ariaLabel="Assignees"
				disabled
			/>
		);
		fireEvent.click(screen.getByRole("option", { name: "Ben" }));
		expect(onChange).not.toHaveBeenCalled();
	});

	it("renders a disabled trigger when disabled", () => {
		render(
			<MultiSelect
				values={[]}
				options={OPTIONS}
				onChange={() => {}}
				ariaLabel="Assignees"
				disabled
			/>
		);
		expect(
			(screen.getByRole("combobox", { name: "Assignees" }) as HTMLButtonElement).disabled
		).toBe(true);
	});

	it("a drag across options never toggles; a plain tap does", () => {
		const onChange = vi.fn();
		render(<MultiSelect values={[]} options={OPTIONS} onChange={onChange} ariaLabel="Assignees" />);
		openMenu();
		const list = screen.getByRole("listbox");
		fireEvent.pointerDown(list, { clientX: 10, clientY: 300 });
		fireEvent.pointerMove(list, { clientX: 10, clientY: 200 });
		fireEvent.click(screen.getByRole("option", { name: /Cid/ }));
		expect(onChange).not.toHaveBeenCalled();
		fireEvent.pointerDown(list, { clientX: 10, clientY: 300 });
		fireEvent.click(screen.getByRole("option", { name: /Cid/ }));
		expect(onChange).toHaveBeenCalledWith(["c"]);
	});
});
