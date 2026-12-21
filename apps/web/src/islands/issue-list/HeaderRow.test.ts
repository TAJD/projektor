import { describe, expect, it } from "vitest";
import type { Issue } from "../board-utils";
import { countLabel, scopeSuffix } from "./HeaderRow";

describe("countLabel — Backlog view", () => {
	const issue = (id: string, sprint_id: string | null) => ({ id, sprint_id }) as Issue;
	const issues = [issue("a", null), issue("b", "sp-open"), issue("c", "sp-done")];
	const sprints = [
		{ id: "sp-open", number: 1, name: "Open", status: "active" },
		{ id: "sp-done", number: 2, name: "Done", status: "completed" },
	];

	it("counts every issue the project's backlog shows, sprint sections included", () => {
		expect(countLabel("backlog", issues, 3, " in WEB", sprints)).toBe("3 issues in WEB");
	});

	it("outside a project, counts only issues that aren't in a sprint", () => {
		expect(countLabel("backlog", issues, 3, "", null)).toBe("1 issue");
	});
});

// The Issues tab is workspace-wide unless filtered; the count line must say which,
// because it sits under a single project's header.
describe("scopeSuffix", () => {
	it("says 'across all projects' when unfiltered and there is more than one project", () => {
		expect(scopeSuffix("", 3)).toBe(" across all projects");
	});
	it("says nothing extra when the workspace has a single project", () => {
		expect(scopeSuffix("", 1)).toBe("");
	});
	it("names the filtered project", () => {
		expect(scopeSuffix("WEB", 3)).toBe(" in WEB");
	});
});
