import { act, render, screen } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import { ACCESS_REQUESTS_CHANGED_EVENT } from "../utils/access-requests";
import AccessRequestsNavIndicator from "./AccessRequestsNavIndicator";

const REQUEST = {
	id: "req-1",
	email: "alice@example.com",
	name: "Alice",
	message: null,
	createdAt: 1_700_000_000,
};

function page(count: number, nextCursor: string | null = null) {
	return {
		items: Array.from({ length: count }, (_, i) => ({ ...REQUEST, id: `req-${i}` })),
		nextCursor,
	};
}

describe("AccessRequestsNavIndicator", () => {
	it("shows the pending count for an owner and links to the review tab", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(page(2)) })
		);
		render(<AccessRequestsNavIndicator workspaceSlug="projektor" />);

		const link = await screen.findByRole("link", {
			name: /2 pending access requests — review/i,
		});
		expect(link.getAttribute("href")).toBe("/settings/groups#access-requests");
		expect(link.textContent).toBe("2");
	});

	it("renders nothing when there are no pending requests", async () => {
		const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(page(0)) });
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

	it("updates on the access-requests-changed event", async () => {
		let current = page(1);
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

		current = page(2);
		await act(async () => {
			window.dispatchEvent(new Event(ACCESS_REQUESTS_CHANGED_EVENT));
		});
		expect(
			await screen.findByRole("link", { name: /2 pending access requests — review/i })
		).toBeTruthy();
	});
});
