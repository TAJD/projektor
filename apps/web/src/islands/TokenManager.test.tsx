// TokenManager island — mock-fetch tests.
//
// TokenManager requires a workspaceSlug prop; without it, it renders a "No
// workspace configured." fallback immediately. When the slug is present it
// fetches the workspace info and token list via apiFetch (→ global fetch).
// The pattern: provide workspaceSlug prop, override the stub, await findBy*.
import { buildMcpAddCommandMultiline } from "@projektor/types";
import { fireEvent, render, screen } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import { renderUiError } from "../i18n";
import TokenManager, { validateExpiryDays } from "./TokenManager";

const TOKEN = {
	id: "t1",
	name: "Claude agent",
	scopes: ["read", "write"],
	lastUsedAt: null,
	expiresAt: null,
	createdAt: 1000,
	ownerName: "Ada Lovelace",
	ownerEmail: "ada@example.com",
};

function mockFetchTokens(tokens: readonly (typeof TOKEN)[] = [TOKEN]) {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockImplementation((url: string) => {
			const u = String(url);
			if (u.includes("/tokens")) {
				return Promise.resolve({ ok: true, json: () => Promise.resolve(tokens) });
			}
			if (u.includes("/mcp-info")) {
				return Promise.resolve({
					ok: true,
					json: () => Promise.resolve({ mcpAddCommandTemplate: null }),
				});
			}
			// workspace info
			return Promise.resolve({ ok: true, json: () => Promise.resolve({ id: "w1" }) });
		})
	);
}

describe("TokenManager", () => {
	it("shows 'No workspace configured.' when workspaceSlug prop is absent", () => {
		render(<TokenManager />);
		expect(screen.getByText(/No workspace configured/i)).toBeTruthy();
	});

	it("renders loading state while tokens are being fetched", () => {
		vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise(() => {})));
		render(<TokenManager workspaceSlug="my-ws" />);
		expect(screen.getByText(/Loading tokens/i)).toBeTruthy();
	});

	it("renders token names after fetch resolves", async () => {
		mockFetchTokens([TOKEN]);
		render(<TokenManager workspaceSlug="my-ws" />);
		expect(await screen.findAllByText("Claude agent")).not.toHaveLength(0);
	});

	it("shows each token's scope, in the table and the card (PROJ-1324)", async () => {
		mockFetchTokens([
			TOKEN,
			{ ...TOKEN, id: "t2", scopes: ["read"] },
			{ ...TOKEN, id: "t3", scopes: ["*"] },
		]);
		render(<TokenManager workspaceSlug="my-ws" />);
		for (const scope of ["Read + Write", "Read-only", "Full access (*)"]) {
			expect(await screen.findAllByText(scope)).toHaveLength(2);
		}
	});

	it("renders a mobile-card fallback alongside the desktop table", async () => {
		mockFetchTokens([TOKEN]);
		render(<TokenManager workspaceSlug="my-ws" />);
		// Desktop table + mobile card both render (CSS hides one per viewport;
		// jsdom doesn't evaluate CSS, see apps/web/src/test/viewport.ts).
		expect((await screen.findAllByText("Claude agent")).length).toBe(2);
	});

	it("shows who owns each token, in the table and the card", async () => {
		mockFetchTokens([TOKEN]);
		render(<TokenManager workspaceSlug="my-ws" />);
		expect(await screen.findAllByText("Ada Lovelace")).toHaveLength(2);
		expect(screen.getAllByText("ada@example.com")).toHaveLength(2);
	});

	it("shows empty state when no tokens exist", async () => {
		mockFetchTokens([]);
		render(<TokenManager workspaceSlug="my-ws" />);
		expect(await screen.findByText(/No API tokens yet/i)).toBeTruthy();
	});

	it("shows '+ New token' button in the header row", async () => {
		mockFetchTokens([]);
		render(<TokenManager workspaceSlug="my-ws" />);
		await screen.findByText(/No API tokens yet/i);
		expect(screen.getByRole("button", { name: /New token/i })).toBeTruthy();
	});

	it("reveals the create form when '+ New token' is clicked", async () => {
		mockFetchTokens([]);
		render(<TokenManager workspaceSlug="my-ws" />);
		await screen.findByText(/No API tokens yet/i);

		fireEvent.click(screen.getByRole("button", { name: /New token/i }));
		expect(await screen.findByText("New API token")).toBeTruthy();
		expect(screen.getByRole("button", { name: /Create token/i })).toBeTruthy();
	});

	it("mcpAddCommandMultiline puts flags first and ends them with -- before the name/url (PROJ-620, PROJ-978)", () => {
		const command = buildMcpAddCommandMultiline({
			workspaceSlug: "my-ws",
			mcpUrl: "https://example.com/mcp/w1",
			token: "tok123",
		});
		expect(command).toBe(
			[
				"claude mcp add --transport http \\",
				'  --header "Authorization: Bearer tok123" \\',
				'  --header "X-Workspace-Slug: my-ws" \\',
				'  -- projektor "https://example.com/mcp/w1"',
			].join("\n")
		);
	});
});

