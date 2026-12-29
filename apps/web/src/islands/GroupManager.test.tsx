// GroupManager island — mock-fetch tests for the group rename control.
//
// The detail editor is admin-only, so the workspace stub reports currentUserRole
// "owner". Clicking the group name in the table opens the editor; the name input
// is seeded from the fetched detail.
import { fireEvent, render, screen, within } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n/client";
import { resetLocalesForTests } from "../i18n/locales";
import { resetI18nForTests } from "../i18n/runtime";
import GroupManager from "./GroupManager";

const GROUP = {
	id: "g1",
	name: "Engineering",
	description: null,
	memberCount: 1,
	grantCount: 1,
};

const DETAIL = {
	...GROUP,
	members: [{ userId: "u1", email: "alice@example.com", name: "Alice" }],
	grants: [{ projectId: "p1", projectName: "Apollo", projectKey: "APO", role: "member" }],
};

function mockFetch() {
	const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
		const u = String(url);
		const json = (body: unknown) =>
			Promise.resolve({ ok: true, json: () => Promise.resolve(body) });

		if (u.includes("/groups/g1")) {
			if (init?.method === "PATCH") return json({ ...DETAIL, name: "Platform" });
			return json(DETAIL);
		}
		if (u.includes("/member-groups")) return json([]);
		if (u.includes("/groups")) return json([GROUP]);
		if (u.includes("/api/projects")) return json([{ id: "p1", name: "Apollo", key: "APO" }]);
		return json({ currentUserRole: "owner", members: [] });
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

async function openEditor() {
	await screen.findByRole("table");
	const nameButtons = await screen.findAllByRole("button", { name: "Engineering" });
	fireEvent.click(nameButtons[0]);
	return (await screen.findByLabelText(/^Group name$/i)) as HTMLInputElement;
}

describe("GroupManager rename", () => {
	it("seeds the name input from the loaded group detail", async () => {
		mockFetch();
		render(<GroupManager workspaceSlug="my-ws" />);
		expect((await openEditor()).value).toBe("Engineering");
	});

	it("disables Rename until the name actually changes", async () => {
		mockFetch();
		render(<GroupManager workspaceSlug="my-ws" />);
		const input = await openEditor();
		const button = screen.getByRole("button", { name: /^Rename$/ }) as HTMLButtonElement;
		expect(button.disabled).toBe(true);

		fireEvent.input(input, { target: { value: "Platform" } });
		expect(button.disabled).toBe(false);
	});

	it("keeps Rename disabled for a blank or whitespace-only name", async () => {
		mockFetch();
		render(<GroupManager workspaceSlug="my-ws" />);
		const input = await openEditor();
		fireEvent.input(input, { target: { value: "   " } });
		expect((screen.getByRole("button", { name: /^Rename$/ }) as HTMLButtonElement).disabled).toBe(
			true
		);
	});

	it("PATCHes the group with the trimmed name", async () => {
		const fetchMock = mockFetch();
		render(<GroupManager workspaceSlug="my-ws" />);
		const input = await openEditor();

		fireEvent.input(input, { target: { value: "  Platform  " } });
		fireEvent.click(screen.getByRole("button", { name: /^Rename$/ }));

		await vi.waitFor(() => {
			const patch = fetchMock.mock.calls.find(
				([, init]) => (init as RequestInit | undefined)?.method === "PATCH"
			);
			expect(patch).toBeTruthy();
			expect(String(patch?.[0])).toContain("/groups/g1");
			const init = patch?.[1] as RequestInit | undefined;
			expect(JSON.parse(String(init?.body))).toEqual({ name: "Platform" });
		});
	});
});

// PROJ-343: Members and Groups now render as separate tabs, defaulting to
// Groups so the flows above stay reachable without switching tabs first.
const REGULAR_MEMBER = { id: "u2", email: "mo@example.com", name: "Mo Member", role: "member" };

function mockFetchForTabs(opts: Readonly<{ role: string }>) {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockImplementation((url: string) => {
			const u = String(url);
			const json = (body: unknown) =>
				Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
			if (u.includes("/member-groups")) {
				return json([{ userId: "u2", groups: [{ id: "g1", name: "Engineering" }], projects: [] }]);
			}
			if (u.includes("/groups")) return json([GROUP]);
			if (u.includes("/api/projects")) return json([]);
			return json({ members: [REGULAR_MEMBER], currentUserRole: opts.role });
		})
	);
}

