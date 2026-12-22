import { act, renderHook, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../../utils/api-client";
import { useIssueLookups } from "./useIssueLookups";

vi.mock("../../utils/api-client", () => ({
	apiFetch: vi.fn(),
	PROJECTS_PATH: "/api/projects?orderBy=recent",
}));
vi.mock("../../utils/paginate", () => ({ fetchAllIssues: vi.fn().mockResolvedValue([]) }));

function deferred<T>() {
	let resolve!: (v: T) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

const PROJECTS = [
	{ id: "pa", key: "AAA", name: "A" },
	{ id: "pb", key: "BBB", name: "B" },
];

function stubSprintFetches() {
	const sprintResponses = new Map<string, ReturnType<typeof deferred<unknown>>>();
	vi.mocked(apiFetch).mockImplementation((path: string) => {
		if (path === "/api/projects?orderBy=recent") return Promise.resolve(PROJECTS) as never;
		if (path.startsWith("/api/sprints?projectId=")) {
			const d = deferred<unknown>();
			sprintResponses.set(new URL(path, "http://x").searchParams.get("projectId") ?? "", d);
			return d.promise as never;
		}
		return Promise.resolve([]) as never;
	});
	return sprintResponses;
}

const sprintsOf = (name: string) => ({ items: [{ id: `s-${name}`, name, status: "active" }] });

describe("useIssueLookups — project sprints", () => {
	afterEach(() => vi.mocked(apiFetch).mockReset());

	it("drops the previous project's sprints as soon as the project filter changes", async () => {
		const sprintResponses = stubSprintFetches();
		const { result, rerender } = renderHook(({ project }) => useIssueLookups("ws", project, ""), {
			initialProps: { project: "AAA" },
		});
		await waitFor(() => expect(sprintResponses.has("pa")).toBe(true));
		await act(async () => sprintResponses.get("pa")?.resolve(sprintsOf("A sprint")));
		expect(result.current.sprints.map((s) => s.name)).toEqual(["A sprint"]);

		rerender({ project: "BBB" });

		expect(result.current.sprints).toEqual([]);
	});

	it("keeps the current project's sprints when the previous project's request answers last", async () => {
		const sprintResponses = stubSprintFetches();
		const { result, rerender } = renderHook(({ project }) => useIssueLookups("ws", project, ""), {
			initialProps: { project: "AAA" },
		});
		await waitFor(() => expect(sprintResponses.has("pa")).toBe(true));
		rerender({ project: "BBB" });
		await waitFor(() => expect(sprintResponses.has("pb")).toBe(true));

		await act(async () => sprintResponses.get("pb")?.resolve(sprintsOf("B sprint")));
		await act(async () => sprintResponses.get("pa")?.resolve(sprintsOf("A sprint")));

		expect(result.current.sprints.map((s) => s.name)).toEqual(["B sprint"]);
	});
});

describe("useIssueLookups — sprint detail", () => {
	afterEach(() => vi.mocked(apiFetch).mockReset());

	it("keeps the selected sprint's detail when an earlier sprint's request answers last", async () => {
		const details = new Map<string, ReturnType<typeof deferred<unknown>>>();
		vi.mocked(apiFetch).mockImplementation((path: string) => {
			const m = /^\/api\/sprints\/([^/?]+)$/.exec(path);
			if (m) {
				const d = deferred<unknown>();
				details.set(m[1], d);
				return d.promise as never;
			}
			if (path.startsWith("/api/sprints?")) return Promise.resolve({ items: [] }) as never;
			return Promise.resolve([]) as never;
		});
		const { result, rerender } = renderHook(({ sprint }) => useIssueLookups("ws", "", sprint), {
			initialProps: { sprint: "s1" },
		});
		await waitFor(() => expect(details.has("s1")).toBe(true));
		rerender({ sprint: "s2" });
		await waitFor(() => expect(details.has("s2")).toBe(true));

		await act(async () => details.get("s2")?.resolve({ id: "s2", name: "Two", projectId: "pa" }));
		await act(async () => details.get("s1")?.resolve({ id: "s1", name: "One", projectId: "pa" }));

		expect(result.current.sprintDetail?.id).toBe("s2");
	});
});