// GOV.UK number-input pattern: the expiry field is free text (inputmode="numeric"), so
// validation is ours — an unparseable value must never silently mean the default.
describe("validateExpiryDays", () => {
	it("holds a value to the workspace limit", () => {
		expect(validateExpiryDays("30", 30)).toBeNull();
		expect(renderUiError(validateExpiryDays("31", 30))).toMatch(/between 1 and 30/);
	});

	it("accepts blank (the workspace limit) and whole days in range", () => {
		expect(validateExpiryDays("")).toBeNull();
		expect(validateExpiryDays(" 90 ")).toBeNull();
		expect(validateExpiryDays("1")).toBeNull();
		expect(validateExpiryDays("365")).toBeNull();
	});

	it("rejects non-numbers, decimals and out-of-range values with a message", () => {
		expect(renderUiError(validateExpiryDays("abc"))).toMatch(/whole number of days/);
		expect(renderUiError(validateExpiryDays("1e3"))).toMatch(/whole number of days/);
		expect(renderUiError(validateExpiryDays("2.5"))).toMatch(/whole number of days/);
		expect(renderUiError(validateExpiryDays("0"))).toMatch(/between 1 and 365/);
		expect(renderUiError(validateExpiryDays("400"))).toMatch(/between 1 and 365/);
	});
});

describe("expiry field", () => {
	it("is a text input with a numeric keypad, not type=number", async () => {
		mockFetchTokens();
		render(<TokenManager workspaceSlug="ws" />);
		fireEvent.click(await screen.findByRole("button", { name: /New token/i }));
		const field = screen.getByLabelText(/Expires in/i) as HTMLInputElement;
		expect(field.type).toBe("text");
		expect(field.getAttribute("inputmode")).toBe("numeric");
	});

	it("shows an error instead of creating a default-length token from bad input", async () => {
		mockFetchTokens();
		render(<TokenManager workspaceSlug="ws" />);
		fireEvent.click(await screen.findByRole("button", { name: /New token/i }));
		fireEvent.input(screen.getByLabelText(/^Name/), { target: { value: "ci" } });
		fireEvent.input(screen.getByLabelText(/Expires in/i), { target: { value: "ninety" } });
		const posts = () =>
			(fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(
				(c) => (c[1] as RequestInit | undefined)?.method === "POST"
			);
		fireEvent.submit(screen.getByLabelText(/Expires in/i).closest("form") as HTMLFormElement);
		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(screen.getByRole("alert").textContent).toMatch(/whole number of days/);
		expect(posts()).toHaveLength(0);
	});

	it("presents a new token with a client-neutral connect hint", async () => {
		const created = {
			id: "t2",
			token: "pk_abc",
			name: "ci",
			scopes: ["read"],
			expiresAt: null,
		};
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string, init?: RequestInit) => {
				const u = String(url);
				if (u.includes("/tokens") && init?.method === "POST") {
					return Promise.resolve({ ok: true, json: () => Promise.resolve(created) });
				}
				if (u.includes("/tokens")) {
					return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
				}
				if (u.includes("/mcp-info")) {
					return Promise.resolve({
						ok: true,
						json: () => Promise.resolve({ mcpAddCommandTemplate: null }),
					});
				}
				return Promise.resolve({ ok: true, json: () => Promise.resolve({ id: "w1" }) });
			})
		);
		render(<TokenManager workspaceSlug="ws" />);
		fireEvent.click(await screen.findByRole("button", { name: /New token/i }));
		fireEvent.input(screen.getByLabelText(/^Name/), { target: { value: "ci" } });
		fireEvent.submit(screen.getByLabelText(/^Name/).closest("form") as HTMLFormElement);
		expect(await screen.findByText(/Connect with this token/i)).toBeTruthy();
		expect(screen.getByText(/add the same MCP server URL/i)).toBeTruthy();
		expect(screen.queryByText(/Connect to Claude/i)).toBeNull();
	});
});

