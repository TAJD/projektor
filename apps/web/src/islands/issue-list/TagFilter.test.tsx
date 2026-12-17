import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { useState } from "preact/hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_LABELS } from "../../lib/project-tags";
import { apiFetch } from "../../utils/api-client";
import type { TagsMode } from "../saved-views";
import FiltersPopover from "./FiltersPopover";
import { hasTag, tagFilterOptions, toggleTag } from "./TagFilter";

vi.mock("../../utils/api-client", () => ({ apiFetch: vi.fn() }));

const PROJECT_TAGS = [
	{ id: "t1", name: "bug", color: "#e5484d", usageCount: 3 },
	{ id: "t2", name: "ui", color: "#0090ff", usageCount: 1 },
];

let latest: { tags: string[]; mode: TagsMode } = { tags: [], mode: "all" };

function Harness({
	initialTags = [],
	withTags = true,
}: {
	initialTags?: string[];
	withTags?: boolean;
}) {
	const [filterTags, setFilterTags] = useState<string[]>(initialTags);
	const [filterTagsMode, setFilterTagsMode] = useState<TagsMode>("all");
	const noop = () => {};
	latest = { tags: filterTags, mode: filterTagsMode };
	return (
		<FiltersPopover
			derivedStatuses={[]}
			filterStatuses={[]}
			setFilterStatuses={noop}
			filterPriorities={[]}
			setFilterPriorities={noop}
			filterDateField=""
			setFilterDateField={noop}
			filterDateFrom=""
			setFilterDateFrom={noop}
			filterDateTo=""
			setFilterDateTo={noop}
			isSearchActive={false}
			tagFilter={
				withTags
					? {
							filterTags,
							setFilterTags,
							filterTagsMode,
							setFilterTagsMode,
							filterProject: "PROJ",
							workspaceSlug: "ws",
						}
					: undefined
			}
		/>
	);
}

const tagRequests = () =>
	vi.mocked(apiFetch).mock.calls.filter(([p]) => String(p).includes("/tags"));

describe("tag filter helpers", () => {
	it("toggles by name, ignoring case", () => {
		expect(toggleTag(["Bug"], "bug")).toEqual([]);
		expect(toggleTag(["bug"], "ui")).toEqual(["bug", "ui"]);
	});

	it("folds case only for ASCII, like the server: Ärger and ärger stay distinct", () => {
		expect(hasTag(["Ärger"], "ärger")).toBe(false);
		expect(toggleTag(["Ärger"], "ärger")).toEqual(["Ärger", "ärger"]);
		expect(toggleTag(["Ärger", "ärger"], "ärger")).toEqual(["Ärger"]);
		const both = [
			{ id: "u", name: "Ärger", color: "#e5484d", usageCount: 1 },
			{ id: "l", name: "ärger", color: "#0090ff", usageCount: 1 },
		];
		expect(tagFilterOptions(both, ["ärger"]).map((t) => t.name)).toEqual(["Ärger", "ärger"]);
	});

	it("won't add a tag past the API's 20-tag limit", () => {
		const twenty = Array.from({ length: MAX_LABELS }, (_, i) => `t${i}`);
		expect(toggleTag(twenty, "extra")).toEqual(twenty);
		expect(toggleTag(twenty, "t3")).toHaveLength(MAX_LABELS - 1);
	});

	it("lists an active tag the project doesn't have so it can still be cleared", () => {
		expect(tagFilterOptions(PROJECT_TAGS, ["BUG", "gone"]).map((t) => t.name)).toEqual([
			"bug",
			"ui",
			"gone",
		]);
	});
});

