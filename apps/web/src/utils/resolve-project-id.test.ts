import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderUiError } from "../i18n";
import { fetchProjects, readUrlProjectId, resolveProjectId } from "./resolve-project-id";

const PROJECTS = [
	{ id: "p1", key: "PROJ", name: "Projektor" },
	{ id: "p2", key: "OTHER", name: "Other" },
];

function mockProjects(list: readonly unknown[] = PROJECTS) {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(list) })
	);
}

beforeEach(() => {
	history.replaceState(null, "", "/");
	localStorage.clear();
});

afterEach(() => {
	history.replaceState(null, "", "/");
	localStorage.clear();
});

describe("readUrlProjectId", () => {
	it("reads ?projectId= first, then ?id=", () => {
		history.replaceState(null, "", "?id=fromId");
		expect(readUrlProjectId()).toBe("fromId");
		history.replaceState(null, "", "?projectId=fromProjectId&id=fromId");
		expect(readUrlProjectId()).toBe("fromProjectId");
	});

	it("returns null when neither param is present", () => {
		expect(readUrlProjectId()).toBeNull();
	});
});

describe("fetchProjects", () => {
	it("returns the projects by name, whatever order the API sent", async () => {
		mockProjects();
		expect((await fetchProjects(undefined)).map((p) => p.name)).toEqual(["Other", "Projektor"]);
	});
});

describe("resolveProjectId", () => {
	it("resolves a valid URL hint and persists it to the URL only (PROJ-1155)", async () => {
		mockProjects();
		const res = await resolveProjectId(undefined, "p2");
		expect(res.project).toEqual(PROJECTS[1]);
		expect(res.error).toBeNull();
		expect(new URLSearchParams(window.location.search).get("projectId")).toBe("p2");
		expect(localStorage.length).toBe(0);
	});

	it("returns an error (not a silent null) for an unknown URL hint", async () => {
		mockProjects();
		const res = await resolveProjectId(undefined, "does-not-exist");
		expect(res.project).toBeNull();
		expect(res.error).toMatchObject({ key: "shared.projectNotFound" });
		expect(renderUiError(res.error)).toBe("Project not found");
	});

	it("names no project when there is no URL hint, ignoring a last-visited id (PROJ-1155)", async () => {
		localStorage.setItem("projektor-last-project-id", "p2");
		mockProjects();
		const res = await resolveProjectId(undefined, null);
		expect(res.project).toBeNull();
		expect(res.error).toBeNull();
		expect(window.location.search).toBe("");
	});

	it("resolves to null without an error when the workspace has no projects", async () => {
		mockProjects([]);
		const res = await resolveProjectId(undefined, null);
		expect(res.project).toBeNull();
		expect(res.error).toBeNull();
	});

	it("surfaces a fetch failure as an error", async () => {
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
		const res = await resolveProjectId(undefined, null);
		expect(res.project).toBeNull();
		expect(res.error).toMatchObject({ key: "shared.projectLoadFailed" });
		expect(renderUiError(res.error)).toBe("Failed to load projects");
	});

	it("accepts a custom matcher, e.g. to resolve a hint by key as well as id", async () => {
		mockProjects();
		const res = await resolveProjectId(
			undefined,
			"OTHER",
			(p: (typeof PROJECTS)[number], hint) => p.id === hint || p.key === hint
		);
		expect(res.project).toEqual(PROJECTS[1]);
	});
});
