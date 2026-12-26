// GroupManager island — mock-fetch tests for the group rename control.
//
// The detail editor is admin-only, so the workspace stub reports currentUserRole
// "owner". Clicking the group name in the table opens the editor; the name input
// is seeded from the fetched detail.
import { act, fireEvent, render, screen, within } from "@testing-library/preact";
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
		if (u.includes("/access-requests")) return json({ items: [], nextCursor: null });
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
				return json([{ userId: "u2", groups: [{ id: "g1", name: "Engineering" }] }]);
			}
			if (u.includes("/groups")) return json([GROUP]);
			if (u.includes("/api/projects")) return json([]);
			return json({ members: [REGULAR_MEMBER], currentUserRole: opts.role });
		})
	);
}

const OWNER_MEMBER = { id: "owner-1", email: "owner@example.com", name: "Owner", role: "owner" };

interface TestAccessRequest {
	id: string;
	userId: string;
	email: string;
	name: string;
	message: string | null;
	createdAt: number;
	previouslyRemovedAt: number | null;
}

const ALICE_REQUEST: TestAccessRequest = {
	id: "req-1",
	userId: "u-alice",
	email: "alice@example.com",
	name: "Alice Applicant",
	message: "I need to plan the next sprint",
	createdAt: 1_700_000_000,
	previouslyRemovedAt: 1_690_000_000,
};

const BOB_REQUEST: TestAccessRequest = {
	id: "req-2",
	userId: "u-bob",
	email: "bob@example.com",
	name: "Bob Applicant",
	message: null,
	createdAt: 1_700_000_100,
	previouslyRemovedAt: null,
};

function mockOwnerFlow(opts: Readonly<{ role?: string; requests?: TestAccessRequest[] }> = {}) {
	let requests: TestAccessRequest[] = [...(opts.requests ?? [ALICE_REQUEST])];
	const members = [{ ...OWNER_MEMBER }];
	const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
		const u = String(url);
		const method = init?.method ?? "GET";
		const json = (body: unknown) =>
			Promise.resolve({ ok: true, json: () => Promise.resolve(body) });

		const match = /\/access-requests\/([^/]+)\/(approve|reject)$/.exec(u);
		if (match && method === "POST") {
			const [, id, action] = match;
			const request = requests.find((r) => r.id === id);
			if (!request) {
				return Promise.resolve({
					ok: false,
					status: 409,
					json: () => Promise.resolve({ error: "Access request is no longer pending" }),
				});
			}
			if (action === "approve") {
				const body = JSON.parse(String(init?.body)) as { role: string };
				requests = requests.filter((r) => r.id !== id);
				members.push({
					id: request.userId,
					email: request.email,
					name: request.name,
					role: body.role,
				});
				return json({ id, status: "approved", role: body.role });
			}
			requests = requests.filter((r) => r.id !== id);
			return json({ id, status: "rejected" });
		}
		if (u.includes("/access-requests")) return json({ items: requests, nextCursor: null });
		if (u.includes("/member-groups")) return json([]);
		if (u.includes("/groups")) return json([GROUP]);
		if (u.includes("/api/projects")) return json([]);
		return json({ members, currentUserRole: opts.role ?? "owner" });
	});
	vi.stubGlobal("fetch", fetchMock);
	return {
		fetchMock,
		setRequests: (next: typeof requests) => {
			requests = [...next];
		},
	};
}

