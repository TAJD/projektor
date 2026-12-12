import { act, render, screen, waitFor } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";

vi.mock("./metrics/flow-charts", async () => {
	const { h } = await import("preact");
	return {
		ThroughputChart: (props: { data: Array<{ count: number }> }) =>
			h("div", { "data-testid": "throughput" }, props.data.map((d) => d.count).join(",")),
		CfdChart: () => h("div", { "data-testid": "cfd" }),
	};
});

import ProjectFlowCharts from "./ProjectFlowCharts";

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

function metricsFor(count: number) {
	return {
		throughputOverTime: [{ bucketStart: "2026-11-02", count }],
		cfdOverTime: [],
	};
}

describe("ProjectFlowCharts", () => {
	it("shows only the latest project's metrics when an older project's response resolves last", async () => {
		const slowFirst = deferred<unknown>();
		const slowJson = vi.fn();
		const respond = (data: unknown) => ({ ok: true, json: () => Promise.resolve(data) });
		const fetchMock = vi.fn().mockImplementation((url: string) => {
			const u = String(url);
			if (u.includes("/projects/p1/flow-metrics")) {
				return slowFirst.promise.then((data) => ({
					ok: true,
					json: () => {
						slowJson();
						return Promise.resolve(data);
					},
				}));
			}
			return Promise.resolve(respond(metricsFor(22)));
		});
		vi.stubGlobal("fetch", fetchMock);
		const { rerender } = render(<ProjectFlowCharts workspaceSlug="my-ws" projectId="p1" />);
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		rerender(<ProjectFlowCharts workspaceSlug="my-ws" projectId="p2" />);
		expect((await screen.findByTestId("throughput")).textContent).toBe("22");
		slowFirst.resolve(metricsFor(11));
		await waitFor(() => expect(slowJson).toHaveBeenCalled());
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(screen.getByTestId("throughput").textContent).toBe("22");
	});
});
