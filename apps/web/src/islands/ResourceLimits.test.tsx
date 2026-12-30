// ResourceLimits island — mock-fetch tests.
//
// The island fetches GET /api/admin/resource-limits once and renders each
// resource with its measured usage next to its Free-plan limits. Usage the
// Worker cannot measure is shown as the API's usageNote, never guessed.
import { render, screen, within } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import ResourceLimits from "./ResourceLimits";

const PAYLOAD = {
	generatedAt: 1764720000,
	limitsAsOf: "2026-12-02",
	limitsSources: {
		workers: "https://developers.cloudflare.com/workers/platform/pricing/",
		d1: "https://developers.cloudflare.com/d1/platform/pricing/",
		kv: "https://developers.cloudflare.com/kv/platform/pricing/",
		r2: "https://developers.cloudflare.com/r2/pricing/",
	},
	resources: [
		{
			id: "workers",
			name: "Workers — projektor",
			binding: null,
			usage: null,
			usageNote:
				"Request and CPU usage are not visible from inside the Worker — Cloudflare reports them in the dashboard, not to the Worker.",
			limits: [{ label: "Requests", value: "100,000 / day" }],
		},
		{
			id: "d1",
			name: "D1 — projektor",
			binding: "DB",
			usage: {
				tables: [
					{ name: "issues", rows: 7 },
					{ name: "projects", rows: 8 },
				],
				totalRows: 15,
				sizeBytes: 40960,
			},
			usageNote: null,
			limits: [{ label: "Rows read", value: "5,000,000 / day" }],
		},
		{
			id: "kv",
			name: "Workers KV — projektor",
			binding: "KV",
			usage: { keys: 3, truncated: false },
			usageNote: null,
			limits: [{ label: "Keys read", value: "100,000 / day" }],
		},
		{
			id: "r2",
			name: "R2 — projektor-files",
			binding: "R2",
			usage: { objects: 2, totalBytes: 2048, truncated: false },
			usageNote: null,
			limits: [{ label: "Storage", value: "10 GB-month / month" }],
		},
	],
};

function mockFetch(body: unknown, ok = true, status = 200) {
	const fetchMock = vi.fn().mockResolvedValue({ ok, status, json: () => Promise.resolve(body) });
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("ResourceLimits", () => {
	it("renders measured usage next to the Free-plan limits for D1, KV and R2", async () => {
		mockFetch(PAYLOAD);
		render(<ResourceLimits workspaceSlug="projektor" />);

		const d1 = await screen.findByTestId("resource-d1");
		expect(within(d1).getByText("15")).toBeTruthy();
		expect(within(d1).getByText("40.0 KiB")).toBeTruthy();
		expect(within(d1).getByText("issues")).toBeTruthy();
		expect(within(d1).getByText("7")).toBeTruthy();
		expect(within(d1).getByText(/5,000,000 \/ day/)).toBeTruthy();

		const kv = screen.getByTestId("resource-kv");
		expect(within(kv).getByText("3")).toBeTruthy();
		expect(within(kv).getByText(/100,000 \/ day/)).toBeTruthy();

		const r2 = screen.getByTestId("resource-r2");
		expect(within(r2).getByText("2")).toBeTruthy();
		expect(within(r2).getByText("2.0 KiB")).toBeTruthy();
		expect(within(r2).getByText(/10 GB-month \/ month/)).toBeTruthy();
	});

	it("shows the honest size note on the D1 card when D1 exposes no size", async () => {
		const payload = {
			...PAYLOAD,
			resources: PAYLOAD.resources.map((r) =>
				r.id === "d1"
					? {
							...r,
							usage: { ...(r.usage as object), sizeBytes: null },
							usageNote:
								"Database size is not visible from inside the Worker — D1 only exposes schema PRAGMAs, not storage size. The row counts above are measured.",
						}
					: r
			),
		};
		mockFetch(payload);
		render(<ResourceLimits workspaceSlug="projektor" />);

		const d1 = await screen.findByTestId("resource-d1");
		expect(within(d1).getByText("15")).toBeTruthy();
		expect(within(d1).queryByText(/KiB|MiB|GiB/)).toBeNull();
		expect(
			within(d1).getByText(/Database size is not visible from inside the Worker/)
		).toBeTruthy();
	});

	it("shows the API's usage note where usage is not visible from inside the app", async () => {
		mockFetch(PAYLOAD);
		render(<ResourceLimits workspaceSlug="projektor" />);

		const workers = await screen.findByTestId("resource-workers");
		expect(within(workers).getByText(/not visible from inside the Worker/)).toBeTruthy();
		expect(within(workers).getByText(/100,000 \/ day/)).toBeTruthy();
	});

	it("labels the limits as Free-plan limits as of the reported date", async () => {
		mockFetch(PAYLOAD);
		render(<ResourceLimits workspaceSlug="projektor" />);

		expect(await screen.findByText(/Free-plan limits as of 2026-12-02/)).toBeTruthy();
	});

	it("shows an error when the endpoint fails", async () => {
		mockFetch({ error: { message: "Internal error" } }, false, 500);
		render(<ResourceLimits workspaceSlug="projektor" />);

		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(screen.getByRole("alert").textContent).toMatch(/Failed to load resource limits/);
	});

	it("explains who can see usage instead of an error when the caller is not a deployment admin", async () => {
		mockFetch({ error: { message: "Forbidden" } }, false, 403);
		render(<ResourceLimits workspaceSlug="projektor" />);

		expect(await screen.findByText(/only deployment administrators/)).toBeTruthy();
		expect(screen.queryByRole("alert")).toBeNull();
	});
});
