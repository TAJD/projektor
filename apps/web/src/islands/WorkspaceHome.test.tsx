import { render, screen } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import WorkspaceHome from "./WorkspaceHome";

const USER = { id: "u-1", email: "person@example.com", name: "Person" };

const PROJECT = {
	id: "p-1",
	name: "Existing project",
	key: "EX",
	description: null,
	color: null,
	workspace_id: "ws-1",
	workspace_name: "Projektor",
	workspace_slug: "projektor",
	open_issue_count: 0,
	backlog_issue_count: 0,
	archived_at: null,
	created_at: 0,
	updated_at: 0,
};

interface CurrentWorkspace {
	id: string;
	name: string;
	slug: string;
	role: string | null;
}

function stubHome(routes: {
	workspaces: unknown[];
	currentWorkspace?: CurrentWorkspace | null;
	projects?: unknown[];
	role?: string;
}) {
	const fetchMock = vi.fn().mockImplementation((url: string) => {
		const u = String(url);
		const body = (payload: unknown) =>
			Promise.resolve({ ok: true, json: () => Promise.resolve(payload) });
		if (u.includes("/auth/me")) {
			return body({
				user: USER,
				workspaces: routes.workspaces,
				currentWorkspace: routes.currentWorkspace ?? null,
			});
		}
		if (u.includes("/api/projects")) return body(routes.projects ?? []);
		if (u.includes("/api/workspaces/")) {
			return body({ currentUserRole: routes.role ?? "member", members: [] });
		}
		return body({});
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

function requestedPaths(fetchMock: ReturnType<typeof stubHome>, fragment: string): string[] {
	return fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes(fragment));
}

describe("WorkspaceHome", () => {
	it("shows the access-request form to a signed-in user with no workspace", async () => {
		stubHome({
			workspaces: [],
			currentWorkspace: { id: "ws-site", name: "Projektor", slug: "projektor", role: null },
		});
		render(<WorkspaceHome workspaceSlug="projektor" />);

		expect(await screen.findByRole("heading", { name: "Request workspace access" })).toBeTruthy();
		expect(screen.getByText(/not a member of this workspace yet/i)).toBeTruthy();
		expect(screen.getByLabelText(/^Workspace slug/i)).toBeTruthy();
		expect(screen.queryByText(/No projects yet/i)).toBeNull();
	});

	it("shows the normal project list to a workspace member", async () => {
		const fetchMock = stubHome({
			workspaces: [{ id: "ws-1", name: "Projektor", slug: "projektor", role: "member" }],
			currentWorkspace: { id: "ws-1", name: "Projektor", slug: "projektor", role: "member" },
			projects: [PROJECT],
		});
		render(<WorkspaceHome workspaceSlug="projektor" />);

		expect(await screen.findByText("Existing project")).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Projects" })).toBeTruthy();
		expect(screen.queryByText(/Ask to join a workspace/i)).toBeNull();
		expect(requestedPaths(fetchMock, "/api/projects").length).toBeGreaterThan(0);
	});

	it("shows the request form when the user belongs to another workspace but not this one", async () => {
		const fetchMock = stubHome({
			workspaces: [{ id: "ws-other", name: "Other", slug: "other", role: "owner" }],
			currentWorkspace: { id: "ws-site", name: "Projektor", slug: "projektor", role: null },
		});
		render(<WorkspaceHome workspaceSlug="projektor" />);

		expect(await screen.findByRole("heading", { name: "Request workspace access" })).toBeTruthy();
		expect(screen.getByText(/not a member of this workspace yet/i)).toBeTruthy();
		expect((screen.getByLabelText(/^Workspace slug/i) as HTMLInputElement).value).toBe("projektor");
		expect(screen.queryByText(/Failed to load projects/i)).toBeNull();
		expect(requestedPaths(fetchMock, "/api/projects")).toEqual([]);
	});

	it("trusts the effective workspace membership signal over the build-time slug", async () => {
		const fetchMock = stubHome({
			workspaces: [{ id: "ws-e2e", name: "E2E", slug: "e2e-123", role: "owner" }],
			currentWorkspace: { id: "ws-e2e", name: "E2E", slug: "e2e-123", role: "owner" },
			projects: [PROJECT],
		});
		render(<WorkspaceHome workspaceSlug="projektor" />);

		expect(await screen.findByText("Existing project")).toBeTruthy();
		expect(screen.queryByRole("heading", { name: "Request workspace access" })).toBeNull();
		expect(requestedPaths(fetchMock, "/api/projects").length).toBeGreaterThan(0);
	});
});
