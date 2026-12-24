import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PUBLIC_VIEWER_READ_ONLY } from "../auth/public-viewer";
import {
	authHeaders,
	type JsonRpcError,
	type JsonRpcResult,
	seedGroupGrant,
	seedMember,
	seedProject,
	seedToken,
	seedUser,
	seedWorkspace,
	seedWorkspaceRoles,
	toolError,
} from "./helpers";
import { resetRateLimits } from "./rate-limit-reset";

const HOST = "http://localhost";

type Person = {
	id: string;
	email: string;
	token: string;
	headers: Record<string, string>;
};

async function mcpCall<T>(
	workspaceId: string,
	name: string,
	args: unknown,
	headers: Record<string, string>
): Promise<JsonRpcResult<T> | JsonRpcError> {
	await resetRateLimits();
	const res = await SELF.fetch(`${HOST}/mcp/${workspaceId}`, {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name, arguments: args },
		}),
	});
	return res.json();
}

function mcpData<T>(res: JsonRpcResult<{ content: Array<{ text: string }> }> | JsonRpcError): T {
	if ("error" in res) throw new Error(`MCP error: ${res.error.message}`);
	const te = toolError(res);
	if (te) throw new Error(`MCP tool error (${te.code}): ${te.message}`);
	return JSON.parse(res.result.content[0].text) as T;
}