describe("FiltersPopover tag filter (PROJ-1167)", () => {
	beforeEach(() => {
		vi.mocked(apiFetch).mockResolvedValue({ items: PROJECT_TAGS } as never);
	});
	afterEach(() => {
		cleanup();
		vi.mocked(apiFetch).mockReset();
	});

	it("loads the project's tags only once the filters are opened", async () => {
		render(<Harness />);
		expect(tagRequests()).toHaveLength(0);
		fireEvent.click(screen.getByRole("button", { name: "Filters" }));
		await screen.findByRole("button", { name: "bug" });
		expect(tagRequests()[0][0]).toBe("/api/projects/PROJ/tags");
	});

	it("multi-selects tags, counts them and offers the all/any toggle", async () => {
		render(<Harness />);
		fireEvent.click(screen.getByRole("button", { name: "Filters" }));
		fireEvent.click(await screen.findByRole("button", { name: "bug" }));
		expect(latest.tags).toEqual(["bug"]);
		expect(screen.queryByRole("group", { name: "Match tags" })).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "ui" }));
		expect(latest.tags).toEqual(["bug", "ui"]);
		expect(screen.getByRole("button", { name: "Filters (2)" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "bug" }).getAttribute("aria-pressed")).toBe("true");

		fireEvent.click(screen.getByRole("button", { name: "Any tag" }));
		expect(latest.mode).toBe("any");
	});

	it("shows active tags beside the button, each removable, without opening the popover", async () => {
		render(<Harness initialTags={["bug", "ui"]} />);
		const summary = screen.getByRole("group", { name: "Active tag filters" });
		expect(summary.textContent).toContain("All of");
		await waitFor(() => expect(tagRequests()).toHaveLength(1));
		fireEvent.click(screen.getByRole("button", { name: "Remove tag filter bug" }));
		expect(latest.tags).toEqual(["ui"]);
	});

	it("Clear all clears the tags and resets the mode", async () => {
		render(<Harness initialTags={["bug", "ui"]} />);
		fireEvent.click(screen.getByRole("button", { name: "Filters (2)" }));
		fireEvent.click(await screen.findByRole("button", { name: "Any tag" }));
		fireEvent.click(screen.getByRole("button", { name: /Clear all/ }));
		expect(latest).toEqual({ tags: [], mode: "all" });
		expect(screen.queryByRole("group", { name: "Active tag filters" })).toBeNull();
	});

	it("disables further tags at 20 with a hint, while chosen ones stay removable", async () => {
		const many = Array.from({ length: MAX_LABELS + 1 }, (_, i) => ({
			id: `t${i}`,
			name: `tag${i}`,
			color: "#0090ff",
			usageCount: 1,
		}));
		vi.mocked(apiFetch).mockResolvedValue({ items: many } as never);
		const chosen = many.slice(0, MAX_LABELS).map((t) => t.name);
		render(<Harness initialTags={chosen} />);
		fireEvent.click(screen.getByRole("button", { name: `Filters (${MAX_LABELS})` }));
		const extra = (await screen.findByRole("button", { name: "tag20" })) as HTMLButtonElement;
		expect(extra.disabled).toBe(true);
		expect(screen.getByRole("status").textContent).toMatch(/up to 20 tags/);
		fireEvent.click(extra);
		expect(latest.tags).toHaveLength(MAX_LABELS);
		const first = screen.getByRole("button", { name: "tag0" }) as HTMLButtonElement;
		expect(first.disabled).toBe(false);
		fireEvent.click(first);
		expect(latest.tags).toHaveLength(MAX_LABELS - 1);
		expect(extra.disabled).toBe(false);
	});

	it("presses and colours only the exact non-ASCII tag chosen", async () => {
		vi.mocked(apiFetch).mockResolvedValue({
			items: [
				{ id: "u", name: "Ärger", color: "#e5484d", usageCount: 1 },
				{ id: "l", name: "ärger", color: "#0090ff", usageCount: 1 },
			],
		} as never);
		render(<Harness initialTags={["ärger"]} />);
		fireEvent.click(screen.getByRole("button", { name: "Filters (1)" }));
		await screen.findByRole("button", { name: "Ärger" });
		expect(screen.getByRole("button", { name: "Ärger" }).getAttribute("aria-pressed")).toBe(
			"false"
		);
		expect(screen.getByRole("button", { name: "ärger" }).getAttribute("aria-pressed")).toBe("true");
		const chip = screen
			.getByRole("button", { name: "Remove tag filter ärger" })
			.querySelector("span") as HTMLElement;
		expect(chip.style.borderColor).toBe("rgb(0, 144, 255)");
	});

	it("has no tag section when the caller doesn't pass a tag filter", () => {
		render(<Harness withTags={false} />);
		fireEvent.click(screen.getByRole("button", { name: "Filters" }));
		expect(screen.queryByText("Tags")).toBeNull();
		expect(tagRequests()).toHaveLength(0);
	});
});
