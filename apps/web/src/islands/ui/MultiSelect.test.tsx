// MultiSelect island — canonical interaction test.
//
// Same pattern as Select.test.tsx: render with props, drive it with fireEvent,
// assert on rendered text and the onChange spy. Cleanup + global restore happen
// in src/test/setup.ts.
import { fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n/client";
import { resetLocalesForTests } from "../../i18n/locales";
import { resetI18nForTests } from "../../i18n/runtime";
import { localeLower } from "../../utils/locale-text";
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

describe("MultiSelect — searchable (PROJ-1165)", () => {
	function renderSearchable(props: Partial<Parameters<typeof MultiSelect>[0]> = {}) {
		const onChange = vi.fn();
		const onCreate = vi.fn();
		const utils = render(
			<MultiSelect
				values={[]}
				options={OPTIONS}
				onChange={onChange}
				onCreate={onCreate}
				ariaLabel="Assignees"
				searchable
				{...props}
			/>
		);
		openMenu();
		const filter = screen.getByRole("combobox", { name: "Filter assignees" });
		return { ...utils, onChange, onCreate, filter };
	}

	it("moves focus into the filter box and narrows the options as you type", () => {
		const { filter } = renderSearchable({ onCreate: undefined });
		expect(document.activeElement).toBe(filter);
		fireEvent.input(filter, { target: { value: "be" } });
		expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Ben"]);
	});

	it("offers Create for text with no exact match and passes the trimmed text", () => {
		const { filter, onCreate } = renderSearchable();
		fireEvent.input(filter, { target: { value: "  Dee " } });
		fireEvent.click(screen.getByRole("option", { name: 'Create "Dee"' }));
		expect(onCreate).toHaveBeenCalledWith("Dee");
		expect((filter as HTMLInputElement).value).toBe("");
	});

	it("offers no Create row when an option matches exactly, ignoring case", () => {
		const { filter } = renderSearchable();
		fireEvent.input(filter, { target: { value: "ben" } });
		expect(screen.queryByRole("option", { name: /^Create/ })).toBeNull();
	});

	it("offers no Create row without onCreate", () => {
		const { filter } = renderSearchable({ onCreate: undefined });
		fireEvent.input(filter, { target: { value: "Dee" } });
		expect(screen.queryByRole("option", { name: /^Create/ })).toBeNull();
		expect(screen.getByText("No matches")).toBeTruthy();
	});

	it("Enter toggles the highlighted option without submitting an enclosing form", () => {
		const onSubmit = vi.fn((e: Event) => e.preventDefault());
		const onChange = vi.fn();
		render(
			<form onSubmit={onSubmit}>
				<MultiSelect
					values={[]}
					options={OPTIONS}
					onChange={onChange}
					ariaLabel="Assignees"
					searchable
				/>
			</form>
		);
		openMenu();
		const filter = screen.getByRole("combobox", { name: "Filter assignees" });
		fireEvent.keyDown(filter, { key: "ArrowDown" });
		const enter = fireEvent.keyDown(filter, { key: "Enter" });
		expect(onChange).toHaveBeenCalledWith(["b"]);
		expect(enter).toBe(false);
		expect(onSubmit).not.toHaveBeenCalled();
		expect(filter.getAttribute("aria-activedescendant")).toBe(
			screen.getByRole("option", { name: "Ben" }).id
		);
	});

	it("Escape closes the menu, marks the event handled and refocuses the trigger", () => {
		const { filter } = renderSearchable();
		const notCancelled = fireEvent.keyDown(filter, { key: "Escape" });
		expect(notCancelled).toBe(false);
		expect(screen.queryByRole("listbox")).toBeNull();
		expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Assignees" }));
	});

	it("shows a fixed trigger label and renders options through renderOption", () => {
		renderSearchable({
			values: ["a"],
			triggerLabel: "Edit tags",
			renderOption: (o) => <em data-testid="chip">{o.label}</em>,
		});
		expect(screen.getByRole("combobox", { name: "Assignees" }).textContent).toContain("Edit tags");
		expect(screen.getAllByTestId("chip")).toHaveLength(3);
	});
});

describe("MultiSelect — searchable menu placement (PROJ-1165)", () => {
	function renderAndOpen() {
		render(
			<MultiSelect values={[]} options={OPTIONS} onChange={() => {}} ariaLabel="Tags" searchable />
		);
		const trigger = screen.getByRole("combobox", { name: "Tags" });
		trigger.getBoundingClientRect = () =>
			({ top: 100, bottom: 136, left: 980, right: 1080, width: 100, height: 36 }) as DOMRect;
		fireEvent.click(trigger);
		return screen.getByRole("combobox", { name: "Filter tags" }).closest(".select-menu");
	}

	it("keeps a desktop menu wider than its trigger inside the viewport, with no Done button", () => {
		vi.stubGlobal("innerWidth", 1024);
		const menu = renderAndOpen() as HTMLElement;
		expect(menu.style.width).toBe("256px");
		expect(menu.style.left).toBe(`${1024 - 256 - 8}px`);
		expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
	});

	it("is a sheet with a Done button on phones that closes it", () => {
		vi.stubGlobal(
			"matchMedia",
			vi.fn().mockImplementation((q: string) => ({
				matches: true,
				media: q,
				addEventListener: () => {},
				removeEventListener: () => {},
			}))
		);
		const menu = renderAndOpen() as HTMLElement;
		expect(menu.style.left).toBe("");
		expect(menu.parentElement).toBe(document.body);
		fireEvent.click(screen.getByRole("button", { name: "Done" }));
		expect(screen.queryByRole("listbox")).toBeNull();
		expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Tags" }));
	});
});

describe("MultiSelect — search folding", () => {
	afterEach(() => {
		localStorage.clear();
		resetLocalesForTests();
		resetI18nForTests();
	});

	it("keeps Turkish casing when matching person names", async () => {
		localStorage.clear();
		resetLocalesForTests();
		resetI18nForTests();
		expect(await setLocale("tr")).toBe(true);

		render(
			<MultiSelect
				values={[]}
				options={[
					{ value: "ipek", label: "İPEK" },
					{ value: "ayse", label: "AYŞE" },
				]}
				onChange={() => {}}
				ariaLabel="Assignees"
				searchable
				foldName={localeLower}
			/>
		);
		fireEvent.click(screen.getByRole("combobox", { name: "Assignees" }));
		const filter = screen
			.getAllByRole("combobox")
			.find((element) => element.tagName === "INPUT") as HTMLInputElement;
		expect(filter).toBeTruthy();

		fireEvent.input(filter, { target: { value: "ipek" } });
		expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["İPEK"]);
		fireEvent.input(filter, { target: { value: "ayşe" } });
		expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["AYŞE"]);
	});

	it("uses plain lower case by default so stored labels stay searchable", async () => {
		localStorage.clear();
		resetLocalesForTests();
		resetI18nForTests();
		expect(await setLocale("tr")).toBe(true);

		render(
			<MultiSelect
				values={[]}
				options={[
					{ value: "todo", label: "Todo" },
					{ value: "in_progress", label: "In Progress" },
				]}
				onChange={() => {}}
				ariaLabel="Status"
				searchable
			/>
		);
		fireEvent.click(screen.getByRole("combobox", { name: "Status" }));
		const filter = screen
			.getAllByRole("combobox")
			.find((element) => element.tagName === "INPUT") as HTMLInputElement;
		fireEvent.input(filter, { target: { value: "in" } });

		expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
			"In Progress",
		]);
	});
});
