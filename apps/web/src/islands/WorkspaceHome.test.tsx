import { render, screen } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import WorkspaceHome from "./WorkspaceHome";

const USER = { id: "u-1", email: "person@example.com", name: "Person" };

function stubHome(routes: { workspaces: unknown[]; projects?: unknown[]; role?: string }) {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockImplementation((url: string) => {
			const u = String(url);
			const body = (payload: unknown) =>
				Promise.resolve({ ok: true, json: () => Promise.resolve(payload) });
			if (u.includes("/auth/me")) return body({ user: USER, workspaces: routes.workspaces });
			if (u.includes("/api/projects")) return body(routes.projects ?? []);
			if (u.includes("/api/workspaces/")) {
				return body({ currentUserRole: routes.role ?? "member", members: [] });
			}
			return body({});
		})
	);
}

describe("WorkspaceHome", () => {
	it("shows the access-request form to a signed-in user with no workspace", async () => {
		stubHome({ workspaces: [] });
		render(<WorkspaceHome workspaceSlug="projektor" />);

		expect(await screen.findByRole("heading", { name: "Request workspace access" })).toBeTruthy();
		expect(screen.getByLabelText(/^Workspace slug/i)).toBeTruthy();
		expect(screen.queryByText(/No projects yet/i)).toBeNull();
	});

	it("shows the normal project list to a workspace member", async () => {
		stubHome({
			workspaces: [{ id: "ws-1", name: "Projektor", slug: "projektor", role: "member" }],
			projects: [
				{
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
				},
			],
		});
		render(<WorkspaceHome workspaceSlug="projektor" />);

		expect(await screen.findByText("Existing project")).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Projects" })).toBeTruthy();
		expect(screen.queryByText(/Ask to join a workspace/i)).toBeNull();
	});
});
