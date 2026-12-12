import { describe, expect, it } from "vitest";
import {
	isProjectColor,
	PROJECT_COLORS,
	projectBadgeStyle,
	projectColorForIssue,
	projectRefStyle,
} from "./project-color";

describe("project-color", () => {
	it("offers a palette of distinct hex colours", () => {
		expect(PROJECT_COLORS.length).toBeGreaterThanOrEqual(6);
		const values = PROJECT_COLORS.map((c) => c.value);
		expect(new Set(values).size).toBe(values.length);
		for (const value of values) expect(isProjectColor(value)).toBe(true);
	});

	it("badge style tints border and background for a hex colour", () => {
		expect(projectBadgeStyle("#0090ff")).toEqual({
			borderColor: "#0090ff",
			backgroundColor: "#0090ff1f",
		});
	});

	it("badge style expands a 3-digit hex before tinting", () => {
		expect(projectBadgeStyle("#09f")).toEqual({
			borderColor: "#0099ff",
			backgroundColor: "#0099ff1f",
		});
	});

	it("badge and ref styles are undefined without a colour", () => {
		expect(projectBadgeStyle(null)).toBeUndefined();
		expect(projectBadgeStyle(undefined)).toBeUndefined();
		expect(projectRefStyle(null)).toBeUndefined();
		expect(projectRefStyle(undefined)).toBeUndefined();
	});

	it("non-hex colours render untinted", () => {
		expect(projectBadgeStyle("red")).toBeUndefined();
		expect(projectRefStyle("red")).toBeUndefined();
		expect(projectBadgeStyle("#zzzzzz")).toBeUndefined();
	});

	it("ref style tints the text with the project colour", () => {
		expect(projectRefStyle("#e5484d")).toEqual({ color: "#e5484d" });
	});

	it("projectColorForIssue looks the colour up by project id", () => {
		const projects = [
			{ id: "p1", color: "#e5484d" },
			{ id: "p2", color: null },
		];
		expect(projectColorForIssue(projects, "p1")).toBe("#e5484d");
		expect(projectColorForIssue(projects, "p2")).toBeNull();
		expect(projectColorForIssue(projects, "p3")).toBeNull();
		expect(projectColorForIssue(projects, null)).toBeNull();
	});
});
