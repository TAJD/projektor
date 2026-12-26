import { fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import { PUBLIC_VIEWER_EMAIL } from "../utils/public-viewer";
import PersonalTokens from "./PersonalTokens";

const MINE = {
	id: "mine",
	name: "laptop",
	scopes: ["read"],
	createdAt: 1000,
	lastUsedAt: null,
	expiresAt: 2000,
};
const THEIRS = {
	...MINE,
	id: "theirs",
	name: "ci runner",
	ownerName: "Sam Field",
	ownerEmail: "sam@example.com",
};

interface Api {
	email?: string;
	deploymentAdmin?: boolean;
	mine?: object[];
	pages?: Array<{ items: object[]; nextCursor: string | null }>;
	/** Request lines that answer 500. */
	failing?: string[];
}

function mockApi({
	email = "me@example.com",
	deploymentAdmin = false,
	mine = [MINE],
	pages = [{ items: [THEIRS], nextCursor: null }],
	failing = [],
}: Api = {}) {
	const calls: string[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn().mockImplementation((url: string, init?: RequestInit) => {
			const [path, query] = String(url).split("?");
			const line = `${init?.method ?? "GET"} ${path}`;
			calls.push(query ? `${line}?${query}` : line);
			const body =
				path === "/auth/me"
					? { user: { email }, deploymentAdmin }
					: line === "GET /auth/tokens"
						? mine
						: line === "GET /auth/admin/tokens"
							? pages[query ? 1 : 0]
							: { ok: true };
			const failed = failing.includes(line);
			return Promise.resolve({
				ok: !failed,
				status: failed ? 500 : 200,
				statusText: "",
				json: () => Promise.resolve(failed ? { error: "boom" } : body),
			});
		})
	);
	return calls;
}

const section = async (name: string) =>
	within((await screen.findByRole("heading", { name })).closest("section") as HTMLElement);

const mine = () => section("Your personal tokens");
const everyone = () => section("Everyone's personal tokens");

/** The table and the phone cards both render; either button does the same. */
async function pressRevoke(list: Awaited<ReturnType<typeof mine>>, name: string) {
	fireEvent.click((await list.findAllByRole("button", { name }))[0]);
}

function confirm() {
	const dialog = within(screen.getByRole("dialog"));
	fireEvent.click(dialog.getByRole("button", { name: "Revoke" }));
}

describe("PersonalTokens", () => {
	it("lists my tokens, says where they work, and shows no admin list", async () => {
		const calls = mockApi();
		render(<PersonalTokens workspaceSlug="ws" />);

		const list = await mine();
		expect(await list.findAllByText("laptop")).toHaveLength(2);
		expect(list.getByText(/work in all of your workspaces/)).toBeTruthy();
		expect(screen.queryByText("Everyone's personal tokens")).toBeNull();
		expect(calls).not.toContain("GET /auth/admin/tokens");
	});

	it("says so when I have none", async () => {
		mockApi({ mine: [] });
		render(<PersonalTokens workspaceSlug="ws" />);

		expect(await (await mine()).findByText("No personal tokens.")).toBeTruthy();
	});

	it("shows nothing to the public viewer", async () => {
		const calls = mockApi({ email: PUBLIC_VIEWER_EMAIL });
		const { container } = render(<PersonalTokens workspaceSlug="ws" />);

		await waitFor(() => expect(calls).toContain("GET /auth/me"));
		await new Promise((resolve) => setTimeout(resolve));
		expect(container.textContent).toBe("");
	});

	it("revokes my token only after confirmation", async () => {
		const calls = mockApi();
		render(<PersonalTokens workspaceSlug="ws" />);
		const list = await mine();

		await pressRevoke(list, "Revoke laptop");
		expect(calls).not.toContain("DELETE /auth/tokens/mine");
		confirm();

		expect(await list.findByText("No personal tokens.")).toBeTruthy();
		expect(calls).toContain("DELETE /auth/tokens/mine");
	});

	it("keeps the token and reports a failed revoke", async () => {
		mockApi({ failing: ["DELETE /auth/tokens/mine"] });
		render(<PersonalTokens workspaceSlug="ws" />);
		const list = await mine();

		await pressRevoke(list, "Revoke laptop");
		confirm();

		expect(await within(screen.getByRole("dialog")).findByText(/boom/)).toBeTruthy();
		expect(list.getAllByText("laptop")).toHaveLength(2);
	});

	it("reports a list that fails to load and can retry", async () => {
		const calls = mockApi({ failing: ["GET /auth/tokens"] });
		render(<PersonalTokens workspaceSlug="ws" />);
		const list = await mine();

		expect(await list.findByText(/Failed to load tokens/)).toBeTruthy();
		const before = calls.length;
		fireEvent.click(list.getByRole("button", { name: "Retry" }));
		await waitFor(() => expect(calls.length).toBeGreaterThan(before));
	});

	it("shows a deployment admin each owner, and revokes through the admin route", async () => {
		const calls = mockApi({ deploymentAdmin: true });
		render(<PersonalTokens workspaceSlug="ws" />);
		const list = await everyone();

		expect(await list.findAllByText("sam@example.com")).toHaveLength(2);
		expect(list.getAllByText("Sam Field")).toHaveLength(2);
		await pressRevoke(list, "Revoke ci runner of sam@example.com");
		expect(screen.getByRole("dialog").textContent).toContain("belongs to sam@example.com");
		confirm();

		expect(await list.findByText("No personal tokens.")).toBeTruthy();
		expect(calls).toContain("DELETE /auth/admin/tokens/theirs");
	});

	it("loads more of the admin list and drops a revoked token from both lists", async () => {
		mockApi({
			deploymentAdmin: true,
			pages: [
				{ items: [THEIRS], nextCursor: "1000:theirs" },
				{ items: [{ ...MINE, ownerName: "Me", ownerEmail: "me@example.com" }], nextCursor: null },
			],
		});
		render(<PersonalTokens workspaceSlug="ws" />);
		const list = await everyone();

		fireEvent.click(await list.findByRole("button", { name: "Load more" }));
		await pressRevoke(list, "Revoke laptop of me@example.com");
		confirm();

		expect(await (await mine()).findByText("No personal tokens.")).toBeTruthy();
		expect(list.queryByText("laptop")).toBeNull();
		expect(list.getAllByText("ci runner")).toHaveLength(2);
		expect(list.queryByRole("button", { name: "Load more" })).toBeNull();
	});

	it("says so when the admin list is empty or fails", async () => {
		mockApi({ deploymentAdmin: true, pages: [{ items: [], nextCursor: null }] });
		const { unmount } = render(<PersonalTokens workspaceSlug="ws" />);
		expect(await (await everyone()).findByText("No personal tokens.")).toBeTruthy();
		unmount();

		mockApi({ deploymentAdmin: true, failing: ["GET /auth/admin/tokens"] });
		render(<PersonalTokens workspaceSlug="ws" />);
		expect(await (await everyone()).findByText(/Failed to load tokens/)).toBeTruthy();
	});
});