describe("GroupManager tabs", () => {
	it("renders both Members and Groups tabs for an admin, defaulting to Groups", async () => {
		mockFetchForTabs({ role: "admin" });
		render(<GroupManager workspaceSlug="my-ws" />);

		const groupsTab = await screen.findByRole("tab", { name: "Groups" });
		const membersTab = screen.getByRole("tab", { name: "Members" });
		expect(groupsTab.getAttribute("aria-selected")).toBe("true");
		expect(membersTab.getAttribute("aria-selected")).toBe("false");

		expect(screen.getAllByText("Engineering").length).toBeGreaterThan(0);
		expect(screen.queryByText("Mo Member")).toBeNull();
	});

	it("shows the Members panel and hides Groups when the Members tab is clicked", async () => {
		mockFetchForTabs({ role: "admin" });
		render(<GroupManager workspaceSlug="my-ws" />);

		await screen.findAllByText("Engineering");
		fireEvent.click(screen.getByRole("tab", { name: "Members" }));

		expect((await screen.findAllByText("Mo Member")).length).toBeGreaterThan(0);
		expect(screen.queryByPlaceholderText("New group name")).toBeNull();
		expect(screen.getByRole("tab", { name: "Members" }).getAttribute("aria-selected")).toBe("true");
	});

	it("shows no Members tab (or tablist) for a non-admin caller", async () => {
		mockFetchForTabs({ role: "member" });
		render(<GroupManager workspaceSlug="my-ws" />);

		await screen.findByText("Your groups");
		expect(screen.queryByRole("tab", { name: "Members" })).toBeNull();
		expect(screen.queryByRole("tablist")).toBeNull();
	});

	it("renders a mobile-card fallback for the groups table", async () => {
		mockFetchForTabs({ role: "admin" });
		render(<GroupManager workspaceSlug="my-ws" />);
		// Desktop table + mobile card both render (CSS hides one per viewport).
		expect((await screen.findAllByText("Engineering")).length).toBe(2);
	});

	it("renders a mobile-card fallback for the members table", async () => {
		mockFetchForTabs({ role: "admin" });
		render(<GroupManager workspaceSlug="my-ws" />);
		await screen.findAllByText("Engineering");
		fireEvent.click(screen.getByRole("tab", { name: "Members" }));
		expect((await screen.findAllByText("Mo Member")).length).toBe(2);
	});
});

