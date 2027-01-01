// Mermaid hydration (PROJ-447) — mirrors markdown.test.ts's mocked-mermaid approach,
// but through the island so we assert the effect actually wires up renderMermaidDiagrams.
//
// Kept separate from ShareView.test.tsx because these tests reset the module graph;
// module-scoped listeners in the i18n runtime would otherwise leak into the title and
// branding tests that render the statically imported island.
import { cleanup, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SHARED_ISSUE = {
	title: "Shared Bug Report",
	body: "## Steps to reproduce\n\n1. Do the thing",
	priority: "high",
	status_name: "In Review",
	status_category: "in_review",
	project_key: "PROJ",
	project_name: "Project",
	assignee_name: "Jane Doe",
	created_at: 1700000000,
	expires_at: 1700600000,
	customFields: [{ key: "story_points", label: "Story Points", type: "text", value: "5" }],
	brand: {
		displayName: null,
		accent: null,
		onAccent: null,
		fontFamily: null,
		fontUrl: null,
		logoUrl: null,
	},
};

function setupFetch(body: unknown = SHARED_ISSUE) {
	return vi.fn().mockImplementation(() =>
		Promise.resolve({
			ok: true,
			status: 200,
			json: () => Promise.resolve(body),
		})
	);
}

beforeEach(() => {
	history.pushState(null, "", "/share/tok-abc123");
});

afterEach(() => {
	cleanup();
	vi.doUnmock("mermaid");
	vi.unstubAllGlobals();
	vi.resetModules();
	history.pushState(null, "", "/");
});

describe("ShareView — mermaid hydration", () => {
	it("hydrates a mermaid fence in the shared issue body", async () => {
		const run = vi.fn().mockResolvedValue(undefined);
		const initialize = vi.fn();
		vi.doMock("mermaid", () => ({ default: { initialize, run } }));
		vi.resetModules();
		const { default: MockedShareView } = await import("./ShareView");

		vi.stubGlobal(
			"fetch",
			setupFetch({ ...SHARED_ISSUE, body: "```mermaid\ngraph TD\n    A --> B\n```" })
		);
		render(<MockedShareView />);

		await waitFor(() => {
			expect(run).toHaveBeenCalled();
		});
	});

	it("leaves a bare URL as a plain link, with no preview lookup", async () => {
		const run = vi.fn().mockResolvedValue(undefined);
		vi.doMock("mermaid", () => ({ default: { initialize: vi.fn(), run } }));
		vi.resetModules();
		const { default: MockedShareView } = await import("./ShareView");
		const fetchMock = setupFetch({
			...SHARED_ISSUE,
			body: "https://example.com/post\n\n```mermaid\ngraph TD\n    A --> B\n```",
		});
		vi.stubGlobal("fetch", fetchMock);
		const { container } = render(<MockedShareView />);

		// The diagram being drawn shows the body's post-render work has run.
		await waitFor(() => expect(run).toHaveBeenCalled());

		expect(container.querySelector("[data-link-card] a")?.getAttribute("href")).toBe(
			"https://example.com/post"
		);
		expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContainEqual(
			expect.stringContaining("/api/link-preview")
		);
	});

	it("does not hydrate (mermaid.run is never called) for a body without a fence", async () => {
		const run = vi.fn().mockResolvedValue(undefined);
		const initialize = vi.fn();
		vi.doMock("mermaid", () => ({ default: { initialize, run } }));
		vi.resetModules();
		const { default: MockedShareView } = await import("./ShareView");

		vi.stubGlobal("fetch", setupFetch());
		render(<MockedShareView />);

		await screen.findByText("Shared Bug Report");
		expect(run).not.toHaveBeenCalled();
	});
});
