import { fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { useState } from "preact/hooks";
import { describe, expect, it, vi } from "vitest";
import TagPicker from "./TagPicker";

const TAGS = [
	{ name: "bug", color: "#e5484d" },
	{ name: "ui", color: "#0090ff" },
];

function renderPicker(values: string[], knownTags = TAGS) {
	const onChange = vi.fn();
	render(<TagPicker ariaLabel="Tags" values={values} knownTags={knownTags} onChange={onChange} />);
	return onChange;
}

function openAndFilter(text: string) {
	fireEvent.click(screen.getByRole("combobox", { name: "Tags" }));
	fireEvent.input(screen.getByRole("combobox", { name: "Filter tags" }), {
		target: { value: text },
	});
}

describe("TagPicker (PROJ-1165)", () => {
	it("shows each selected tag as a chip in its colour with its own remove button", () => {
		const onChange = renderPicker(["bug", "ui"]);
		const chips = within(screen.getByRole("list", { name: "Selected tags" })).getAllByRole(
			"listitem"
		);
		expect(chips.map((c) => c.textContent)).toEqual(["bug", "ui"]);
		expect(chips[0].getAttribute("style")).toContain("border-color: rgb(229, 72, 77)");
		fireEvent.click(screen.getByRole("button", { name: "Remove tag bug" }));
		expect(onChange).toHaveBeenCalledWith(["ui"]);
	});

	it("says Add tags with nothing selected and Edit tags otherwise", () => {
		renderPicker([]);
		expect(screen.getByRole("combobox", { name: "Tags" }).textContent).toContain("Add tags");
		expect(screen.queryByRole("list", { name: "Selected tags" })).toBeNull();
	});

	it("adds an existing tag picked from the menu", () => {
		const onChange = renderPicker(["bug"]);
		openAndFilter("u");
		fireEvent.click(screen.getByRole("option", { name: "ui" }));
		expect(onChange).toHaveBeenCalledWith(["bug", "ui"]);
	});

	it("creates a tag the project doesn't have yet", () => {
		const onChange = renderPicker(["bug"]);
		openAndFilter("needs-design");
		fireEvent.click(screen.getByRole("option", { name: 'Create "needs-design"' }));
		expect(onChange).toHaveBeenCalledWith(["bug", "needs-design"]);
	});

	it("matches an existing tag regardless of case instead of offering a duplicate", () => {
		renderPicker([]);
		openAndFilter("BUG");
		expect(screen.queryByRole("option", { name: /^Create/ })).toBeNull();
		expect(screen.getByRole("option", { name: "bug" })).toBeTruthy();
	});

	it("keeps a selected tag that isn't in the known list selectable, so it can be removed", () => {
		const onChange = renderPicker(["fresh"]);
		fireEvent.click(screen.getByRole("combobox", { name: "Tags" }));
		const option = screen.getByRole("option", { name: "fresh" });
		expect(option.getAttribute("aria-selected")).toBe("true");
		fireEvent.click(option);
		expect(onChange).toHaveBeenCalledWith([]);
	});
});

describe("TagPicker — focus after removing a chip (PROJ-1165)", () => {
	function Harness() {
		const [values, setValues] = useState(["bug", "ui"]);
		return <TagPicker ariaLabel="Tags" values={values} knownTags={TAGS} onChange={setValues} />;
	}

	it("moves focus to the next remove button, then to the picker when none are left", async () => {
		render(<Harness />);
		fireEvent.click(screen.getByRole("button", { name: "Remove tag bug" }));
		await waitFor(() =>
			expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove tag ui" }))
		);
		fireEvent.click(screen.getByRole("button", { name: "Remove tag ui" }));
		await waitFor(() =>
			expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Tags" }))
		);
	});
});
