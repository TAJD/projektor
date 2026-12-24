import { fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountMenu } from "./AccountMenu";

function stubMeFetch(outcome: { ok: true; name: string; email: string } | { ok: false }) {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockImplementation((url: string) => {
			if (String(url).includes("/auth/me")) {
				if (!outcome.ok) return Promise.reject(new Error("network down"));
				return Promise.resolve({
					ok: true,
					json: () =>
						Promise.resolve({ user: { id: "u1", name: outcome.name, email: outcome.email } }),
				});
			}
			return Promise.reject(new Error(`unexpected fetch: ${url}`));
		})
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("AccountMenu — loading and error states", () => {
	it("shows a disabled, labeled placeholder while /auth/me is loading", () => {
		vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise(() => {})));
		render(<AccountMenu />);
		const trigger = screen.getByRole("button", { name: "Loading account" });
		expect(trigger).toBeTruthy();
		expect(trigger.hasAttribute("disabled")).toBe(true);
	});

	it("falls back to a plain Log in link when /auth/me fails", async () => {
		stubMeFetch({ ok: false });
		render(<AccountMenu />);
		const link = await screen.findByRole("link", { name: "Log in" });
		expect(link.getAttribute("href")).toBe("/auth/login");
		expect(screen.queryByRole("button")).toBeNull();
	});
});

