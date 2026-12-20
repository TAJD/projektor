import { spaFallbackPage } from "@projektor/types";
import { describe, expect, it } from "vitest";

describe("spaFallbackPage", () => {
	it.each([
		["/projects/WEB/issues/3/some-slug", "/issues/view/index.html"],
		["/projects/WEB/sprints/12/sprint-12-polish", "/issues/index.html"],
		["/projects/WEB/sprints/12/", "/issues/index.html"],
		["/projects/WEB/sprints/12", "/issues/index.html"],
		["/projects/view/my-project", "/projects/view/index.html"],
		["/share/abc123", "/share/view/index.html"],
		["/feedback/src-1", "/feedback/view/index.html"],
		["/wiki/some-page", "/wiki/view/index.html"],
		["/wiki/some-page/", "/wiki/view/index.html"],
	])("maps %s to %s", (path, page) => {
		expect(spaFallbackPage(path)).toBe(page);
	});

	it.each([
		"/",
		"/issues",
		"/wiki",
		"/wiki/a/b",
		"/projects/WEB/issues/3",
		"/projects/WEB/sprints",
		"/projects/WEB/sprints/abc",
		"/api/projects",
		"/_astro/x.js",
	])("leaves %s alone", (path) => {
		expect(spaFallbackPage(path)).toBeNull();
	});
});
