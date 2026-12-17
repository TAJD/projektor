import { act, renderHook } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { parseSavedViews } from "../saved-views";
import { parseDateField, parseTagParams, withTagParams } from "./useFilterUrlSync";
import { useIssueFilters } from "./useIssueFilters";

describe("parseDateField", () => {
	it("passes through 'completed'", () => {
		expect(parseDateField("completed")).toBe("completed");
	});

	it("passes through 'updated'", () => {
		expect(parseDateField("updated")).toBe("updated");
	});

	it("returns an empty string for null", () => {
		expect(parseDateField(null)).toBe("");
	});

	it("returns an empty string for an unrecognized value", () => {
		expect(parseDateField("created")).toBe("");
	});
});

describe("tag params (PROJ-1167)", () => {
	it("reads repeated tag params, keeping commas inside a name and dropping blanks and repeats", () => {
		const params = new URLSearchParams("tag=bug&tag=a%2Cb&tag=&tag=bug");
		expect(parseTagParams(params)).toEqual(["bug", "a,b"]);
	});

	it("drops names the API would reject: over 50 characters, and past 20 tags", () => {
		const params = new URLSearchParams();
		params.append("tag", "x".repeat(51));
		params.append("tag", "y".repeat(50));
		for (let i = 0; i < 25; i++) params.append("tag", `t${i}`);
		const tags = parseTagParams(params);
		expect(tags).toHaveLength(20);
		expect(tags[0]).toBe("y".repeat(50));
		expect(tags).not.toContain("x".repeat(51));
	});

	it("dedupes and trims the way the server does: ASCII case and ASCII whitespace only", () => {
		const params = new URLSearchParams();
		for (const t of ["Bug", "bug", " bug\t", "Ärger", "ärger", "\u00a0nbsp"])
			params.append("tag", t);
		expect(parseTagParams(params)).toEqual(["Bug", "Ärger", "ärger", "\u00a0nbsp"]);
	});

	it("writes one tag param per tag and tagsMode only for 'any'", () => {
		const all = new URLSearchParams(withTagParams("status=s1", ["bug", "a,b"], "all"));
		expect(all.getAll("tag")).toEqual(["bug", "a,b"]);
		expect(all.get("status")).toBe("s1");
		expect(all.has("tagsMode")).toBe(false);
		expect(new URLSearchParams(withTagParams("", ["bug"], "any")).get("tagsMode")).toBe("any");
	});

	it("removes stale tag params when the tags are cleared", () => {
		expect(withTagParams("tag=bug&tagsMode=any&status=s1", [], "any")).toBe("status=s1");
	});
});

describe("useIssueFilters tag state <-> URL (PROJ-1167)", () => {
	afterEach(() => history.replaceState(null, "", "/"));

	it("starts from the URL's tags and mode", () => {
		history.replaceState(null, "", "/?project=PROJ&tag=bug&tag=ui&tagsMode=any");
		const { result } = renderHook(() => useIssueFilters());
		expect(result.current.filterTags).toEqual(["bug", "ui"]);
		expect(result.current.filterTagsMode).toBe("any");
		expect(result.current.filtersBundle.tags).toEqual(["bug", "ui"]);
	});

	it("writes tag changes back to the URL and keeps other params", () => {
		history.replaceState(null, "", "/?project=PROJ");
		const { result } = renderHook(() => useIssueFilters());
		act(() => result.current.setFilterTags(["bug", "needs design"]));
		act(() => result.current.setFilterTagsMode("any"));
		const params = new URLSearchParams(window.location.search);
		expect(params.getAll("tag")).toEqual(["bug", "needs design"]);
		expect(params.get("tagsMode")).toBe("any");
		expect(params.get("project")).toBe("PROJ");
	});

	it("applies a saved view's tags, and a pre-tags view clears them", () => {
		history.replaceState(null, "", "/?tag=old");
		const { result } = renderHook(() => useIssueFilters());
		act(() =>
			result.current.applyFilters({ ...result.current.filtersBundle, tags: ["x"], tagsMode: "any" })
		);
		expect(result.current.filterTags).toEqual(["x"]);
		expect(result.current.filterTagsMode).toBe("any");
		const [legacy] = parseSavedViews(
			JSON.stringify([{ name: "pre-tags", filters: { statuses: [], project: "" } }])
		);
		act(() => result.current.applyFilters(legacy.filters));
		expect(result.current.filterTags).toEqual([]);
		expect(result.current.filterTagsMode).toBe("all");
		expect(new URLSearchParams(window.location.search).has("tag")).toBe(false);
	});
});
