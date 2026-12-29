// PROJ-1244: who can reach which project, and where each grant comes from.

import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { PUBLIC_VIEWER_EMAIL } from "../auth/public-viewer";
import { listMemberGroups } from "../services/groups";
import type { ServiceCtx } from "../services/types";
import {
	authHeaders,
	seedGroupGrant,
	seedMember,
	seedProject,
	seedToken,
	seedUser,
	seedWorkspace,
	seedWorkspaceRoles,
} from "./helpers";
import { resetRateLimits } from "./rate-limit-reset";

interface Source {
	kind: "group" | "direct";
	role: string;
	groupId?: string;
	groupName?: string;
}
interface MemberAccess {
	userId: string;
	everyProject: boolean;
	projects: Array<{ projectId: string; key: string; role: string; sources: Source[] }>;
}
interface Person {
	userId: string;
	role: string;
	workspaceRole: string;
	everyProject: boolean;
	sources: Source[];
}

async function request(path: string, headers: Record<string, string>, init: RequestInit = {}) {
	await resetRateLimits();
	return SELF.fetch(`http://localhost${path}`, { ...init, headers });
}

async function direct(userId: string, projectId: string, role: string) {
	await env.DB.prepare(
		"INSERT INTO project_access_grants (project_id, user_id, role) VALUES (?, ?, ?)"
	)
		.bind(projectId, userId, role)
		.run();
}