describe("AccountMenu — signed-in state", () => {
	it("shows the signed-in user's name on the trigger once loaded", async () => {
		stubMeFetch({ ok: true, name: "Jane Doe", email: "jane@example.com" });
		render(<AccountMenu />);
		expect(await screen.findByRole("button", { name: /Jane Doe/ })).toBeTruthy();
	});

	it("opens an accessible menu with Refresh session and Log out", async () => {
		stubMeFetch({ ok: true, name: "Jane Doe", email: "jane@example.com" });
		render(<AccountMenu />);
		const trigger = await screen.findByRole("button", { name: /Jane Doe/ });

		fireEvent.click(trigger);

		expect(trigger.getAttribute("aria-expanded")).toBe("true");
		const menu = screen.getByRole("menu", { name: "Account" });
		expect(menu).toBeTruthy();

		const refresh = screen.getByRole("menuitem", { name: "Refresh session" });
		expect(refresh.getAttribute("href")).toBe(
			`/auth/login?redirect_url=${encodeURIComponent(window.location.href)}`
		);

		const logout = screen.getByRole("menuitem", { name: "Log out" });
		expect(logout.getAttribute("href")).toBe("/cdn-cgi/access/logout");
	});

	it("portals the menu onto document.body with fixed positioning", async () => {
		stubMeFetch({ ok: true, name: "Jane Doe", email: "jane@example.com" });
		render(<AccountMenu />);
		fireEvent.click(await screen.findByRole("button", { name: /Jane Doe/ }));

		const menu = screen.getByRole("menu", { name: "Account" });
		expect(menu.closest("[style]")?.parentElement).toBe(document.body);
		const popover = menu.parentElement as HTMLElement;
		expect(popover.style.position).toBe("fixed");
	});

	it("closes on Escape and returns focus to the trigger", async () => {
		stubMeFetch({ ok: true, name: "Jane Doe", email: "jane@example.com" });
		render(<AccountMenu />);
		const trigger = await screen.findByRole("button", { name: /Jane Doe/ });
		fireEvent.click(trigger);
		expect(screen.getByRole("menu", { name: "Account" })).toBeTruthy();

		fireEvent.keyDown(document, { key: "Escape" });

		expect(screen.queryByRole("menu")).toBeNull();
		expect(document.activeElement).toBe(trigger);
	});

	it("closes on an outside click", async () => {
		stubMeFetch({ ok: true, name: "Jane Doe", email: "jane@example.com" });
		render(<AccountMenu />);
		fireEvent.click(await screen.findByRole("button", { name: /Jane Doe/ }));
		expect(screen.getByRole("menu", { name: "Account" })).toBeTruthy();

		fireEvent.mouseDown(document.body);

		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("does not close on a click inside the menu itself", async () => {
		stubMeFetch({ ok: true, name: "Jane Doe", email: "jane@example.com" });
		render(<AccountMenu />);
		fireEvent.click(await screen.findByRole("button", { name: /Jane Doe/ }));
		const menu = screen.getByRole("menu", { name: "Account" });

		fireEvent.mouseDown(menu);

		expect(screen.getByRole("menu", { name: "Account" })).toBeTruthy();
	});
});

describe("AccountMenu — density and sidebar preferences (PROJ-760)", () => {
	beforeEach(() => {
		localStorage.clear();
		document.documentElement.removeAttribute("data-density");
		document.documentElement.removeAttribute("data-sidebar");
	});

	it("defaults to Comfortable and Expanded when no prefs are stored yet", async () => {
		stubMeFetch({ ok: true, name: "Jane Doe", email: "jane@example.com" });
		render(<AccountMenu />);
		fireEvent.click(await screen.findByRole("button", { name: /Jane Doe/ }));

		expect(screen.getByRole("button", { name: "Comfortable" }).getAttribute("aria-pressed")).toBe(
			"true"
		);
		expect(screen.getByRole("button", { name: "Expanded" }).getAttribute("aria-pressed")).toBe(
			"true"
		);
	});

	it("persists Compact density and applies it to the document immediately", async () => {
		stubMeFetch({ ok: true, name: "Jane Doe", email: "jane@example.com" });
		render(<AccountMenu />);
		fireEvent.click(await screen.findByRole("button", { name: /Jane Doe/ }));

		fireEvent.click(screen.getByRole("button", { name: "Compact" }));

		expect(document.documentElement.getAttribute("data-density")).toBe("compact");
		expect(JSON.parse(localStorage.getItem("prefs") ?? "{}").density).toBe("compact");
	});

	it("persists a collapsed sidebar and applies it to the document immediately", async () => {
		stubMeFetch({ ok: true, name: "Jane Doe", email: "jane@example.com" });
		render(<AccountMenu />);
		fireEvent.click(await screen.findByRole("button", { name: /Jane Doe/ }));

		fireEvent.click(screen.getByRole("button", { name: "Collapsed" }));

		expect(document.documentElement.getAttribute("data-sidebar")).toBe("collapsed");
		expect(JSON.parse(localStorage.getItem("prefs") ?? "{}").sidebar).toBe("collapsed");
	});

	it("preserves an existing dark theme when switching to Compact, and flips aria-pressed on the sibling button", async () => {
		localStorage.setItem(
			"prefs",
			JSON.stringify({ theme: "dark", density: "comfortable", sidebar: "expanded" })
		);
		stubMeFetch({ ok: true, name: "Jane Doe", email: "jane@example.com" });
		render(<AccountMenu />);
		fireEvent.click(await screen.findByRole("button", { name: /Jane Doe/ }));

		fireEvent.click(screen.getByRole("button", { name: "Compact" }));

		expect(JSON.parse(localStorage.getItem("prefs") ?? "{}").theme).toBe("dark");
		expect(screen.getByRole("button", { name: "Compact" }).getAttribute("aria-pressed")).toBe(
			"true"
		);
		expect(screen.getByRole("button", { name: "Comfortable" }).getAttribute("aria-pressed")).toBe(
			"false"
		);
	});
});

describe("AccountMenu — first-sign-in display name prompt and profile editing", () => {
	it("offers 'What should we call you?' when needsDisplayName is true and saves a chosen name", async () => {
		const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
			if (String(url).includes("/auth/me") && init?.method === "PATCH") {
				return Promise.resolve({
					ok: true,
					json: () =>
						Promise.resolve({
							user: { id: "u1", email: "opaque123@example.com", name: "Ayşe" },
							needsDisplayName: false,
						}),
				});
			}
			if (String(url).includes("/auth/me")) {
				return Promise.resolve({
					ok: true,
					json: () =>
						Promise.resolve({
							user: { id: "u1", email: "opaque123@example.com", name: "opaque123" },
							needsDisplayName: true,
						}),
				});
			}
			return Promise.reject(new Error(`unexpected fetch: ${url}`));
		});
		vi.stubGlobal("fetch", fetchMock);

		render(<AccountMenu />);
		expect(await screen.findByRole("dialog", { name: "What should we call you?" })).toBeTruthy();
		expect(screen.getByText(/comments and activity/i)).toBeTruthy();

		const input = screen.getByLabelText("Display name");
		fireEvent.input(input, { target: { value: "Ayşe" } });
		fireEvent.submit(input.closest("form") as HTMLFormElement);

		expect(await screen.findByRole("button", { name: /Ayşe/ })).toBeTruthy();
		expect(screen.queryByRole("dialog")).toBeNull();

		const patchCall = fetchMock.mock.calls.find(
			(c) =>
				String(c[0]).includes("/auth/me") && (c[1] as RequestInit | undefined)?.method === "PATCH"
		);
		expect(JSON.parse(String((patchCall?.[1] as RequestInit | undefined)?.body))).toEqual({
			name: "Ayşe",
		});
	});

	it("persists skip on 'Skip for now' and retains the fallback name", async () => {
		const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
			if (String(url).includes("/auth/me") && init?.method === "PATCH") {
				return Promise.resolve({
					ok: true,
					json: () =>
						Promise.resolve({
							user: { id: "u1", email: "alias@example.com", name: "alias" },
							needsDisplayName: false,
						}),
				});
			}
			if (String(url).includes("/auth/me")) {
				return Promise.resolve({
					ok: true,
					json: () =>
						Promise.resolve({
							user: { id: "u1", email: "alias@example.com", name: "alias" },
							needsDisplayName: true,
						}),
				});
			}
			return Promise.reject(new Error(`unexpected fetch: ${url}`));
		});
		vi.stubGlobal("fetch", fetchMock);

		render(<AccountMenu />);
		expect(await screen.findByRole("dialog", { name: "What should we call you?" })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));

		await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(screen.getByRole("button", { name: /alias/ })).toBeTruthy();

		const patchCall = fetchMock.mock.calls.find(
			(c) =>
				String(c[0]).includes("/auth/me") && (c[1] as RequestInit | undefined)?.method === "PATCH"
		);
		expect(JSON.parse(String((patchCall?.[1] as RequestInit | undefined)?.body))).toEqual({
			skip: true,
		});
	});

	it("allows editing the display name anytime from the account menu", async () => {
		const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
			if (String(url).includes("/auth/me") && init?.method === "PATCH") {
				return Promise.resolve({
					ok: true,
					json: () =>
						Promise.resolve({
							user: { id: "u1", email: "jane@example.com", name: "Sam" },
							needsDisplayName: false,
						}),
				});
			}
			if (String(url).includes("/auth/me")) {
				return Promise.resolve({
					ok: true,
					json: () =>
						Promise.resolve({
							user: { id: "u1", email: "jane@example.com", name: "Jane Doe" },
							needsDisplayName: false,
						}),
				});
			}
			return Promise.reject(new Error(`unexpected fetch: ${url}`));
		});
		vi.stubGlobal("fetch", fetchMock);

		render(<AccountMenu />);
		fireEvent.click(await screen.findByRole("button", { name: /Jane Doe/ }));
		expect(screen.queryByRole("dialog")).toBeNull();

		fireEvent.click(screen.getByRole("menuitem", { name: "Edit display name" }));
		expect(await screen.findByRole("dialog", { name: "Edit display name" })).toBeTruthy();
		const input = screen.getByLabelText("Display name") as HTMLInputElement;
		expect(input.value).toBe("Jane Doe");

		fireEvent.input(input, { target: { value: "Sam" } });
		fireEvent.submit(input.closest("form") as HTMLFormElement);

		expect(await screen.findByRole("button", { name: /Sam/ })).toBeTruthy();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("portals the display-name prompt onto document.body, outside the account menu and top bar", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				json: () =>
					Promise.resolve({
						user: { id: "u1", email: "opaque123@example.com", name: "opaque123" },
						needsDisplayName: true,
					}),
			})
		);

		const { container } = render(<AccountMenu />);
		const dialog = await screen.findByRole("dialog", { name: "What should we call you?" });

		// The top bar gets a transform when it hides on scroll, which would become
		// the containing block for a fixed descendant; the dialog must not live in it.
		expect(dialog.closest(".account-menu")).toBeNull();
		expect(container.contains(dialog)).toBe(false);
		expect(dialog.parentElement?.parentElement).toBe(document.body);

		await vi.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
		expect(document.body.style.overflow).toBe("hidden");
	});

	it("shows the server's reason when the display name is rejected", async () => {
		const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
			if (String(url).includes("/auth/me") && init?.method === "PATCH") {
				return Promise.resolve({
					ok: false,
					status: 400,
					json: () =>
						Promise.resolve({
							error: {
								formErrors: ["Display name must contain at least one visible character"],
								fieldErrors: {
									name: ["Display name must contain at least one visible character"],
								},
							},
						}),
				});
			}
			if (String(url).includes("/auth/me")) {
				return Promise.resolve({
					ok: true,
					json: () =>
						Promise.resolve({
							user: { id: "u1", email: "opaque123@example.com", name: "opaque123" },
							needsDisplayName: true,
						}),
				});
			}
			return Promise.reject(new Error(`unexpected fetch: ${url}`));
		});
		vi.stubGlobal("fetch", fetchMock);

		render(<AccountMenu />);
		await screen.findByRole("dialog", { name: "What should we call you?" });
		const input = screen.getByLabelText("Display name");
		fireEvent.input(input, { target: { value: "Ada" } });
		fireEvent.submit(input.closest("form") as HTMLFormElement);

		expect(
			await screen.findByText("Display name must contain at least one visible character")
		).toBeTruthy();
	});
});
