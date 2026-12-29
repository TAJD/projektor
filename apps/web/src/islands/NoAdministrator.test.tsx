import { render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProjectList from "./ProjectList";

function mockMe(needsAdministrator: boolean) {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockImplementation((url: string) =>
			Promise.resolve(
				String(url).includes("/auth/me")
					? {
							ok: true,
							json: () => Promise.resolve({ user: { email: "a@b.test" }, needsAdministrator }),
						}
					: { ok: false, status: 403, json: () => Promise.resolve({}) }
			)
		)
	);
}

describe("ProjectList on an instance with no administrator", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("says how to add one instead of showing a load error", async () => {
		mockMe(true);
		render(<ProjectList />);
		expect(await screen.findByText("No administrator yet")).toBeTruthy();
		expect(screen.getByText(/INSERT OR IGNORE INTO deployment_admins/)).toBeTruthy();
		expect(screen.queryByText(/Failed to load/)).toBeNull();
		// ADMIN_EMAILS does nothing once the list has been seeded, even if later emptied.
		expect(screen.queryByText(/ADMIN_EMAILS/)).toBeNull();
	});

	it("is not shown otherwise", async () => {
		mockMe(false);
		render(<ProjectList />);
		expect(await screen.findByText(/Failed to load/)).toBeTruthy();
		expect(screen.queryByText("No administrator yet")).toBeNull();
	});
});
