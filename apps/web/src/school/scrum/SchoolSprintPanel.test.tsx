// The school sprint panel: it is only for the SCRUM project, draws no point for a day with
// no value (a gap, never 0), and shows the start weights only when they changed.
import { cleanup, render, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import SchoolSprintPanel, { type SchoolFlow, SchoolSprintView } from "./SchoolSprintPanel";

const day = (date: string, n: number, v: [number, number] | null) => ({
	date,
	day: n,
	total: v ? v[0] : null,
	done: v ? v[1] : null,
	remaining: v ? v[0] - v[1] : null,
	deferred: v ? 0 : null,
	openUnestimated: v ? 0 : null,
});

const FLOW: SchoolFlow = {
	sprint: { number: 5, title: "Sprint 5", start: "2026-12-01", review: "2026-12-08" },
	days: [
		day("2026-12-01", 1, [10, 0]),
		day("2026-12-02", 2, [12, 4]),
		day("2026-12-03", 3, null),
		day("2026-12-04", 4, null),
	],
	now: { remaining: 8, deferred: 2, openUnestimated: 1 },
	velocity: {
		sprints: [
			{ sprint: 3, points: 8, ended: true },
			{ sprint: 4, points: 10, ended: true },
			{ sprint: 5, points: 0, ended: false },
		],
		average: 9,
	},
	pbis: [
		{
			id: 1,
			ref: "a",
			title: "架空の PBI",
			points: 3,
			weights: [
				{ login: "octocat", share: 50 },
				{ login: "hubot", share: 50 },
			],
			start: [
				{ login: "octocat", share: 70 },
				{ login: "hubot", share: 30 },
			],
			prs: { open: 1, merged: 2, closed: 0 },
		},
		{
			id: 2,
			ref: "b",
			title: "架空 2",
			points: null,
			weights: [{ login: "octocat", share: 100 }],
			start: [{ login: "octocat", share: 100 }],
		},
	],
};

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("SchoolSprintView", () => {
	it("draws only the days with values and keeps the start weights where they changed", () => {
		const { container } = render(<SchoolSprintView flow={FLOW} />);
		expect(container.querySelectorAll('path[data-series="scope"]')).toHaveLength(1);
		expect(container.querySelectorAll("circle")).toHaveLength(4);
		expect(container.querySelector("[data-rest]")?.textContent).toContain("残り 10h");
		expect(container.querySelector("[data-rest]")?.textContent).toContain("見積なし 1件");
		expect(container.querySelector('[data-pbi="a"] [data-start]')).not.toBeNull();
		expect(container.querySelector('[data-pbi="b"] [data-start]')).toBeNull();
		expect(container.querySelector('[data-prs="3"]')?.textContent).toContain("PR 3");
		expect(container.querySelector('[data-series="ideal"]')).not.toBeNull();
		expect(container.querySelector("input, textarea, select")).toBeNull();
		expect(container.querySelector('a[href^="/review?sprint="]')?.textContent).toBe("レビュー用");
	});
});

describe("SchoolSprintPanel", () => {
	it("asks nothing for another project", () => {
		const fetch = vi.fn();
		vi.stubGlobal("fetch", fetch);
		const { container } = render(
			<SchoolSprintPanel projectKey="OTHER" sprintId="s1" workspaceSlug="ws" />
		);
		expect(fetch).not.toHaveBeenCalled();
		expect(container.innerHTML).toBe("");
	});

	it("loads the sprint's flow for SCRUM", async () => {
		const fetch = vi.fn(
			async (_url: string) =>
				new Response(JSON.stringify(FLOW), { headers: { "Content-Type": "application/json" } })
		);
		vi.stubGlobal("fetch", fetch);
		const { container } = render(
			<SchoolSprintPanel projectKey="SCRUM" sprintId="s1" workspaceSlug="ws" />
		);
		await waitFor(() => expect(container.querySelector("section")).not.toBeNull());
		expect(String(fetch.mock.calls[0][0])).toContain("/api/school/scrum/flow?sprintId=s1");
	});
});

describe("PBI rows", () => {
	it("leave out the weights column when no PBI has weights, and follow the genre filter", () => {
		history.replaceState(null, "", "/sprints?genre=%E3%82%A2%E3%83%97%E3%83%AA");
		const flow: SchoolFlow = {
			...FLOW,
			pbis: [
				{ ...FLOW.pbis[0], title: "架空の主題：副題", weights: [], start: null, genre: "アプリ" },
				{ ...FLOW.pbis[1], weights: [], start: null, genre: "発信" },
			],
		};
		const { container } = render(<SchoolSprintView flow={flow} />);
		const rows = container.querySelectorAll("[data-pbi]");
		expect(rows).toHaveLength(1);
		expect(rows[0].textContent).toContain("架空の主題");
		expect(rows[0].textContent).not.toContain("副題");
		expect(container.querySelector('[data-weights="false"]')).not.toBeNull();
		history.replaceState(null, "", "/");
	});
});