describe("token limits", () => {
	const LIMITS = {
		maxTokenLifetimeDays: 45,
		credentialLapseDays: 14,
		lapseEnforced: true,
		canEdit: true,
	};
	const day = 86400;
	const listed = {
		...TOKEN,
		expiresAt: Math.floor(Date.now() / 1000) + 40 * day,
		lapsesAt: Math.floor(Date.now() / 1000) - day,
	};

	function mockLimits(limits: typeof LIMITS | null) {
		const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
			const u = String(url);
			const reply = (body: unknown) =>
				Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
			if (u.includes("/credential-limits")) {
				return reply(init?.method === "PATCH" ? {} : limits);
			}
			if (u.includes("/tokens")) return reply([listed]);
			return reply({ id: "w1", mcpAddCommandTemplate: null });
		});
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	}

	const patches = (fetchMock: ReturnType<typeof mockLimits>) =>
		fetchMock.mock.calls.filter((c) => c[1]?.method === "PATCH");

	it("shows the lapse apart from the expiry, on the table and the card", async () => {
		mockLimits(LIMITS);
		render(<TokenManager workspaceSlug="ws" />);
		expect(await screen.findAllByText("Lapsed")).toHaveLength(2);
		expect(screen.getByText(/lapses on the date shown/i)).toBeTruthy();
	});

	it("shows the workspace limit beside the expiry field and enforces it", async () => {
		mockLimits(LIMITS);
		render(<TokenManager workspaceSlug="ws" />);
		await screen.findByText("Token limits");
		fireEvent.click(screen.getByRole("button", { name: /New token/i }));
		expect(screen.getByText(/The workspace limit is 45 days/)).toBeTruthy();
		fireEvent.input(screen.getByLabelText(/^Name/), { target: { value: "ci" } });
		fireEvent.input(screen.getByLabelText(/Expires in/i), { target: { value: "46" } });
		fireEvent.submit(screen.getByLabelText(/Expires in/i).closest("form") as HTMLFormElement);
		expect((await screen.findByRole("alert")).textContent).toMatch(/between 1 and 45/);
	});

	it("lets an owner save both settings", async () => {
		const fetchMock = mockLimits(LIMITS);
		render(<TokenManager workspaceSlug="ws" />);
		const lifetime = await screen.findByLabelText(/Longest token lifetime/);
		fireEvent.input(lifetime, { target: { value: "20" } });
		fireEvent.submit(lifetime.closest("form") as HTMLFormElement);
		expect(await screen.findByText("Saved.")).toBeTruthy();
		expect(JSON.parse(patches(fetchMock)[0][1]?.body as string)).toEqual({
			maxTokenLifetimeDays: 20,
			credentialLapseDays: 14,
		});
	});

	it("sends nothing for a value out of range", async () => {
		const fetchMock = mockLimits(LIMITS);
		render(<TokenManager workspaceSlug="ws" />);
		const lapse = await screen.findByLabelText(/without a sign-in/);
		fireEvent.input(lapse, { target: { value: "91" } });
		fireEvent.submit(lapse.closest("form") as HTMLFormElement);
		expect((await screen.findByRole("alert")).textContent).toMatch(/from 1 to 90/);
		expect(patches(fetchMock)).toHaveLength(0);
	});

	it("shows an admin the values with nothing to edit", async () => {
		mockLimits({ ...LIMITS, canEdit: false });
		render(<TokenManager workspaceSlug="ws" />);
		expect(await screen.findByText("Only an owner can change these.")).toBeTruthy();
		expect(screen.getByText("45")).toBeTruthy();
		expect(screen.queryByRole("button", { name: /Save limits/ })).toBeNull();
	});

	it("says nothing lapses where Access is not set up", async () => {
		mockLimits({ ...LIMITS, lapseEnforced: false });
		render(<TokenManager workspaceSlug="ws" />);
		expect(await screen.findByText(/Nothing lapses on this deployment/)).toBeTruthy();
	});
});
