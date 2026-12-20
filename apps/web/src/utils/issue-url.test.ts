import { describe, expect, it } from "vitest";
import { issueUrl, parseSprintBoardPath, sprintBoardUrl } from "./issue-url";

describe("sprintBoardUrl", () => {
	it("builds the pretty project/sprint URL from the key, number and name (PROJ-1187)", () => {
		expect(sprintBoardUrl("WEB", { number: 12, name: "Sprint 12: Polish!" })).toBe(
			"/projects/WEB/sprints/12/sprint-12-polish"
		);
	});

	it("still names the sprint by number when its name has nothing to slugify", () => {
		expect(sprintBoardUrl("WEB", { number: 3, name: "!!!" })).toBe("/projects/WEB/sprints/3/");
	});

	it("round-trips through parseSprintBoardPath", () => {
		expect(parseSprintBoardPath(sprintBoardUrl("WEB", { number: 7, name: "Seven" }))).toEqual({
			projectKey: "WEB",
			number: 7,
		});
	});
});

describe("parseSprintBoardPath", () => {
	it.each([
		["/projects/WEB/sprints/12/any-slug", { projectKey: "WEB", number: 12 }],
		["/projects/web/sprints/12", { projectKey: "WEB", number: 12 }],
		["/projects/WEB/sprints/12/", { projectKey: "WEB", number: 12 }],
	])("reads %s", (path, expected) => {
		expect(parseSprintBoardPath(path)).toEqual(expected);
	});

	it.each([
		"/issues",
		"/projects/WEB/issues/3/x",
		"/projects/WEB/sprints/abc",
		"/projects/WEB/sprints",
	])("ignores %s", (path) => {
		expect(parseSprintBoardPath(path)).toBeNull();
	});
});

describe("issueUrl", () => {
	it("builds the pretty project/issue URL when a project slug is given", () => {
		expect(issueUrl("proj", 42, "Fix the Bug")).toBe("/projects/proj/issues/42/fix-the-bug");
	});

	it("falls back to the id-based URL when there is no project slug but a fallback id is given", () => {
		expect(issueUrl(null, 42, "Fix the Bug", "abc-123")).toBe("/issues/view?id=abc-123");
	});

	it("falls back to '#' when there is neither a project slug nor a fallback id", () => {
		expect(issueUrl(undefined, 42, "Fix the Bug")).toBe("#");
	});
});
