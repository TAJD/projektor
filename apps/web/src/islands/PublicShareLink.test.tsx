import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PublicShareLink } from "./PublicShareLink";

function stubFetch() {
	const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
		const body =
			init?.method === "DELETE"
				? { ok: true }
				: { token: "tok", url: "/share/tok", expiresAt: 1800000000 };
		return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

function callsFor(fetchMock: ReturnType<typeof stubFetch>, method: string) {
	return fetchMock.mock.calls.filter(([, init]) => (init as RequestInit)?.method === method);
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("PublicShareLink", () => {
	it("POSTs to the given endpoint and shows the link with a copy control", async () => {
		const fetchMock = stubFetch();
		render(<PublicShareLink endpoint="/api/things/1/share" />);

		fireEvent.click(screen.getByRole("button", { name: "Share" }));

		const input = (await screen.findByLabelText("Share link")) as HTMLInputElement;
		expect(input.value).toBe(`${window.location.origin}/share/tok`);
		expect(screen.getByRole("button", { name: "Copy share link" })).toBeTruthy();
		const posts = callsFor(fetchMock, "POST");
		expect(posts).toHaveLength(1);
		expect(String(posts[0][0])).toContain("/api/things/1/share");
	});

	it("Revoke issues DELETE and clears the active state", async () => {
		const fetchMock = stubFetch();
		render(<PublicShareLink endpoint="/api/things/1/share" revocable activeUntil={1800000000} />);

		expect(screen.getByText(/Public link active until/).textContent).toMatch(
			/until [A-Z][a-z]{2} \d{1,2}, \d{4}$/
		);
		fireEvent.click(screen.getByRole("button", { name: "Revoke" }));

		await waitFor(() => expect(screen.queryByText(/Public link active until/)).toBeNull());
		expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
		const deletes = callsFor(fetchMock, "DELETE");
		expect(deletes).toHaveLength(1);
		expect(String(deletes[0][0])).toContain("/api/things/1/share");
	});

	it("offers Revoke after creating a link when revocable", async () => {
		stubFetch();
		render(<PublicShareLink endpoint="/api/things/1/share" revocable />);

		fireEvent.click(screen.getByRole("button", { name: "Share" }));

		expect(await screen.findByText(/Public link active until/)).toBeTruthy();
		expect(screen.getByRole("button", { name: "Revoke" })).toBeTruthy();
	});

	it("shows no active-until text or Revoke when not revocable", () => {
		render(<PublicShareLink endpoint="/api/things/1/share" activeUntil={1800000000} />);
		expect(screen.queryByText(/Public link active until/)).toBeNull();
		expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
	});
});
