import { fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { useState } from "preact/hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n/client";
import { resetLocalesForTests } from "../../i18n/locales";
import { resetI18nForTests } from "../../i18n/runtime";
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

describe("TagPicker — names match case-insensitively (PROJ-1165 review)", () => {
	it("shows a tag selected under another case as checked, and deselecting removes it", () => {
		const onChange = renderPicker(["bug"], [{ name: "BUG", color: "#e5484d" }]);
		fireEvent.click(screen.getByRole("combobox", { name: "Tags" }));
		const options = screen.getAllByRole("option");
		expect(options.map((o) => o.textContent)).toEqual(["BUG"]);
		expect(options[0].getAttribute("aria-selected")).toBe("true");
		fireEvent.click(options[0]);
		expect(onChange).toHaveBeenCalledWith([]);
	});

	it("a name typed before the tags loaded takes the project's spelling once they do", () => {
		const onChange = renderPicker(["Bug", "ui"]);
		const chips = within(screen.getByRole("list", { name: "Selected tags" })).getAllByRole(
			"listitem"
		);
		expect(chips.map((c) => c.textContent)).toEqual(["bug", "ui"]);
		fireEvent.click(screen.getByRole("button", { name: "Remove tag ui" }));
		expect(onChange).toHaveBeenCalledWith(["bug"]);
	});
});

describe("TagPicker — the API's limits (PROJ-1165 review)", () => {
	it("offers no Create for a name over 50 characters and says why", () => {
		renderPicker([]);
		openAndFilter("x".repeat(51));
		expect(screen.queryByRole("option", { name: /^Create/ })).toBeNull();
		expect(screen.getByRole("status").textContent).toContain("at most 50 characters");
		fireEvent.input(screen.getByRole("combobox", { name: "Filter tags" }), {
			target: { value: "x".repeat(50) },
		});
		expect(screen.getByRole("option", { name: `Create "${"x".repeat(50)}"` })).toBeTruthy();
	});

	it("stops adding at 20 tags with a hint, but still lets one be removed", () => {
		const twenty = Array.from({ length: 20 }, (_, i) => `t${i}`);
		const onChange = renderPicker(twenty);
		openAndFilter("bug");
		expect(screen.getByRole("status").textContent).toContain("at most 20 tags");
		fireEvent.click(screen.getByRole("option", { name: "bug" }));
		fireEvent.input(screen.getByRole("combobox", { name: "Filter tags" }), {
			target: { value: "brand-new" },
		});
		fireEvent.click(screen.getByRole("option", { name: 'Create "brand-new"' }));
		expect(onChange).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Remove tag t0" }));
		expect(onChange).toHaveBeenCalledWith(twenty.slice(1));
	});
});

describe("TagPicker — the API's name rules (PROJ-1165 review)", () => {
	const UMLAUT = [{ name: "Ärger", color: "#e5484d" }];

	it("folds only A-Z, so a selected ärger stays apart from the project's Ärger", () => {
		const onChange = renderPicker(["ärger"], UMLAUT);
		const chips = within(screen.getByRole("list", { name: "Selected tags" })).getAllByRole(
			"listitem"
		);
		expect(chips.map((c) => c.textContent)).toEqual(["ärger"]);
		fireEvent.click(screen.getByRole("combobox", { name: "Tags" }));
		const known = screen.getByRole("option", { name: "Ärger" });
		expect(known.getAttribute("aria-selected")).toBe("false");
		fireEvent.click(known);
		expect(onChange).toHaveBeenCalledWith(["ärger", "Ärger"]);
	});

	it("offers to create ärger when only Ärger exists", () => {
		renderPicker([], UMLAUT);
		openAndFilter("ärger");
		expect(screen.getByRole("option", { name: 'Create "ärger"' })).toBeTruthy();
	});

	it("trims the name to create as the server does: spaces, tabs and line breaks only", () => {
		const onChange = renderPicker([]);
		openAndFilter(" \tperf\u00a0\n");
		fireEvent.click(screen.getByRole("option", { name: /^Create/ }));
		expect(onChange).toHaveBeenCalledWith(["perf\u00a0"]);
	});
});

describe("TagPicker — tag search keeps the API's ASCII folding in every locale", () => {
	const PAIRS = [
		["API", "api"],
		["UI", "ui"],
		["CI", "ci"],
	] as const;

	afterEach(() => {
		localStorage.clear();
		resetLocalesForTests();
		resetI18nForTests();
	});

	it.each(["en", "tr"] as const)(
		"offers the known spelling once and selects it for equivalent casing in %s",
		async (locale) => {
			localStorage.clear();
			resetLocalesForTests();
			resetI18nForTests();
			expect(await setLocale(locale)).toBe(true);

			for (const [known, typed] of PAIRS) {
				const onChange = vi.fn();
				const { unmount } = render(
					<TagPicker
						ariaLabel="Tags"
						values={[]}
						knownTags={[{ name: known, color: "#0090ff" }]}
						onChange={onChange}
					/>
				);
				fireEvent.click(screen.getByRole("combobox", { name: "Tags" }));
				const filter = screen
					.getAllByRole("combobox")
					.find((element) => element.tagName === "INPUT") as HTMLInputElement;
				expect(filter).toBeTruthy();
				fireEvent.input(filter, { target: { value: typed } });

				const options = screen.getAllByRole("option");
				expect(options.map((option) => option.textContent)).toEqual([known]);
				expect(screen.queryByRole("option", { name: /Create|oluştur/i })).toBeNull();
				fireEvent.click(options[0]);
				expect(onChange).toHaveBeenCalledWith([known]);
				unmount();
			}
		}
	);
});