describe("GroupManager — delegated project creation", () => {
	it("lets an admin grant and revoke project creation from the Members tab", async () => {
		let allowed = false;
		const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
			const u = String(url);
			const json = (body: unknown) =>
				Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
			if (u.includes("/permissions") && init?.method === "PATCH") {
				const body = JSON.parse(String(init.body)) as { canCreateProjects: boolean };
				allowed = body.canCreateProjects;
				return json({ ok: true });
			}
			if (u.includes("/member-groups")) return json([{ userId: "u2", groups: [], projects: [] }]);
			if (u.includes("/groups")) return json([GROUP]);
			if (u.includes("/api/projects")) return json([]);
			return json({
				members: [
					{
						id: "u2",
						email: "mo@example.com",
						name: "Mo Member",
						role: "member",
						canCreateProjects: allowed,
					},
				],
				currentUserRole: "admin",
			});
		});
		vi.stubGlobal("fetch", fetchMock);
		render(<GroupManager workspaceSlug="my-ws" />);

		await screen.findAllByText("Engineering");
		fireEvent.click(screen.getByRole("tab", { name: "Members" }));
		const [grantButton] = await screen.findAllByRole("button", {
			name: "Grant project creation for Mo Member",
		});
		expect(grantButton.getAttribute("aria-pressed")).toBe("false");
		fireEvent.click(grantButton);

		await vi.waitFor(() => {
			const patch = fetchMock.mock.calls.find(
				([u, init]) =>
					String(u).includes("/members/u2/permissions") &&
					(init as RequestInit | undefined)?.method === "PATCH"
			);
			expect(patch).toBeTruthy();
			expect(JSON.parse(String((patch?.[1] as RequestInit | undefined)?.body))).toEqual({
				canCreateProjects: true,
			});
		});
		const revokeButtons = await screen.findAllByRole("button", {
			name: "Revoke project creation for Mo Member",
		});
		expect(revokeButtons[0].getAttribute("aria-pressed")).toBe("true");
		fireEvent.click(revokeButtons[0]);

		await vi.waitFor(() => {
			const patches = fetchMock.mock.calls.filter(
				([u, init]) =>
					String(u).includes("/members/u2/permissions") &&
					(init as RequestInit | undefined)?.method === "PATCH"
			);
			expect(JSON.parse(String((patches.at(-1)?.[1] as RequestInit | undefined)?.body))).toEqual({
				canCreateProjects: false,
			});
		});
		expect(
			(await screen.findAllByRole("button", { name: "Grant project creation for Mo Member" }))
				.length
		).toBeGreaterThan(0);
	});
});

describe("GroupManager — localized action errors", () => {
	beforeEach(() => {
		localStorage.clear();
		resetLocalesForTests();
		resetI18nForTests();
	});

	afterEach(() => {
		localStorage.clear();
		resetLocalesForTests();
		resetI18nForTests();
		document.documentElement.removeAttribute("lang");
		vi.unstubAllGlobals();
	});

	it("re-translates a group creation error kept in the open form", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string, init?: RequestInit) => {
				const u = String(url);
				const json = (body: unknown, status = 200) =>
					Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
				if (u.endsWith("/groups") && init?.method === "POST") {
					return json({ error: "Forbidden" }, 403);
				}
				if (u.includes("/member-groups")) return json([]);
				if (u.includes("/groups")) return json([GROUP]);
				if (u.includes("/api/projects")) return json([]);
				return json({ currentUserRole: "admin", members: [REGULAR_MEMBER] });
			})
		);

		render(<GroupManager workspaceSlug="my-ws" />);
		await screen.findAllByText("Engineering");
		fireEvent.input(screen.getByLabelText("New group name"), {
			target: { value: "Platform" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Create group" }));
		expect(await screen.findByText("Only admins can create groups.")).toBeTruthy();

		await setLocale("tr");
		expect(await screen.findByText("Yalnızca yöneticiler grup oluşturabilir.")).toBeTruthy();
		expect(screen.queryByText("Only admins can create groups.")).toBeNull();
		expect(screen.getByDisplayValue("Platform")).toBeTruthy();
	});

	it("re-translates a refused project-creation change", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation((url: string, init?: RequestInit) => {
				const u = String(url);
				const json = (body: unknown, status = 200) =>
					Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
				if (u.includes("/permissions") && init?.method === "PATCH") {
					return json({ error: "Forbidden" }, 403);
				}
				if (u.includes("/member-groups")) return json([{ userId: "u2", groups: [], projects: [] }]);
				if (u.includes("/groups")) return json([GROUP]);
				if (u.includes("/api/projects")) return json([]);
				return json({
					currentUserRole: "admin",
					members: [{ ...REGULAR_MEMBER, canCreateProjects: false }],
				});
			})
		);

		render(<GroupManager workspaceSlug="my-ws" />);
		await screen.findAllByText("Engineering");
		fireEvent.click(screen.getByRole("tab", { name: "Members" }));
		const [grantButton] = await screen.findAllByRole("button", {
			name: "Grant project creation for Mo Member",
		});
		fireEvent.click(grantButton);
		expect(
			await screen.findByText(
				"Error: Only workspace owners and admins can change project creation."
			)
		).toBeTruthy();

		await setLocale("tr");
		expect(
			await screen.findByText(
				"Hata: Proje oluşturma iznini yalnızca çalışma alanı sahipleri ve yöneticileri değiştirebilir."
			)
		).toBeTruthy();
		expect(
			screen.queryByText("Error: Only workspace owners and admins can change project creation.")
		).toBeNull();
	});
});