describe("GroupManager tabs", () => {
	it("renders Members, Groups and Access requests tabs for an admin, defaulting to Groups", async () => {
		mockFetchForTabs({ role: "admin" });
		render(<GroupManager workspaceSlug="my-ws" />);

		const groupsTab = await screen.findByRole("tab", { name: "Groups" });
		const membersTab = screen.getByRole("tab", { name: "Members" });
		const requestsTab = screen.getByRole("tab", { name: /Access requests/i });
		expect(groupsTab.getAttribute("aria-selected")).toBe("true");
		expect(membersTab.getAttribute("aria-selected")).toBe("false");
		expect(requestsTab.getAttribute("aria-selected")).toBe("false");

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

describe("GroupManager access requests (owner)", () => {
	it("shows pending requests with details, note, prior removal and role choices", async () => {
		mockOwnerFlow({ requests: [ALICE_REQUEST, BOB_REQUEST] });
		render(<GroupManager workspaceSlug="my-ws" />);

		const tab = await screen.findByRole("tab", { name: /Access requests, 2 pending/i });
		expect(tab.textContent).toContain("2");
		fireEvent.click(tab);

		expect(await screen.findByText("Alice Applicant")).toBeTruthy();
		expect(screen.getByText("alice@example.com")).toBeTruthy();
		expect(screen.getByText("I need to plan the next sprint")).toBeTruthy();
		expect(screen.getByText("Previously removed")).toBeTruthy();
		expect(screen.getByText(/Removed from this workspace on/i)).toBeTruthy();
		expect(screen.getByText("Bob Applicant")).toBeTruthy();
		expect(screen.getAllByText(/Requested/i).length).toBe(2);
		expect(screen.getByText(/Approving adds them to the workspace/i)).toBeTruthy();
		expect(screen.getAllByText(/Selecting no group is allowed/i).length).toBe(2);
		expect(screen.getByLabelText("Add Alice Applicant to group Engineering")).toBeTruthy();

		const role = screen.getByLabelText("Role for Alice Applicant") as HTMLSelectElement;
		expect(role.value).toBe("member");
		expect(Array.from(role.options).map((o) => o.value)).toEqual([
			"viewer",
			"member",
			"admin",
			"owner",
		]);
	});

	it("approves with the selected role and refreshes pending and member lists", async () => {
		const flow = mockOwnerFlow();
		render(<GroupManager workspaceSlug="my-ws" />);
		fireEvent.click(await screen.findByRole("tab", { name: /Access requests/i }));

		fireEvent.change(screen.getByLabelText("Role for Alice Applicant"), {
			target: { value: "viewer" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Approve Alice Applicant" }));

		expect(await screen.findByText(/Approved Alice Applicant as viewer/i)).toBeTruthy();
		expect(await screen.findByText("No pending access requests.")).toBeTruthy();
		const approveCall = flow.fetchMock.mock.calls.find(([url, init]) => {
			return (
				String(url).endsWith("/access-requests/req-1/approve") &&
				(init as RequestInit | undefined)?.method === "POST"
			);
		});
		expect(approveCall).toBeTruthy();
		const approveInit = approveCall?.[1] as RequestInit | undefined;
		expect(JSON.parse(String(approveInit?.body))).toEqual({ role: "viewer", groupIds: [] });

		fireEvent.click(screen.getByRole("tab", { name: "Members" }));
		expect((await screen.findAllByText("Alice Applicant")).length).toBeGreaterThan(0);
		expect((await screen.findAllByText("alice@example.com")).length).toBeGreaterThan(0);
	});

	it("sends the selected groups on approval and reports them", async () => {
		const flow = mockOwnerFlow();
		render(<GroupManager workspaceSlug="my-ws" />);
		fireEvent.click(await screen.findByRole("tab", { name: /Access requests/i }));

		fireEvent.click(screen.getByLabelText("Add Alice Applicant to group Engineering"));
		fireEvent.click(screen.getByRole("button", { name: "Approve Alice Applicant" }));

		expect(
			await screen.findByText(/Approved Alice Applicant as member and added to 1 group/i)
		).toBeTruthy();
		const approveCall = flow.fetchMock.mock.calls.find(([url, init]) => {
			return (
				String(url).endsWith("/access-requests/req-1/approve") &&
				(init as RequestInit | undefined)?.method === "POST"
			);
		});
		expect(approveCall).toBeTruthy();
		const approveInit = approveCall?.[1] as RequestInit | undefined;
		expect(JSON.parse(String(approveInit?.body))).toEqual({
			role: "member",
			groupIds: ["g1"],
		});
	});

	it("rejects after confirmation and refreshes the pending list", async () => {
		const flow = mockOwnerFlow();
		render(<GroupManager workspaceSlug="my-ws" />);
		fireEvent.click(await screen.findByRole("tab", { name: /Access requests/i }));

		fireEvent.click(screen.getByRole("button", { name: "Reject Alice Applicant" }));
		const dialog = await screen.findByRole("dialog", { name: "Reject this access request?" });
		fireEvent.click(within(dialog).getByRole("button", { name: "Reject request" }));

		expect(await screen.findByText("No pending access requests.")).toBeTruthy();
		expect(await screen.findByText(/Rejected the request from Alice Applicant/i)).toBeTruthy();
		expect(
			flow.fetchMock.mock.calls.some(
				([url, init]) =>
					String(url).endsWith("/access-requests/req-1/reject") &&
					(init as RequestInit | undefined)?.method === "POST"
			)
		).toBe(true);
	});

	it("refreshes on focus when a request was resolved elsewhere", async () => {
		const flow = mockOwnerFlow();
		render(<GroupManager workspaceSlug="my-ws" />);
		fireEvent.click(await screen.findByRole("tab", { name: /Access requests/i }));
		await screen.findByText("Alice Applicant");

		flow.setRequests([]);
		await act(async () => {
			window.dispatchEvent(new Event("focus"));
		});
		expect(await screen.findByText("No pending access requests.")).toBeTruthy();
	});

	it("refreshes and explains when an approval loses to a request resolved elsewhere", async () => {
		const flow = mockOwnerFlow();
		render(<GroupManager workspaceSlug="my-ws" />);
		fireEvent.click(await screen.findByRole("tab", { name: /Access requests/i }));
		await screen.findByText("Alice Applicant");

		flow.setRequests([]);
		fireEvent.click(screen.getByRole("button", { name: "Approve Alice Applicant" }));

		expect(await screen.findByText(/already handled/i)).toBeTruthy();
		expect(await screen.findByText("No pending access requests.")).toBeTruthy();
	});

	it("lets admins review requests with only member and viewer role choices", async () => {
		const flow = mockOwnerFlow({ role: "admin" });
		render(<GroupManager workspaceSlug="my-ws" />);
		fireEvent.click(await screen.findByRole("tab", { name: /Access requests/i }));

		expect(await screen.findByText("Alice Applicant")).toBeTruthy();
		const role = screen.getByLabelText("Role for Alice Applicant") as HTMLSelectElement;
		expect(Array.from(role.options).map((o) => o.value)).toEqual(["viewer", "member"]);

		fireEvent.click(screen.getByRole("button", { name: "Approve Alice Applicant" }));
		expect(await screen.findByText(/Approved Alice Applicant as member/i)).toBeTruthy();
		const approveCall = flow.fetchMock.mock.calls.find(([url, init]) => {
			return (
				String(url).endsWith("/access-requests/req-1/approve") &&
				(init as RequestInit | undefined)?.method === "POST"
			);
		});
		expect(approveCall).toBeTruthy();
		const approveInit = approveCall?.[1] as RequestInit | undefined;
		expect(JSON.parse(String(approveInit?.body))).toEqual({ role: "member", groupIds: [] });
	});

	it("hides the access-requests tab and endpoint from members and viewers", async () => {
		for (const role of ["member", "viewer"]) {
			const flow = mockOwnerFlow({ role });
			const view = render(<GroupManager workspaceSlug="my-ws" />);
			await screen.findAllByText("Your groups");
			expect(screen.queryByRole("tab", { name: /Access requests/i })).toBeNull();
			expect(
				flow.fetchMock.mock.calls.some(([url]) => String(url).includes("/access-requests"))
			).toBe(false);
			view.unmount();
		}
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
			if (u.includes("/member-groups")) return json([{ userId: "u2", groups: [] }]);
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
				if (u.includes("/member-groups")) return json([{ userId: "u2", groups: [] }]);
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