async function rest(
	method: string,
	path: string,
	headers: Record<string, string>,
	body?: unknown
): Promise<Response> {
	await resetRateLimits();
	return SELF.fetch(`${HOST}${path}`, {
		method,
		headers,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

async function seedOrphanWikiPage(workspaceId: string, authorId: string) {
	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);
	await env.DB.prepare(
		`INSERT INTO wiki_pages
			(id, workspace_id, project_id, slug, title, content, created_by_id, updated_by_id,
			 created_at, updated_at, tags, owners, is_template)
		 VALUES (?, ?, NULL, ?, 'Workspace page', '', ?, ?, ?, ?, '[]', '[]', 0)`
	)
		.bind(id, workspaceId, `orphan-${id.slice(0, 8)}`, authorId, authorId, now, now)
		.run();
	return { id };
}

describe("delegated project creation", () => {
	let roles: Awaited<ReturnType<typeof seedWorkspaceRoles>>;
	let slug: string;
	let workspaceId: string;
	let ownerHeaders: Record<string, string>;
	let memberHeaders: Record<string, string>;
	let viewerHeaders: Record<string, string>;
	let admin: Person;
	let pat: Person;
	let sourceProjectId: string;

	async function addPerson(role: string): Promise<Person> {
		const user = await seedUser(`person-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, user.id, role);
		const token = await seedToken(workspaceId, user.id);
		return { id: user.id, email: user.email, token, headers: authHeaders(token, slug) };
	}

	async function setCapability(
		userId: string,
		enabled: boolean,
		headers = ownerHeaders
	): Promise<Response> {
		return rest("PATCH", `/api/workspaces/${slug}/members/${userId}/permissions`, headers, {
			canCreateProjects: enabled,
		});
	}

	async function listKeys(headers: Record<string, string>): Promise<string[]> {
		const res = await rest("GET", "/api/projects?orderBy=recent", headers);
		expect(res.status).toBe(200);
		const rows = (await res.json()) as Array<{ key: string }>;
		return rows.map((row) => row.key).sort();
	}

	async function writableRoles(headers: Record<string, string>): Promise<Map<string, string>> {
		const res = await rest(
			"GET",
			`/api/workspaces/${slug}/projects?writable=true&includeArchived=true`,
			headers
		);
		expect(res.status).toBe(200);
		const rows = (await res.json()) as Array<{ key: string; role: string }>;
		return new Map(rows.map((row) => [row.key, row.role]));
	}

	async function createGroupWithGrant(
		name: string,
		userIds: readonly string[],
		projectId: string,
		role: string
	): Promise<string> {
		const created = await rest("POST", `/api/workspaces/${slug}/groups`, ownerHeaders, { name });
		expect(created.status).toBe(201);
		const { id } = (await created.json()) as { id: string };
		for (const userId of userIds) {
			const added = await rest(
				"POST",
				`/api/workspaces/${slug}/groups/${id}/members`,
				ownerHeaders,
				{ userId }
			);
			expect(added.status).toBe(201);
		}
		const granted = await rest("PUT", `/api/workspaces/${slug}/groups/${id}/grants`, ownerHeaders, {
			projectId,
			role,
		});
		expect(granted.status).toBe(200);
		return id;
	}

	beforeEach(async () => {
		roles = await seedWorkspaceRoles();
		slug = roles.workspace.slug;
		workspaceId = roles.workspace.id;
		ownerHeaders = authHeaders(roles.owner.token, slug);
		memberHeaders = authHeaders(roles.member.token, slug);
		viewerHeaders = authHeaders(roles.viewer.token, slug);
		admin = await addPerson("admin");
		pat = await addPerson("member");
		({ id: sourceProjectId } = await seedProject(workspaceId, "SRC"));
	});

	it("keeps project creation off by default and refuses before validation", async () => {
		const memberCreate = await rest("POST", "/api/projects", memberHeaders, {
			name: "Member Project",
			key: "MEMB",
		});
		expect(memberCreate.status).toBe(403);

		// PROJ-895: an unauthorized caller must not get schema feedback.
		const memberInvalid = await rest("POST", "/api/projects", memberHeaders, { key: "1BAD" });
		expect(memberInvalid.status).toBe(403);

		const viewerCreate = await rest("POST", "/api/projects", viewerHeaders, {
			name: "Viewer Project",
			key: "VIEW",
		});
		expect(viewerCreate.status).toBe(403);

		const memberMcp = await mcpCall(
			workspaceId,
			"create_project",
			{
				name: "Member Project",
				key: "MEMB",
			},
			memberHeaders
		);
		expect(toolError(memberMcp)?.code).toBe("forbidden");

		const ownerCreate = await rest("POST", "/api/projects", ownerHeaders, {
			name: "Owner Project",
			key: "OWNR",
		});
		expect(ownerCreate.status).toBe(201);
		expect(await listKeys(memberHeaders)).toEqual([]);
	});

	it("lets a workspace admin delegate creation; the creator gets an admin grant on the new project only", async () => {
		const delegated = await setCapability(roles.member.user.id, true, admin.headers);
		expect(delegated.status).toBe(200);

		const workspace = await rest("GET", `/api/workspaces/${slug}`, memberHeaders);
		expect(workspace.status).toBe(200);
		const wsBody = (await workspace.json()) as {
			currentUserRole: string;
			currentUserCanCreateProjects: boolean;
			members: Array<{ id: string; role: string; canCreateProjects: boolean }>;
		};
		expect(wsBody.currentUserRole).toBe("member");
		expect(wsBody.currentUserCanCreateProjects).toBe(true);
		expect(wsBody.members.find((m) => m.id === roles.member.user.id)?.canCreateProjects).toBe(true);

		const created = await rest("POST", "/api/projects", memberHeaders, {
			name: "Alpha",
			key: "ALPHA",
		});
		expect(created.status).toBe(201);
		const project = (await created.json()) as { id: string; key: string; slug: string };
		expect(project.key).toBe("ALPHA");

		const creatorGet = await rest("GET", `/api/projects/${project.id}`, memberHeaders);
		expect(creatorGet.status).toBe(200);

		expect(await listKeys(memberHeaders)).toEqual(["ALPHA"]);
		expect(await listKeys(pat.headers)).toEqual([]);
		expect(await listKeys(ownerHeaders)).toEqual(["ALPHA", "SRC"]);

		expect((await writableRoles(memberHeaders)).get("ALPHA")).toBe("admin");
		expect((await writableRoles(pat.headers)).has("ALPHA")).toBe(false);

		const patGet = await rest("GET", `/api/projects/${project.id}`, pat.headers);
		expect(patGet.status).toBe(404);

		const grant = await env.DB.prepare(
			"SELECT role FROM project_access_grants WHERE project_id = ? AND user_id = ?"
		)
			.bind(project.id, roles.member.user.id)
			.first<{ role: string }>();
		expect(grant?.role).toBe("admin");

		// The new project's access did not reuse or add any workspace group.
		const groupRows = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM group_project_grants WHERE project_id = ?"
		)
			.bind(project.id)
			.first<{ n: number }>();
		expect(groupRows?.n).toBe(0);
		const groupCount = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM user_groups WHERE workspace_id = ?"
		)
			.bind(workspaceId)
			.first<{ n: number }>();
		expect(groupCount?.n).toBe(0);
	});

	it("does not hand orphan workspace wiki pages to a delegated creator", async () => {
		const page = await seedOrphanWikiPage(workspaceId, roles.owner.user.id);
		const projectIdOfPage = async () =>
			(
				await env.DB.prepare("SELECT project_id FROM wiki_pages WHERE id = ?")
					.bind(page.id)
					.first<{ project_id: string | null }>()
			)?.project_id ?? null;

		expect((await setCapability(roles.member.user.id, true, admin.headers)).status).toBe(200);
		const delegated = await rest("POST", "/api/projects", memberHeaders, {
			name: "Delegated Project",
			key: "DELE",
		});
		expect(delegated.status).toBe(201);
		expect(await projectIdOfPage()).toBeNull();

		const adminCreated = await rest("POST", "/api/projects", ownerHeaders, {
			name: "Admin Project",
			key: "ADMI",
		});
		expect(adminCreated.status).toBe(201);
		const adminProject = (await adminCreated.json()) as { id: string };
		expect(await projectIdOfPage()).toBe(adminProject.id);
	});

	it("supports creation and listing through MCP for a delegated member", async () => {
		expect((await setCapability(roles.member.user.id, true)).status).toBe(200);

		const created = await mcpCall<{ content: Array<{ text: string }> }>(
			workspaceId,
			"create_project",
			{ name: "MCP Alpha", key: "MCPA" },
			memberHeaders
		);
		expect(mcpData<{ id: string; key: string }>(created).key).toBe("MCPA");

		const listed = mcpData<Array<{ key: string }>>(
			await mcpCall(workspaceId, "list_projects", {}, memberHeaders)
		);
		expect(listed.map((p) => p.key).sort()).toEqual(["MCPA"]);

		const grant = await env.DB.prepare(
			`SELECT pag.role FROM project_access_grants pag
			   JOIN projects p ON p.id = pag.project_id
			  WHERE p.workspace_id = ? AND p.key = ? AND pag.user_id = ?`
		)
			.bind(workspaceId, "MCPA", roles.member.user.id)
			.first<{ role: string }>();
		expect(grant?.role).toBe("admin");
	});

	it("records who turned project creation on or off and the new value", async () => {
		const activity = async () =>
			(
				await env.DB.prepare(
					"SELECT actor_id, action, entity_id, diff FROM activity WHERE workspace_id = ? AND entity_type = 'workspace' ORDER BY created_at DESC, rowid DESC"
				)
					.bind(workspaceId)
					.all<{ actor_id: string; action: string; entity_id: string; diff: string }>()
			).results;

		expect((await setCapability(roles.member.user.id, true, admin.headers)).status).toBe(200);
		expect(await activity()).toEqual([
			{
				actor_id: admin.id,
				action: "updated",
				entity_id: workspaceId,
				diff: JSON.stringify({ userId: roles.member.user.id, canCreateProjects: true }),
			},
		]);

		expect((await setCapability(roles.member.user.id, false, ownerHeaders)).status).toBe(200);
		const rows = await activity();
		expect(rows).toHaveLength(2);
		expect(rows[0].actor_id).toBe(roles.owner.user.id);
		expect(JSON.parse(rows[0].diff)).toEqual({
			userId: roles.member.user.id,
			canCreateProjects: false,
		});
	});

	it("does not create indirect access through an existing group or change unrelated project roles", async () => {
		const hidden = await seedProject(workspaceId, "HIDDN");
		const groupId = await createGroupWithGrant(
			"Team",
			[roles.member.user.id, pat.id],
			sourceProjectId,
			"viewer"
		);

		expect((await setCapability(roles.member.user.id, true)).status).toBe(200);
		const created = await rest("POST", "/api/projects", memberHeaders, {
			name: "New Initiative",
			key: "NEWIN",
		});
		expect(created.status).toBe(201);
		const project = (await created.json()) as { id: string };

		// The existing group peer keeps access to SRC and does not see the new project.
		expect(await listKeys(pat.headers)).toEqual(["SRC"]);
		expect(await listKeys(memberHeaders)).toEqual(["NEWIN", "SRC"]);

		// The creator's role on SRC is still viewer (via the group).
		expect((await rest("GET", `/api/projects/${sourceProjectId}`, memberHeaders)).status).toBe(200);
		expect(
			(
				await rest("PATCH", `/api/projects/${sourceProjectId}`, memberHeaders, {
					name: "Should Not Change",
				})
			).status
		).toBe(403);
		expect((await writableRoles(memberHeaders)).has("SRC")).toBe(false);
		expect((await rest("GET", `/api/projects/${hidden.id}`, memberHeaders)).status).toBe(404);

		// No grant for NEWIN was attached to the existing group, and group membership is unchanged.
		const newGroupGrants = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM group_project_grants WHERE project_id = ?"
		)
			.bind(project.id)
			.first<{ n: number }>();
		expect(newGroupGrants?.n).toBe(0);
		const groupMembers = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM user_group_members WHERE group_id = ?"
		)
			.bind(groupId)
			.first<{ n: number }>();
		expect(groupMembers?.n).toBe(2);
	});

	it("lets an explicitly delegated workspace viewer create and manage a project", async () => {
		expect((await setCapability(roles.viewer.user.id, true)).status).toBe(200);
		const created = await rest("POST", "/api/projects", viewerHeaders, {
			name: "Viewer Created",
			key: "VCRE",
		});
		expect(created.status).toBe(201);
		const project = (await created.json()) as { id: string };

		const update = await rest("PATCH", `/api/projects/${project.id}`, viewerHeaders, {
			name: "Viewer Renamed",
		});
		expect(update.status).toBe(200);

		expect((await setCapability(roles.viewer.user.id, false)).status).toBe(200);
		const blocked = await rest("POST", "/api/projects", viewerHeaders, {
			name: "Second",
			key: "SCND",
		});
		expect(blocked.status).toBe(403);
	});

	it("revoking creation stops new projects while leaving the existing project grant intact", async () => {
		await seedGroupGrant(workspaceId, roles.member.user.id, sourceProjectId, "viewer");
		expect((await setCapability(roles.member.user.id, true, admin.headers)).status).toBe(200);

		const created = await rest("POST", "/api/projects", memberHeaders, {
			name: "Kept",
			key: "KEPT",
		});
		expect(created.status).toBe(201);
		const project = (await created.json()) as { id: string };

		expect((await setCapability(roles.member.user.id, false, admin.headers)).status).toBe(200);

		const newRest = await rest("POST", "/api/projects", memberHeaders, {
			name: "Blocked",
			key: "BLCK",
		});
		expect(newRest.status).toBe(403);
		const newMcp = await mcpCall(
			workspaceId,
			"create_project",
			{
				name: "Blocked",
				key: "BLCK",
			},
			memberHeaders
		);
		expect(toolError(newMcp)?.code).toBe("forbidden");

		// The existing project's explicit admin grant is independent of the delegation flag.
		expect(await listKeys(memberHeaders)).toEqual(["KEPT", "SRC"]);
		expect((await rest("GET", `/api/projects/${project.id}`, memberHeaders)).status).toBe(200);
		expect(
			(
				await rest("PATCH", `/api/projects/${project.id}`, memberHeaders, {
					name: "Still Managed",
				})
			).status
		).toBe(200);
		expect((await rest("GET", `/api/projects/${sourceProjectId}`, memberHeaders)).status).toBe(200);

		// Revoking the project grant separately ends management of the existing project.
		const revokeGrant = await rest(
			"DELETE",
			`/api/projects/${project.id}/access/${roles.member.user.id}`,
			ownerHeaders
		);
		expect(revokeGrant.status).toBe(200);
		expect((await rest("GET", `/api/projects/${project.id}`, memberHeaders)).status).toBe(404);
		expect(await listKeys(memberHeaders)).toEqual(["SRC"]);
		expect(
			(
				await rest("PATCH", `/api/projects/${project.id}`, memberHeaders, {
					name: "No Longer Managed",
				})
			).status
		).toBe(403);
	});

	it("does not grant workspace administration or access to unrelated projects", async () => {
		expect((await setCapability(roles.member.user.id, true)).status).toBe(200);

		expect(
			(await rest("POST", `/api/workspaces/${slug}/groups`, memberHeaders, { name: "Sneaky" }))
				.status
		).toBe(403);
		expect(
			(
				await rest("POST", `/api/workspaces/${slug}/members`, memberHeaders, {
					email: "invite@example.com",
					role: "member",
				})
			).status
		).toBe(403);
		expect(
			(await rest("PATCH", `/api/workspaces/${slug}`, memberHeaders, { name: "Renamed WS" })).status
		).toBe(403);
		expect(
			(
				await rest(
					"PATCH",
					`/api/workspaces/${slug}/members/${roles.viewer.user.id}`,
					memberHeaders,
					{ role: "member" }
				)
			).status
		).toBe(403);
		expect((await setCapability(roles.viewer.user.id, true, memberHeaders)).status).toBe(403);
		expect((await rest("GET", `/api/workspaces/${slug}/member-groups`, memberHeaders)).status).toBe(
			403
		);

		expect((await rest("GET", `/api/projects/${sourceProjectId}`, memberHeaders)).status).toBe(404);
		expect(
			(
				await rest("PATCH", `/api/projects/${sourceProjectId}`, memberHeaders, {
					name: "Hacked",
				})
			).status
		).toBe(403);
		expect((await rest("DELETE", `/api/projects/${sourceProjectId}`, memberHeaders)).status).toBe(
			403
		);

		const membership = await env.DB.prepare(
			"SELECT role, can_create_projects FROM workspace_members WHERE workspace_id = ? AND user_id = ?"
		)
			.bind(workspaceId, roles.member.user.id)
			.first<{ role: string; can_create_projects: number }>();
		expect(membership?.role).toBe("member");
		expect(membership?.can_create_projects).toBe(1);
	});

	it("compares project settings updates across creator, member, admin and owner on REST and MCP", async () => {
		expect((await setCapability(roles.member.user.id, true)).status).toBe(200);
		const created = await rest("POST", "/api/projects", memberHeaders, {
			name: "Settings",
			key: "SETT",
		});
		expect(created.status).toBe(201);
		const project = (await created.json()) as { id: string };

		// Give Pat a project-member grant via a group so they are a visible non-admin member.
		await createGroupWithGrant("Settings Team", [pat.id], project.id, "member");

		expect(
			(
				await rest("PATCH", `/api/projects/${project.id}`, memberHeaders, {
					name: "Creator Renamed",
				})
			).status
		).toBe(200);

		const mcpUpdate = await mcpCall(
			workspaceId,
			"update_project",
			{ id: project.id, description: "Creator edited" },
			memberHeaders
		);
		expect(toolError(mcpUpdate)).toBeUndefined();
		const fetched = (await (
			await rest("GET", `/api/projects/${project.id}`, memberHeaders)
		).json()) as { name: string; description: string };
		expect(fetched.name).toBe("Creator Renamed");
		expect(fetched.description).toBe("Creator edited");

		expect(
			(await rest("PATCH", `/api/projects/${project.id}`, pat.headers, { name: "Pat No" })).status
		).toBe(403);
		expect(
			(
				await rest("PATCH", `/api/projects/${project.id}`, admin.headers, {
					name: "Admin Renamed",
				})
			).status
		).toBe(200);
		expect(
			(
				await rest("PATCH", `/api/projects/${project.id}`, ownerHeaders, {
					name: "Owner Renamed",
				})
			).status
		).toBe(200);
		expect(
			(await rest("PATCH", `/api/projects/${project.id}`, viewerHeaders, { name: "Viewer No" }))
				.status
		).toBe(403);

		// Project deletion stays owner-only.
		expect((await rest("DELETE", `/api/projects/${project.id}`, memberHeaders)).status).toBe(403);
		expect((await rest("DELETE", `/api/projects/${project.id}`, admin.headers)).status).toBe(403);
		expect((await rest("DELETE", `/api/projects/${project.id}`, ownerHeaders)).status).toBe(200);
	});

	it("lets an existing project-admin group grant update project settings", async () => {
		const { id: projectId } = await seedProject(workspaceId, "GRPA");
		await createGroupWithGrant("Project Admins", [pat.id], projectId, "admin");
		expect(
			(await rest("PATCH", `/api/projects/${projectId}`, pat.headers, { name: "Group Admin" }))
				.status
		).toBe(200);
		expect((await rest("DELETE", `/api/projects/${projectId}`, pat.headers)).status).toBe(403);
	});

	it("rolls back the project row when the initial access grant cannot be written", async () => {
		expect((await setCapability(roles.member.user.id, true)).status).toBe(200);
		await env.DB.prepare(
			`CREATE TRIGGER fail_project_grant
			 BEFORE INSERT ON project_access_grants
			 BEGIN
			   SELECT RAISE(ABORT, 'forced grant failure');
			 END`
		).run();
		try {
			const res = await rest("POST", "/api/projects", memberHeaders, {
				name: "Atomic",
				key: "ATOM",
			});
			expect(res.status).not.toBe(201);
		} finally {
			await env.DB.prepare("DROP TRIGGER fail_project_grant").run();
		}

		const project = await env.DB.prepare(
			"SELECT id FROM projects WHERE workspace_id = ? AND key = ?"
		)
			.bind(workspaceId, "ATOM")
			.first<{ id: string }>();
		expect(project).toBeNull();
		const grants = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM project_access_grants WHERE user_id = ?"
		)
			.bind(roles.member.user.id)
			.first<{ n: number }>();
		expect(grants?.n).toBe(0);
	});

	it("removes the access grant when a duplicate-key creation is rejected", async () => {
		expect((await setCapability(roles.member.user.id, true)).status).toBe(200);
		const first = await rest("POST", "/api/projects", memberHeaders, {
			name: "Duplicate",
			key: "DUPE",
		});
		expect(first.status).toBe(201);

		const second = await rest("POST", "/api/projects", memberHeaders, {
			name: "Duplicate Again",
			key: "DUPE",
		});
		expect(second.status).toBe(409);

		const projects = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM projects WHERE workspace_id = ? AND key = ?"
		)
			.bind(workspaceId, "DUPE")
			.first<{ n: number }>();
		expect(projects?.n).toBe(1);
		const grants = await env.DB.prepare(
			`SELECT COUNT(*) AS n FROM project_access_grants pag
			   JOIN projects p ON p.id = pag.project_id
			  WHERE p.workspace_id = ? AND p.key = ? AND pag.user_id = ?`
		)
			.bind(workspaceId, "DUPE", roles.member.user.id)
			.first<{ n: number }>();
		expect(grants?.n).toBe(1);
	});

	it("handles concurrent creations by the same delegated member with separate grants", async () => {
		expect((await setCapability(roles.member.user.id, true)).status).toBe(200);
		await resetRateLimits();
		const [a, b] = await Promise.all([
			SELF.fetch(`${HOST}/api/projects`, {
				method: "POST",
				headers: memberHeaders,
				body: JSON.stringify({ name: "Concurrent A", key: "CONA" }),
			}),
			SELF.fetch(`${HOST}/api/projects`, {
				method: "POST",
				headers: memberHeaders,
				body: JSON.stringify({ name: "Concurrent B", key: "CONB" }),
			}),
		]);
		expect(a.status).toBe(201);
		expect(b.status).toBe(201);
		const projectA = (await a.json()) as { id: string };
		const projectB = (await b.json()) as { id: string };

		const grants = await env.DB.prepare(
			`SELECT project_id, role FROM project_access_grants WHERE user_id = ? ORDER BY project_id`
		)
			.bind(roles.member.user.id)
			.all<{ project_id: string; role: string }>();
		expect(grants.results).toHaveLength(2);
		expect(grants.results.map((g) => g.role)).toEqual(["admin", "admin"]);
		expect(new Set(grants.results.map((g) => g.project_id))).toEqual(
			new Set([projectA.id, projectB.id])
		);
		expect(await listKeys(memberHeaders)).toEqual(["CONA", "CONB"]);
	});
});

describe("anonymous public viewer with delegated capability", () => {
	let slug: string;
	let workspaceId: string;
	let publicUserId: string;
	let projectId: string;
	let freshIp = 0;

	const nextIp = () => `10.80.${freshIp >> 8}.${freshIp++ & 255}`;

	async function anon(path: string, init: { method?: string; body?: unknown } = {}) {
		await resetRateLimits();
		return SELF.fetch(`${HOST}${path}`, {
			method: init.method ?? "GET",
			headers: {
				"X-Workspace-Slug": slug,
				"Content-Type": "application/json",
				"CF-Connecting-IP": nextIp(),
			},
			...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
		});
	}

	beforeEach(async () => {
		await resetRateLimits();
		env.PUBLIC_READ_ONLY = "true";
		const workspace = await seedWorkspace();
		slug = workspace.slug;
		workspaceId = workspace.id;
		const me = (await (
			await SELF.fetch(`${HOST}/auth/me`, {
				headers: { "X-Workspace-Slug": slug, "CF-Connecting-IP": nextIp() },
			})
		).json()) as { user: { id: string } };
		publicUserId = me.user.id;
		await seedMember(workspaceId, publicUserId, "viewer");
		await env.DB.prepare(
			"UPDATE workspace_members SET can_create_projects = 1 WHERE workspace_id = ? AND user_id = ?"
		)
			.bind(workspaceId, publicUserId)
			.run();
		({ id: projectId } = await seedProject(workspaceId, "PUBP"));
		await env.DB.prepare(
			"INSERT INTO project_access_grants (project_id, user_id, role) VALUES (?, ?, 'admin')"
		)
			.bind(projectId, publicUserId)
			.run();
	});

	it("still cannot create or manage project access over REST or MCP", async () => {
		const create = await anon("/api/projects", {
			method: "POST",
			body: { name: "Nope", key: "NOPE" },
		});
		expect(create.status).toBe(403);
		expect(await create.json()).toEqual({ error: PUBLIC_VIEWER_READ_ONLY });

		const list = await anon(`/api/projects/${projectId}/access`);
		expect(list.status).toBe(403);
		expect(await list.json()).toEqual({ error: PUBLIC_VIEWER_READ_ONLY });

		const put = await anon(`/api/projects/${projectId}/access/${publicUserId}`, {
			method: "PUT",
			body: { role: "viewer" },
		});
		expect(put.status).toBe(403);
		expect(await put.json()).toEqual({ error: PUBLIC_VIEWER_READ_ONLY });

		await resetRateLimits();
		const mcpRes = await SELF.fetch(`${HOST}/mcp/${workspaceId}`, {
			method: "POST",
			headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "create_project", arguments: { name: "Nope", key: "NOPE" } },
			}),
		});
		expect(toolError(await mcpRes.json())).toMatchObject({
			code: "forbidden",
			message: PUBLIC_VIEWER_READ_ONLY,
		});

		const row = await env.DB.prepare(
			"SELECT id FROM projects WHERE workspace_id = ? AND key = 'NOPE'"
		)
			.bind(workspaceId)
			.first<{ id: string }>();
		expect(row).toBeNull();
	});
});

// Kept here so the teardown also runs if an assertion above fails before the env is cleared.
afterEach(() => {
	env.PUBLIC_READ_ONLY = undefined;
});