describe("GroupManager — project access on the Members tab", () => {
	const person = (id: string, name: string) => ({
		id,
		email: `${id}@example.com`,
		name,
		role: "member",
	});

	function mockAccess(me = "someone-else") {
		let direct = true;
		const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
			const u = String(url);
			const json = (body: unknown) =>
				Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
			if (init?.method === "DELETE") {
				direct = false;
				return json({ ok: true });
			}
			if (u.includes("/auth/me")) return json({ user: { id: me } });
			if (u.includes("/member-groups")) {
				return json([
					{
						userId: "d1",
						everyProject: false,
						projects: direct
							? [
									{
										projectId: "p1",
										key: "APO",
										name: "Apollo",
										role: "member",
										sources: [{ kind: "direct", role: "member" }],
									},
								]
							: [],
					},
					{ userId: "n1", groups: [], everyProject: false, projects: [] },
				]);
			}
			if (u.includes("/groups")) return json([]);
			if (u.includes("/api/projects")) return json([]);
			return json({
				members: [person("d1", "Dee Direct"), person("n1", "Ned Nothing")],
				currentUserRole: "admin",
			});
		});
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	}

	async function openMembers() {
		render(<GroupManager workspaceSlug="my-ws" />);
		fireEvent.click(await screen.findByRole("tab", { name: "Members" }));
		return await screen.findByRole("table");
	}

	const row = (table: HTMLElement, name: string) =>
		within(within(table).getByText(name).closest("tr") as HTMLElement);

	it("shows a direct grant and marks only a person with no grant as pending", async () => {
		mockAccess();
		const table = await openMembers();
		expect(row(table, "Dee Direct").getByText("Apollo (APO): member")).toBeTruthy();
		expect(row(table, "Dee Direct").getByText("Direct (member)")).toBeTruthy();
		expect(row(table, "Dee Direct").queryByText("Pending — no access")).toBeNull();
		expect(row(table, "Ned Nothing").getByText("Pending — no access")).toBeTruthy();
	});

	const deletes = (fetchMock: ReturnType<typeof mockAccess>) =>
		fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE");

	async function askToRemove(table: HTMLElement) {
		fireEvent.click(
			within(table).getByRole("button", { name: "Remove direct access to Apollo for Dee Direct" })
		);
		return within(await screen.findByRole("dialog"));
	}

	it("asks first, and removes nothing on cancel", async () => {
		const fetchMock = mockAccess();
		const dialog = await askToRemove(await openMembers());
		expect(dialog.getByText("Remove Dee Direct's direct access to this project?")).toBeTruthy();
		expect(dialog.getByText("Apollo (APO)")).toBeTruthy();
		fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
		await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(deletes(fetchMock)).toEqual([]);
	});

	it("removes the direct grant once confirmed", async () => {
		const fetchMock = mockAccess();
		const dialog = await askToRemove(await openMembers());
		fireEvent.click(dialog.getByRole("button", { name: "Remove access" }));
		await vi.waitFor(() =>
			expect(
				row(screen.getByRole("table"), "Dee Direct").getByText("Pending — no access")
			).toBeTruthy()
		);
		expect(deletes(fetchMock).map(([url]) => String(url))).toEqual([
			expect.stringContaining("/api/projects/p1/access/d1"),
		]);
	});

	it("warns someone removing their own access", async () => {
		mockAccess("d1");
		const dialog = await askToRemove(await openMembers());
		expect(dialog.getByText(/^Removing your own access may leave you/)).toBeTruthy();
	});
});
