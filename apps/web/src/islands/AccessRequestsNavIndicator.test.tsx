import { act, render, screen } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import { ACCESS_REQUESTS_CHANGED_EVENT } from "../utils/access-requests";
import AccessRequestsNavIndicator from "./AccessRequestsNavIndicator";

function countResponse(count: number) {
	return { count };
}

describe("AccessRequestsNavIndicator", () => {
	it("shows the pending count from the count-only endpoint and links to the review tab", async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: () => Promise.resolve(countResponse(2)),
		});
		vi.stubGlobal("fetch", fetchMock);
		render(<AccessRequestsNavIndicator workspaceSlug="projektor" />);

		const link = await screen.findByRole("link", {
			name: /2 pending access requests — review/i,
		});
		expect(link.getAttribute("href")).toBe("/settings/groups#access-requests");
		expect(link.textContent).toBe("2");
		expect(String(fetchMock.mock.calls[0][0])).toBe(
			"/api/workspaces/projektor/access-requests/count"
		);
	});

	it("renders nothing when there are no pending requests", async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: () => Promise.resolve(countResponse(0)),
		});
		vi.stubGlobal("fetch", fetchMock);
		render(<AccessRequestsNavIndicator workspaceSlug="projektor" />);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
		expect(screen.queryByRole("link")).toBeNull();
	});

	it("renders nothing for a non-owner (403)", async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: false,
			status: 403,
			json: () => Promise.resolve({ error: "Forbidden" }),
		});
		vi.stubGlobal("fetch", fetchMock);
		render(<AccessRequestsNavIndicator workspaceSlug="projektor" />);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
		expect(screen.queryByRole("link")).toBeNull();
	});

	it("does not poll on an interval", async () => {
		const intervalSpy = vi.spyOn(window, "setInterval");
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				json: () => Promise.resolve(countResponse(1)),
			})
		);
		render(<AccessRequestsNavIndicator workspaceSlug="projektor" />);
		await screen.findByRole("link", { name: /1 pending access request — review/i });
		expect(intervalSpy.mock.calls.some(([, delay]) => delay === 30_000)).toBe(false);
		intervalSpy.mockRestore();
	});

	it("updates on the access-requests-changed event", async () => {
		let current = countResponse(1);
		const fetchMock = vi
			.fn()
			.mockImplementation(() =>
				Promise.resolve({ ok: true, json: () => Promise.resolve(current) })
			);
		vi.stubGlobal("fetch", fetchMock);
		render(<AccessRequestsNavIndicator workspaceSlug="projektor" />);
		expect(
			await screen.findByRole("link", { name: /1 pending access request — review/i })
		).toBeTruthy();

		current = countResponse(2);
		await act(async () => {
			window.dispatchEvent(new Event(ACCESS_REQUESTS_CHANGED_EVENT));
		});
		expect(
			await screen.findByRole("link", { name: /2 pending access requests — review/i })
		).toBeTruthy();
	});

	it("caps the visible badge at 99+ while keeping the exact count in the label", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				json: () => Promise.resolve(countResponse(150)),
			})
		);
		render(<AccessRequestsNavIndicator workspaceSlug="projektor" />);
		const link = await screen.findByRole("link", { name: /150 pending access requests/i });
		expect(link.textContent).toBe("99+");
	});
});
