import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
	projectAccessByUser,
	usersWithProjectReadAccess,
	visibleProjectIds,
} from "../services/access";
import type { ServiceCtx } from "../services/types";
import {
	authHeaders,
	type JsonRpcError,
	type JsonRpcResult,
	seedIssue,
	seedMember,
	seedProject,
	seedToken,
	seedUser,
	seedUserToken,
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

describe("direct project access grants", () => {
	let roles: Awaited<ReturnType<typeof seedWorkspaceRoles>>;
	let slug: string;
	let workspaceId: string;
	let ownerHeaders: Record<string, string>;
	let memberHeaders: Record<string, string>;
	let viewerHeaders: Record<string, string>;
	let admin: Person;
	let pat: Person;
	let outsider: Person;

	async function addPerson(role: string): Promise<Person> {
		const user = await seedUser(`person-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(workspaceId, user.id, role);
		const token = await seedToken(workspaceId, user.id);
		return { id: user.id, email: user.email, token, headers: authHeaders(token, slug) };
	}

	async function delegateCreation(): Promise<void> {
		const res = await rest(
			"PATCH",
			`/api/workspaces/${slug}/members/${roles.member.user.id}/permissions`,
			ownerHeaders,
			{ canCreateProjects: true }
		);
		expect(res.status).toBe(200);
	}

	async function createProject(
		name: string,
		key: string,
		headers = memberHeaders
	): Promise<{ id: string; key: string }> {
		const res = await rest("POST", "/api/projects", headers, { name, key });
		expect(res.status).toBe(201);
		return (await res.json()) as { id: string; key: string };
	}

	async function grant(
		projectId: string,
		userId: string,
		role: string,
		headers = memberHeaders
	): Promise<Response> {
		return rest("PUT", `/api/projects/${projectId}/access/${userId}`, headers, { role });
	}

	async function listAccess(projectId: string, headers: Record<string, string>) {
		const res = await rest("GET", `/api/projects/${projectId}/access`, headers);
		return {
			res,
			body: (await res.json()) as { grants?: Array<{ userId: string; role: string }> },
		};
	}

	async function listKeys(headers: Record<string, string>): Promise<string[]> {
		const res = await rest("GET", "/api/projects?orderBy=recent", headers);
		expect(res.status).toBe(200);
		return ((await res.json()) as Array<{ key: string }>).map((row) => row.key).sort();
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
		outsider = await addPerson("member");
	});

	describe("collaborators on a creator's project", () => {
		let project: { id: string };
		let issue: { id: string };

		beforeEach(async () => {
			await delegateCreation();
			project = await createProject("Granted", "GNT1");
			issue = await seedIssue(workspaceId, project.id, roles.owner.user.id);
		});

		it("lists the creator as admin, then the people they add", async () => {
			const initial = await listAccess(project.id, memberHeaders);
			expect(initial.res.status).toBe(200);
			expect(initial.body.grants).toEqual([
				expect.objectContaining({
					userId: roles.member.user.id,
					role: "admin",
					email: roles.member.user.email,
				}),
			]);

			expect((await grant(project.id, pat.id, "member")).status).toBe(200);
			const afterGrant = await listAccess(project.id, memberHeaders);
			expect(afterGrant.body.grants).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ userId: pat.id, role: "member", email: pat.email }),
					expect.objectContaining({ userId: roles.member.user.id, role: "admin" }),
				])
			);
		});

		it("a direct member sees that project and no other", async () => {
			const unrelated = await seedProject(workspaceId, "UNREL");
			expect((await grant(project.id, pat.id, "member")).status).toBe(200);
			expect(await listKeys(pat.headers)).toEqual(["GNT1"]);
			expect((await rest("GET", `/api/projects/${unrelated.id}`, pat.headers)).status).toBe(404);
			expect((await rest("GET", `/api/projects/${project.id}`, pat.headers)).status).toBe(200);
			expect((await writableRoles(pat.headers)).get("GNT1")).toBe("member");
			const workspaceProjects = await rest("GET", `/api/workspaces/${slug}/projects`, pat.headers);
			expect(workspaceProjects.status).toBe(200);
			expect(
				((await workspaceProjects.json()) as Array<{ key: string }>).map((row) => row.key)
			).toContain("GNT1");
		});

		// Search uses its own hand-written visibility fragment.
		it("search honours direct grants", async () => {
			expect((await grant(project.id, pat.id, "member")).status).toBe(200);
			const createdIssue = await rest("POST", "/api/issues", pat.headers, {
				projectId: project.id,
				title: "Direct Grant Searchable",
			});
			expect(createdIssue.status).toBe(201);
			const search = async (headers: Record<string, string>) => {
				const res = await rest(
					"GET",
					`/api/issues/search?q=${encodeURIComponent("Direct Grant Searchable")}`,
					headers
				);
				expect(res.status).toBe(200);
				return (await res.json()) as Array<{ title: string }>;
			};
			expect(
				(await search(pat.headers)).some((hit) => hit.title === "Direct Grant Searchable")
			).toBe(true);
			expect(
				(await search(outsider.headers)).some((hit) => hit.title === "Direct Grant Searchable")
			).toBe(false);
		});

		it("a member can write inside the project but not change settings; a viewer only reads", async () => {
			expect((await grant(project.id, pat.id, "member")).status).toBe(200);
			expect(
				(
					await rest("PATCH", `/api/issues/${issue.id}`, pat.headers, {
						title: "Member edited",
					})
				).status
			).toBe(200);
			expect(
				(await rest("PATCH", `/api/projects/${project.id}`, pat.headers, { name: "No" })).status
			).toBe(403);

			expect((await grant(project.id, pat.id, "viewer")).status).toBe(200);
			expect((await writableRoles(pat.headers)).has("GNT1")).toBe(false);
			expect(
				(
					await rest("PATCH", `/api/issues/${issue.id}`, pat.headers, {
						title: "Viewer edit",
					})
				).status
			).toBe(403);
			expect((await rest("GET", `/api/issues/${issue.id}`, pat.headers)).status).toBe(200);
		});

		it("revoking the grant hides the project again, and can be repeated", async () => {
			expect((await grant(project.id, pat.id, "member")).status).toBe(200);
			expect(
				(await rest("DELETE", `/api/projects/${project.id}/access/${pat.id}`, memberHeaders)).status
			).toBe(200);
			expect((await rest("GET", `/api/projects/${project.id}`, pat.headers)).status).toBe(404);
			expect((await rest("GET", `/api/issues/${issue.id}`, pat.headers)).status).toBe(404);
			expect(await listKeys(pat.headers)).toEqual([]);
			// Repeating the removal is harmless.
			expect(
				(await rest("DELETE", `/api/projects/${project.id}/access/${pat.id}`, memberHeaders)).status
			).toBe(200);

			const groups = await env.DB.prepare(
				"SELECT COUNT(*) AS n FROM user_groups WHERE workspace_id = ?"
			)
				.bind(workspaceId)
				.first<{ n: number }>();
			expect(groups?.n).toBe(0);
		});
	});

	it("manages direct grants through MCP and accepts a project key", async () => {
		await delegateCreation();
		const project = await createProject("MCP Grants", "MCPG");

		const initial = mcpData<{ grants: Array<{ userId: string; role: string }> }>(
			await mcpCall(workspaceId, "list_project_access", { projectId: "MCPG" }, memberHeaders)
		);
		expect(initial.grants).toEqual([
			expect.objectContaining({ userId: roles.member.user.id, role: "admin" }),
		]);

		const set = await mcpCall(
			workspaceId,
			"set_project_access",
			{ projectId: project.id, userId: pat.id, role: "member" },
			memberHeaders
		);
		expect(toolError(set)).toBeUndefined();
		expect((await rest("GET", `/api/projects/${project.id}`, pat.headers)).status).toBe(200);

		const afterSet = mcpData<{ grants: Array<{ userId: string; role: string }> }>(
			await mcpCall(workspaceId, "list_project_access", { projectId: project.id }, memberHeaders)
		);
		expect(afterSet.grants).toEqual(
			expect.arrayContaining([expect.objectContaining({ userId: pat.id, role: "member" })])
		);

		const removed = await mcpCall(
			workspaceId,
			"remove_project_access",
			{ projectId: project.id, userId: pat.id },
			memberHeaders
		);
		expect(toolError(removed)).toBeUndefined();
		expect((await rest("GET", `/api/projects/${project.id}`, pat.headers)).status).toBe(404);
	});

	it("refuses a direct grant to the public viewer and keeps publishing on the group", async () => {
		await delegateCreation();
		const project = await createProject("Public attempt", "PUBX");
		const pub = await seedUser("public-viewer@projektor.local");
		await seedMember(workspaceId, pub.id, "viewer");
		const grantRows = async () =>
			(
				await env.DB.prepare(
					"SELECT COUNT(*) AS n FROM project_access_grants WHERE project_id = ? AND user_id = ?"
				)
					.bind(project.id, pub.id)
					.first<{ n: number }>()
			)?.n;

		const refused = await grant(project.id, pub.id, "viewer");
		expect(refused.status).toBe(403);
		expect(((await refused.json()) as { error?: string }).error).toMatch(/Public viewers group/);
		expect(await grantRows()).toBe(0);

		// A workspace owner is refused too: publishing is a group decision, never a direct grant.
		expect((await grant(project.id, pub.id, "member", ownerHeaders)).status).toBe(403);
		expect(await grantRows()).toBe(0);

		const overMcp = await mcpCall(
			workspaceId,
			"set_project_access",
			{ projectId: project.id, userId: pub.id, role: "viewer" },
			memberHeaders
		);
		expect(toolError(overMcp)?.code).toBe("forbidden");
		expect(await grantRows()).toBe(0);

		// Granting the project to the Public viewers group still publishes it.
		await createGroupWithGrant("Public viewers", [pub.id], project.id, "viewer");
		const pubToken = await seedToken(workspaceId, pub.id);
		expect(await listKeys(authHeaders(pubToken, slug))).toContain("PUBX");
	});

	it("refuses access management to project members, project viewers and everyone without access", async () => {
		await delegateCreation();
		const project = await createProject("Matrix", "MATX");
		const viewerUser = await addPerson("member");
		expect((await grant(project.id, pat.id, "member")).status).toBe(200);
		expect((await grant(project.id, outsider.id, "viewer")).status).toBe(200);
		const noAccess = await addPerson("member");
		const projectViewer = outsider;

		for (const headers of [pat.headers, projectViewer.headers]) {
			const list = await rest("GET", `/api/projects/${project.id}/access`, headers);
			expect(list.status).toBe(403);
			const set = await grant(project.id, viewerUser.id, "viewer", headers);
			expect(set.status).toBe(403);
			const remove = await rest("DELETE", `/api/projects/${project.id}/access/${pat.id}`, headers);
			expect(remove.status).toBe(403);
		}

		for (const headers of [noAccess.headers, viewerHeaders]) {
			expect((await rest("GET", `/api/projects/${project.id}/access`, headers)).status).toBe(404);
			expect((await grant(project.id, viewerUser.id, "viewer", headers)).status).toBe(404);
			expect(
				(await rest("DELETE", `/api/projects/${project.id}/access/${pat.id}`, headers)).status
			).toBe(404);
		}
	});

	it("lets a workspace admin and owner manage direct grants on a project someone else created", async () => {
		await delegateCreation();
		const project = await createProject("Matrix", "MATX");
		const viewerUser = await addPerson("member");
		const noAccess = await addPerson("member");
		expect((await rest("GET", `/api/projects/${project.id}/access`, admin.headers)).status).toBe(
			200
		);
		expect((await grant(project.id, noAccess.id, "member", admin.headers)).status).toBe(200);
		expect((await listAccess(project.id, memberHeaders)).body.grants).toEqual(
			expect.arrayContaining([expect.objectContaining({ userId: noAccess.id, role: "member" })])
		);
		expect(
			(await rest("DELETE", `/api/projects/${project.id}/access/${noAccess.id}`, admin.headers))
				.status
		).toBe(200);

		expect((await grant(project.id, viewerUser.id, "viewer", ownerHeaders)).status).toBe(200);
		expect(
			(await rest("DELETE", `/api/projects/${project.id}/access/${viewerUser.id}`, ownerHeaders))
				.status
		).toBe(200);
	});

	it("rejects non-members as targets and keeps projects scoped to their workspace", async () => {
		await delegateCreation();
		const project = await createProject("Isolation", "ISO1");

		const otherWorkspace = await seedWorkspace();
		const foreignUser = await seedUser(`foreign-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(otherWorkspace.id, foreignUser.id, "member");
		const otherProject = await seedProject(otherWorkspace.id, "WSBP");

		const crossTarget = await grant(project.id, foreignUser.id, "member");
		expect(crossTarget.status).toBe(400);
		const crossTargetBody = (await crossTarget.json()) as {
			error?: { fieldErrors?: Record<string, string[]> };
		};
		expect(crossTargetBody.error?.fieldErrors?.userId).toEqual([
			"User is not a member of this workspace",
		]);
		const rows = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM project_access_grants WHERE project_id = ? AND user_id = ?"
		)
			.bind(project.id, foreignUser.id)
			.first<{ n: number }>();
		expect(rows?.n).toBe(0);

		// A project in another workspace is invisible to this workspace's access routes.
		for (const [method, path] of [
			["GET", `/api/projects/${otherProject.id}/access`],
			["PUT", `/api/projects/${otherProject.id}/access/${pat.id}`],
			["DELETE", `/api/projects/${otherProject.id}/access/${pat.id}`],
		] as const) {
			const res = await rest(
				method,
				path,
				ownerHeaders,
				method === "PUT" ? { role: "member" } : undefined
			);
			expect(res.status, `${method} ${path}`).toBe(404);
		}

		// Creation capability is per workspace: wsA delegation does not carry into wsB.
		await seedMember(otherWorkspace.id, roles.member.user.id, "member");
		const userScopedToken = await seedUserToken(roles.member.user.id);
		const crossCreate = await rest(
			"POST",
			"/api/projects",
			authHeaders(userScopedToken, otherWorkspace.slug),
			{ name: "Cross", key: "CROSS" }
		);
		expect(crossCreate.status).toBe(403);

		// A direct grant in wsA does not make the wsA project visible from wsB.
		const crossRead = await rest(
			"GET",
			`/api/projects/${project.id}`,
			authHeaders(userScopedToken, otherWorkspace.slug)
		);
		expect(crossRead.status).toBe(404);
	});

	describe("someone with a group viewer grant", () => {
		let project: { id: string };
		let issue: { id: string };
		let groupId: string;

		beforeEach(async () => {
			await delegateCreation();
			project = await createProject("Combined", "CMBD");
			issue = await seedIssue(workspaceId, project.id, roles.owner.user.id);
			groupId = await createGroupWithGrant("Readers", [pat.id], project.id, "viewer");
		});

		it("gets the stronger role of a direct grant", async () => {
			const unrelated = await seedProject(workspaceId, "NONE");
			// Group viewer: read only.
			expect((await rest("GET", `/api/projects/${project.id}`, pat.headers)).status).toBe(200);
			expect(
				(await rest("PATCH", `/api/issues/${issue.id}`, pat.headers, { title: "No" })).status
			).toBe(403);
			expect((await rest("GET", `/api/projects/${unrelated.id}`, pat.headers)).status).toBe(404);

			// Direct member strengthens the effective role despite the viewer group grant.
			expect((await grant(project.id, pat.id, "member")).status).toBe(200);
			expect(
				(await rest("PATCH", `/api/issues/${issue.id}`, pat.headers, { title: "Yes" })).status
			).toBe(200);
			expect(
				(await rest("PATCH", `/api/projects/${project.id}`, pat.headers, { name: "No" })).status
			).toBe(403);

			// Direct admin makes the user a project admin even though the group is viewer.
			expect((await grant(project.id, pat.id, "admin")).status).toBe(200);
			expect(
				(await rest("PATCH", `/api/projects/${project.id}`, pat.headers, { name: "Pat Admin" }))
					.status
			).toBe(200);
			expect((await rest("GET", `/api/projects/${project.id}/access`, pat.headers)).status).toBe(
				200
			);
		});

		it("keeps the group's role when the direct grant goes, and nothing once both are gone", async () => {
			expect((await grant(project.id, pat.id, "admin")).status).toBe(200);
			expect(
				(await rest("DELETE", `/api/projects/${project.id}/access/${pat.id}`, memberHeaders)).status
			).toBe(200);
			expect((await rest("GET", `/api/projects/${project.id}`, pat.headers)).status).toBe(200);
			expect(
				(await rest("PATCH", `/api/issues/${issue.id}`, pat.headers, { title: "No again" })).status
			).toBe(403);
			expect((await rest("GET", `/api/projects/${project.id}/access`, pat.headers)).status).toBe(
				403
			);

			// Losing the group grant as well removes access entirely.
			expect(
				(
					await rest(
						"DELETE",
						`/api/workspaces/${slug}/groups/${groupId}/grants/${project.id}`,
						ownerHeaders
					)
				).status
			).toBe(200);
			expect((await rest("GET", `/api/projects/${project.id}`, pat.headers)).status).toBe(404);
		});
	});

	it("clears direct grants when a member is removed and does not restore them on re-invite", async () => {
		await delegateCreation();
		const project = await createProject("Cleanup", "CLNP");
		expect((await grant(project.id, pat.id, "member")).status).toBe(200);

		const removed = await rest(
			"DELETE",
			`/api/workspaces/${slug}/members/${roles.member.user.id}`,
			ownerHeaders
		);
		expect(removed.status).toBe(200);

		const creatorGrants = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM project_access_grants WHERE project_id = ? AND user_id = ?"
		)
			.bind(project.id, roles.member.user.id)
			.first<{ n: number }>();
		expect(creatorGrants?.n).toBe(0);
		const patGrants = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM project_access_grants WHERE project_id = ? AND user_id = ?"
		)
			.bind(project.id, pat.id)
			.first<{ n: number }>();
		expect(patGrants?.n).toBe(1);
		expect((await rest("GET", `/api/projects/${project.id}`, pat.headers)).status).toBe(200);

		const invite = await rest("POST", `/api/workspaces/${slug}/members`, ownerHeaders, {
			email: roles.member.user.email,
			role: "member",
		});
		expect(invite.status).toBe(201);
		const newToken = await seedToken(workspaceId, roles.member.user.id);
		const newHeaders = authHeaders(newToken, slug);
		expect((await rest("GET", `/api/projects/${project.id}`, newHeaders)).status).toBe(404);
		expect(await listKeys(newHeaders)).toEqual([]);
		expect(
			(await rest("POST", "/api/projects", newHeaders, { name: "Again", key: "AGAIN" })).status
		).toBe(403);
	});

	it("removes direct grants when the project is deleted, while deletion stays owner-only", async () => {
		await delegateCreation();
		const project = await createProject("Delete Me", "DELM");
		expect((await grant(project.id, pat.id, "member")).status).toBe(200);

		expect((await rest("DELETE", `/api/projects/${project.id}`, memberHeaders)).status).toBe(403);
		expect((await rest("DELETE", `/api/projects/${project.id}`, admin.headers)).status).toBe(403);
		expect((await rest("DELETE", `/api/projects/${project.id}`, ownerHeaders)).status).toBe(200);

		const grants = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM project_access_grants WHERE project_id = ?"
		)
			.bind(project.id)
			.first<{ n: number }>();
		expect(grants?.n).toBe(0);
		expect((await rest("GET", `/api/projects/${project.id}`, pat.headers)).status).toBe(404);
	});

	it("keeps concurrent upserts single-row and concurrent revokes idempotent", async () => {
		const created = await rest("POST", "/api/projects", ownerHeaders, {
			name: "Concurrent Grants",
			key: "CONG",
		});
		expect(created.status).toBe(201);
		const project = (await created.json()) as { id: string };

		await resetRateLimits();
		const sets = await Promise.all(
			Array.from({ length: 5 }, () =>
				SELF.fetch(`${HOST}/api/projects/${project.id}/access/${pat.id}`, {
					method: "PUT",
					headers: ownerHeaders,
					body: JSON.stringify({ role: "member" }),
				})
			)
		);
		expect(sets.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);

		const rows = await env.DB.prepare(
			"SELECT role FROM project_access_grants WHERE project_id = ? AND user_id = ?"
		)
			.bind(project.id, pat.id)
			.all<{ role: string }>();
		expect(rows.results).toEqual([{ role: "member" }]);

		await resetRateLimits();
		const removes = await Promise.all(
			Array.from({ length: 2 }, () =>
				SELF.fetch(`${HOST}/api/projects/${project.id}/access/${pat.id}`, {
					method: "DELETE",
					headers: ownerHeaders,
				})
			)
		);
		expect(removes.map((r) => r.status)).toEqual([200, 200]);
		const count = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM project_access_grants WHERE project_id = ? AND user_id = ?"
		)
			.bind(project.id, pat.id)
			.first<{ n: number }>();
		expect(count?.n).toBe(0);
	});

	it("includes direct grants in visibleProjectIds, realtime access maps and read-access fan-out", async () => {
		const created = await rest("POST", "/api/projects", ownerHeaders, {
			name: "Layer Check",
			key: "LAYR",
		});
		expect(created.status).toBe(201);
		const project = (await created.json()) as { id: string };
		expect((await grant(project.id, pat.id, "member", ownerHeaders)).status).toBe(200);

		const ctx = {
			db: env.DB,
			workspaceId,
			userId: pat.id,
			role: "member",
		} as unknown as ServiceCtx;
		expect(await visibleProjectIds(ctx)).toContain(project.id);

		const byUser = await projectAccessByUser({ db: env.DB, workspaceId }, [pat.id, outsider.id]);
		expect(byUser.get(pat.id)?.projectIds).toContain(project.id);
		expect(byUser.get(outsider.id)?.projectIds).not.toContain(project.id);

		const readers = await usersWithProjectReadAccess({ db: env.DB, workspaceId }, project.id, [
			pat.id,
			outsider.id,
		]);
		expect(readers.has(pat.id)).toBe(true);
		expect(readers.has(outsider.id)).toBe(false);
	});
});