describe("project access and its source", () => {
	let slug: string;
	let workspaceId: string;
	let roles: Awaited<ReturnType<typeof seedWorkspaceRoles>>;
	let owner: Record<string, string>;
	let apollo: { id: string };
	let borealis: { id: string };
	let groupOnly: string;
	let directOnly: string;
	let both: string;
	let neither: string;
	let bothGroupId: string;

	async function person(): Promise<string> {
		const user = await seedUser(`p-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, user.id, "member");
		return user.id;
	}

	beforeEach(async () => {
		roles = await seedWorkspaceRoles();
		workspaceId = roles.workspace.id;
		slug = roles.workspace.slug;
		owner = authHeaders(roles.owner.token, slug);
		apollo = await seedProject(workspaceId, "APO");
		borealis = await seedProject(workspaceId, "BOR");

		groupOnly = await person();
		await seedGroupGrant(workspaceId, groupOnly, apollo.id, "viewer");
		directOnly = await person();
		await direct(directOnly, apollo.id, "member");
		both = await person();
		bothGroupId = (await seedGroupGrant(workspaceId, both, apollo.id, "viewer")).groupId;
		await seedGroupGrant(workspaceId, both, borealis.id, "member");
		await direct(both, apollo.id, "admin");
		neither = await person();
	});

	async function memberAccess(): Promise<Map<string, MemberAccess>> {
		const res = await request(`/api/workspaces/${slug}/member-groups`, owner);
		expect(res.status).toBe(200);
		return new Map(((await res.json()) as MemberAccess[]).map((m) => [m.userId, m]));
	}

	const reach = (m: MemberAccess | undefined) =>
		m?.projects.map((p) => [p.key, p.role, p.sources.map((s) => `${s.kind}:${s.role}`)]);

	it("lists each member's projects, effective role and sources", async () => {
		const access = await memberAccess();
		expect(reach(access.get(groupOnly))).toEqual([["APO", "viewer", ["group:viewer"]]]);
		expect(reach(access.get(directOnly))).toEqual([["APO", "member", ["direct:member"]]]);
		expect(reach(access.get(both))).toEqual([
			["APO", "admin", ["group:viewer", "direct:admin"]],
			["BOR", "member", ["group:member"]],
		]);
		expect(access.get(neither)).toMatchObject({ everyProject: false, projects: [] });
		expect(access.get(both)?.projects[0].sources[0]).toMatchObject({ groupId: bothGroupId });
		expect(access.get(both)?.projects[0].sources[0].groupName).toMatch(/^grp-/);
		expect(access.get(roles.owner.user.id)).toMatchObject({ everyProject: true });
	});

	it("shows the public viewer account as read-only, whatever its grant says", async () => {
		const shared = await env.DB.prepare("SELECT id FROM users WHERE email = ?")
			.bind(PUBLIC_VIEWER_EMAIL)
			.first<{ id: string }>();
		const id = shared?.id ?? (await seedUser(PUBLIC_VIEWER_EMAIL)).id;
		await seedMember(workspaceId, id, "viewer");
		await seedGroupGrant(workspaceId, id, apollo.id, "member");
		expect((await memberAccess()).get(id)?.projects[0].role).toBe("viewer");
	});

	it("leaves out another workspace's groups and projects", async () => {
		const other = await seedWorkspace();
		await seedMember(other.id, neither, "member");
		const foreign = await seedProject(other.id, "FOR");
		await seedGroupGrant(other.id, neither, foreign.id, "admin");
		// Rows the API cannot create; each must still be ignored.
		await seedGroupGrant(other.id, neither, apollo.id, "admin");
		await seedGroupGrant(workspaceId, neither, foreign.id, "admin");
		await direct(both, foreign.id, "admin");
		const access = await memberAccess();
		expect(access.get(neither)?.projects).toEqual([]);
		expect(access.get(both)?.projects.map((p) => p.key)).toEqual(["APO", "BOR"]);
	});

	it.each(["member", "viewer"] as const)("refuses the member view to a %s", async (role) => {
		const res = await request(
			`/api/workspaces/${slug}/member-groups`,
			authHeaders(roles[role].token, slug)
		);
		expect(res.status).toBe(403);
	});

	it("refuses a member in the service, not only at the route", async () => {
		const ctx = { db: env.DB, workspaceId, userId: roles.member.user.id, role: "member" };
		await expect(listMemberGroups(ctx as ServiceCtx)).rejects.toMatchObject({ kind: "forbidden" });
	});

	it("is available over MCP", async () => {
		const res = await request(`/mcp/${workspaceId}`, owner, {
			method: "POST",
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "list_member_groups", arguments: {} },
			}),
		});
		const body = (await res.json()) as { result: { content: Array<{ text: string }> } };
		expect(body.result.content[0].text).toContain(directOnly);
	});

	async function people(projectId: string, headers: Record<string, string>) {
		const res = await request(`/api/projects/${projectId}/access`, headers);
		expect(res.status).toBe(200);
		const text = await res.text();
		const body = JSON.parse(text) as { people: Person[] };
		return { text, byId: new Map(body.people.map((p) => [p.userId, p])) };
	}

	it("shows a project admin everyone who can reach the project", async () => {
		const token = await seedToken(workspaceId, both);
		const { text, byId } = await people(apollo.id, authHeaders(token, slug));

		expect([...byId.keys()].sort()).toEqual(
			[roles.owner.user.id, groupOnly, directOnly, both].sort()
		);
		expect(byId.get(roles.owner.user.id)).toMatchObject({
			role: "owner",
			everyProject: true,
			sources: [],
		});
		expect(byId.get(groupOnly)).toMatchObject({ role: "viewer", sources: [{ kind: "group" }] });
		expect(byId.get(both)?.role).toBe("admin");
		expect(byId.get(both)?.sources.map((s) => s.kind)).toEqual(["group", "direct"]);
		// The same group also grants Borealis.
		expect(text).not.toContain(borealis.id);
		expect(text).not.toContain("BOR");
	});

	it("does not show a plain member who can reach the project", async () => {
		const token = await seedToken(workspaceId, directOnly);
		const res = await request(`/api/projects/${apollo.id}/access`, authHeaders(token, slug));
		expect(res.status).toBe(403);
	});

	it("keeps group access after the direct grant is removed", async () => {
		const res = await request(`/api/projects/${apollo.id}/access/${both}`, owner, {
			method: "DELETE",
		});
		expect(res.status).toBe(200);
		expect(reach((await memberAccess()).get(both))?.[0]).toEqual([
			"APO",
			"viewer",
			["group:viewer"],
		]);
	});
});
