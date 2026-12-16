import { beforeEach, describe, expect, it } from "vitest";
import {
	__resetProjectStoreForTests,
	currentProject,
	projectReady,
	resolvedProjectId,
} from "./project-context";

const ALPHA = { id: "p-alpha", key: "ALPHA", name: "Alpha", slug: "alpha", color: null };

describe("resolvedProjectId (PROJ-1151)", () => {
	beforeEach(() => {
		__resetProjectStoreForTests();
	});

	it("is undefined until the store has resolved", () => {
		expect(resolvedProjectId("p-alpha")).toBeUndefined();
	});

	it("returns the stored project when it is the one the URL names, by id, key or slug", () => {
		currentProject.value = ALPHA;
		projectReady.value = true;
		expect(resolvedProjectId("p-alpha")).toBe("p-alpha");
		expect(resolvedProjectId("ALPHA")).toBe("p-alpha");
		expect(resolvedProjectId("alpha")).toBe("p-alpha");
	});

	it("is undefined while the store still holds a different project than the URL names", () => {
		currentProject.value = ALPHA;
		projectReady.value = true;
		expect(resolvedProjectId("p-zulu")).toBeUndefined();
	});

	it("returns the stored project when the URL names none", () => {
		currentProject.value = ALPHA;
		projectReady.value = true;
		expect(resolvedProjectId(null)).toBe("p-alpha");
	});

	it("is null once resolution finished without a project", () => {
		projectReady.value = true;
		expect(resolvedProjectId("p-zulu")).toBeNull();
	});
});
