import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderUiError } from "../i18n";
import {
	__resetProjectStoreForTests,
	currentProject,
	ensureProjectResolved,
	projectError,
	projectReady,
	resolvedProjectError,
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

	it("is null once resolution for that URL hint finished without a project", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve([ALPHA]) })
		);
		await ensureProjectResolved(undefined, "p-zulu");
		expect(resolvedProjectId("p-zulu")).toBeNull();
		expect(renderUiError(projectError.value)).toBe("Project not found");
	});

	it("reports a not-found error only for the URL it was resolved for (PROJ-1155)", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve([ALPHA]) })
		);
		await ensureProjectResolved(undefined, "gone1", undefined, false);
		expect(renderUiError(resolvedProjectError("gone1"))).toBe("Project not found");
		expect(resolvedProjectError("gone2")).toBeNull();
		expect(resolvedProjectId(null)).toBeUndefined();
		expect(resolvedProjectError(null)).toBeNull();
		await ensureProjectResolved(undefined, "gone2", undefined, false);
		expect(resolvedProjectId("gone2")).toBeNull();
		expect(renderUiError(resolvedProjectError("gone2"))).toBe("Project not found");
	});

	it("is still resolving when the store's no-project result was for another URL (PROJ-1155)", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve([ALPHA]) })
		);
		await ensureProjectResolved(undefined, null);
		expect(resolvedProjectId(null)).toBeNull();
		expect(resolvedProjectId("p-alpha")).toBeUndefined();
		await ensureProjectResolved(undefined, "p-alpha");
		expect(resolvedProjectId("p-alpha")).toBe("p-alpha");
	});
});

describe("ensureProjectResolved with no URL hint (PROJ-1155)", () => {
	beforeEach(() => {
		__resetProjectStoreForTests();
		localStorage.clear();
		history.replaceState(null, "", "/");
	});

	afterEach(() => {
		localStorage.clear();
	});

	it("names no project rather than the last-visited or first one", async () => {
		localStorage.setItem("projektor-last-project-id", "p-alpha");
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve([ALPHA]) })
		);
		await ensureProjectResolved(undefined, null);
		expect(currentProject.value).toBeNull();
		expect(projectError.value).toBeNull();
		expect(resolvedProjectId(null)).toBeNull();
		expect(window.location.search).toBe("");
		expect(localStorage.getItem("projektor-last-project-id")).toBeNull();
	});

	it("keeps the in-memory project across an in-app navigation", async () => {
		currentProject.value = ALPHA;
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		await ensureProjectResolved(undefined, null);
		expect(resolvedProjectId(null)).toBe("p-alpha");
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
