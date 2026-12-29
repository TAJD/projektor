// ProjectAccess island — direct project grants managed by a project admin.
import { fireEvent, render, screen, within } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n/client";
import { resetLocalesForTests } from "../i18n/locales";
import { resetI18nForTests } from "../i18n/runtime";
import ProjectAccess from "./ProjectAccess";

type GrantRole = "viewer" | "member" | "admin";

interface Grant {
	userId: string;
	email: string;
	name: string;
	role: GrantRole;
}

interface Member {
	id: string;
	email: string;
	name: string;
	role: string;
}

const MEMBERS: Member[] = [
	{ id: "u1", email: "sam@example.com", name: "Sam", role: "member" },
	{ id: "u2", email: "pat@example.com", name: "Pat", role: "member" },
	{ id: "u3", email: "owner@example.com", name: "Owner", role: "owner" },
	{ id: "u4", email: "public-viewer@projektor.local", name: "Public Viewer", role: "viewer" },
];

const INITIAL_GRANTS: Grant[] = [
	{ userId: "u1", email: "sam@example.com", name: "Sam", role: "admin" },
];

function mockFetch(opts: Readonly<{ status?: number; failOnce?: boolean }> = {}) {
	let grants: Grant[] = [...INITIAL_GRANTS];
	let accessCalls = 0;
	const calls: Array<{ url: string; method: string; body?: unknown }> = [];

	const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
		const u = String(url);
		const method = (init?.method ?? "GET").toUpperCase();
		const body = init?.body ? JSON.parse(String(init.body)) : undefined;
		calls.push({ url: u, method, body });

		if (opts.status && opts.status !== 200) {
			return Promise.resolve({
				ok: false,
				status: opts.status,
				json: () => Promise.resolve({ error: "Forbidden" }),
			});
		}
		if (method === "GET" && u.endsWith("/access")) {
			accessCalls += 1;
			if (opts.failOnce && accessCalls === 1) {
				return Promise.resolve({
					ok: false,
					status: 500,
					json: () => Promise.resolve({ error: "Boom" }),
				});
			}
			const people = [
				{
					userId: "u3",
					email: "owner@example.com",
					name: "Owner",
					role: "owner",
					workspaceRole: "owner",
					everyProject: true,
					sources: [],
				},
				...grants.map((g) => ({
					userId: g.userId,
					email: g.email,
					name: g.name,
					role: g.role,
					workspaceRole: "member",
					everyProject: false,
					sources: [
						{ kind: "group", groupId: "g1", groupName: "Crew", role: "viewer" },
						{ kind: "direct", role: g.role },
					],
				})),
			];
			return Promise.resolve({ ok: true, json: () => Promise.resolve({ grants, people }) });
		}
		if (u.includes("/access/")) {
			const userId = u.split("/access/")[1];
			if (method === "PUT") {
				const role = (body as { role: GrantRole }).role;
				const member = MEMBERS.find((m) => m.id === userId);
				if (!member)
					return Promise.resolve({ ok: false, status: 400, json: () => Promise.resolve({}) });
				grants = grants.some((g) => g.userId === userId)
					? grants.map((g) => (g.userId === userId ? { ...g, role } : g))
					: [...grants, { userId, email: member.email, name: member.name, role }];
			} else if (method === "DELETE") {
				grants = grants.filter((g) => g.userId !== userId);
			}
			return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
		}
		if (u.includes("/api/workspaces/")) {
			return Promise.resolve({ ok: true, json: () => Promise.resolve({ members: MEMBERS }) });
		}
		if (u.includes("/auth/me")) {
			return Promise.resolve({
				ok: true,
				json: () => Promise.resolve({ user: { id: "u1", email: "sam@example.com", name: "Sam" } }),
			});
		}
		return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
	});
	vi.stubGlobal("fetch", fetchMock);
	return { fetchMock, calls };
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("ProjectAccess", () => {
	it("adds, updates and removes direct grants for a project admin", async () => {
		const { calls } = mockFetch();
		render(<ProjectAccess projectId="p1" workspaceSlug="ws" />);

		expect(await screen.findByLabelText("Role for Sam")).toBeTruthy();
		expect((screen.getByLabelText("Role for Sam") as HTMLSelectElement).value).toBe("admin");

		fireEvent.change(screen.getByLabelText("Member to add"), { target: { value: "u2" } });
		fireEvent.click(screen.getByRole("button", { name: "Add access" }));
		await vi.waitFor(() => {
			expect(
				calls.some(
					(c) =>
						c.method === "PUT" &&
						c.url.includes("/api/projects/p1/access/u2") &&
						(c.body as { role: string }).role === "member"
				)
			).toBe(true);
		});
		const patRole = (await screen.findByLabelText("Role for Pat")) as HTMLSelectElement;
		expect(patRole.value).toBe("member");

		fireEvent.change(patRole, { target: { value: "viewer" } });
		await vi.waitFor(() => {
			expect(
				calls.some(
					(c) =>
						c.method === "PUT" &&
						c.url.includes("/api/projects/p1/access/u2") &&
						(c.body as { role: string }).role === "viewer"
				)
			).toBe(true);
		});
		await vi.waitFor(() =>
			expect((screen.getByLabelText("Role for Pat") as HTMLSelectElement).value).toBe("viewer")
		);

		fireEvent.click(screen.getByRole("button", { name: "Remove access for Pat" }));
		await vi.waitFor(() => {
			expect(
				calls.some((c) => c.method === "DELETE" && c.url.includes("/api/projects/p1/access/u2"))
			).toBe(true);
		});
		await vi.waitFor(() => expect(screen.queryByLabelText("Role for Pat")).toBeNull());
	});

	it("shows a read-only note when the caller cannot manage access", async () => {
		mockFetch({ status: 403 });
		render(<ProjectAccess projectId="p1" workspaceSlug="ws" />);
		expect(await screen.findByText("Only project admins can manage access.")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Add access" })).toBeNull();
	});

	it("leaves the shared public viewer out of the member picker", async () => {
		mockFetch();
		render(<ProjectAccess projectId="p1" workspaceSlug="ws" />);
		const picker = (await screen.findByLabelText("Member to add")) as HTMLSelectElement;
		const values = Array.from(picker.options).map((o) => o.value);
		const labels = Array.from(picker.options).map((o) => o.textContent ?? "");
		expect(values).toContain("u2");
		expect(values).not.toContain("u4");
		expect(labels.join(" ")).not.toContain("public-viewer@projektor.local");
	});

	it("offers Retry after a failed load", async () => {
		mockFetch({ failOnce: true });
		render(<ProjectAccess projectId="p1" workspaceSlug="ws" />);
		expect(await screen.findByText(/Couldn't load project access/i)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(await screen.findByLabelText("Role for Sam")).toBeTruthy();
	});

	it("asks before changing your own project role", async () => {
		const { calls } = mockFetch();
		render(<ProjectAccess projectId="p1" workspaceSlug="ws" />);
		const role = (await screen.findByLabelText("Role for Sam")) as HTMLSelectElement;

		fireEvent.change(role, { target: { value: "viewer" } });
		let dialog = await screen.findByRole("dialog", { name: "Change your project role" });
		expect(calls.some((c) => c.method === "PUT")).toBe(false);
		fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
		await vi.waitFor(() =>
			expect(screen.queryByRole("dialog", { name: "Change your project role" })).toBeNull()
		);

		fireEvent.change(screen.getByLabelText("Role for Sam"), { target: { value: "viewer" } });
		dialog = await screen.findByRole("dialog", { name: "Change your project role" });
		fireEvent.click(within(dialog).getByRole("button", { name: "Change to viewer" }));
		await vi.waitFor(() =>
			expect(
				calls.some(
					(c) =>
						c.method === "PUT" &&
						c.url.includes("/api/projects/p1/access/u1") &&
						(c.body as { role: string }).role === "viewer"
				)
			).toBe(true)
		);
	});

	it("asks before removing your own project access", async () => {
		const { calls } = mockFetch();
		render(<ProjectAccess projectId="p1" workspaceSlug="ws" />);

		fireEvent.click(await screen.findByRole("button", { name: "Remove access for Sam" }));
		let dialog = await screen.findByRole("dialog", { name: "Remove your project access" });
		expect(calls.some((c) => c.method === "DELETE")).toBe(false);
		fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
		await vi.waitFor(() =>
			expect(screen.queryByRole("dialog", { name: "Remove your project access" })).toBeNull()
		);

		fireEvent.click(screen.getByRole("button", { name: "Remove access for Sam" }));
		dialog = await screen.findByRole("dialog", { name: "Remove your project access" });
		fireEvent.click(within(dialog).getByRole("button", { name: "Remove access" }));
		await vi.waitFor(() =>
			expect(
				calls.some((c) => c.method === "DELETE" && c.url.includes("/api/projects/p1/access/u1"))
			).toBe(true)
		);
	});
});

describe("ProjectAccess — language changes", () => {
	afterEach(() => {
		localStorage.clear();
		resetLocalesForTests();
		resetI18nForTests();
		document.documentElement.removeAttribute("lang");
	});

	it("updates its copy when the language changes in place", async () => {
		mockFetch({ status: 403 });
		render(<ProjectAccess projectId="p1" workspaceSlug="ws" />);
		expect(await screen.findByText("Only project admins can manage access.")).toBeTruthy();

		expect(await setLocale("tr")).toBe(true);
		expect(
			await screen.findByText("Erişimi yalnızca proje yöneticileri yönetebilir.")
		).toBeTruthy();
		expect(screen.getByText("Erişim")).toBeTruthy();
		expect(screen.queryByText("Only project admins can manage access.")).toBeNull();
	});
});

describe("ProjectAccess — everyone with access", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("lists each person's effective role and where it comes from", async () => {
		mockFetch();
		render(<ProjectAccess projectId="p1" workspaceSlug="my-ws" />);
		const list = within(await screen.findByRole("list", { name: "Everyone with access" }));
		expect(list.getByText("Owner: owner")).toBeTruthy();
		expect(list.getByText("Workspace owner")).toBeTruthy();
		expect(list.getByText("Sam: admin")).toBeTruthy();
		expect(list.getByText("Group Crew (viewer) · Direct (admin)")).toBeTruthy();
	});
});
