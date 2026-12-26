import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ACCESS_REQUEST_REJECTION_COOLDOWN_SECONDS,
	approveAccessRequest,
	listAccessRequests,
	rejectAccessRequest,
	requestWorkspaceAccess,
} from "../services/access-requests";
import { ConflictError } from "../services/errors";
import { ensureUserProvisioned, resetProvisioningCacheForTests } from "../services/provisioning";
import type { ServiceCtx } from "../services/types";
import { inviteMember } from "../services/workspaces";
import {
	authHeaders,
	type JsonRpcError,
	type JsonRpcResult,
	seedMember,
	seedProject,
	seedToken,
	seedUser,
	seedUserToken,
	seedWorkspace,
	toolError,
} from "./helpers";

const HOST = "http://localhost";

async function mcpCall<T>(
	workspaceId: string,
	name: string,
	args: unknown,
	headers: Record<string, string>
): Promise<JsonRpcResult<T> | JsonRpcError> {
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

function mcpData<T>(
	res: JsonRpcResult<{ content: Array<{ text: string }>; isError?: boolean }> | JsonRpcError
): T {
	expect("error" in res).toBe(false);
	const ok = res as JsonRpcResult<{ content: Array<{ text: string }>; isError?: boolean }>;
	expect(ok.result.isError).not.toBe(true);
	return JSON.parse(ok.result.content[0].text) as T;
}

async function seedNamedUser(email: string, name?: string) {
	const user = await seedUser(email);
	if (name) {
		await env.DB.prepare("UPDATE users SET name = ? WHERE id = ?").bind(name, user.id).run();
	}
	return user;
}

describe("Workspace access requests", () => {
	let wsA: { id: string; slug: string };
	let wsB: { id: string; slug: string };
	let ownerA: { id: string; email: string };
	let ownerB: { id: string; email: string };
	let ownerAToken: string;
	let ownerBToken: string;

	beforeEach(async () => {
		resetProvisioningCacheForTests();
		const suffix = crypto.randomUUID().slice(0, 8);
		wsA = await seedWorkspace(`ws-a-${suffix}`);
		wsB = await seedWorkspace(`ws-b-${suffix}`);
		ownerA = await seedNamedUser(`owner-a-${suffix}@example.com`, "Owner A");
		ownerB = await seedNamedUser(`owner-b-${suffix}@example.com`, "Owner B");
		await seedMember(wsA.id, ownerA.id, "owner");
		await seedMember(wsB.id, ownerB.id, "owner");
		ownerAToken = await seedUserToken(ownerA.id);
		ownerBToken = await seedUserToken(ownerB.id);
	});

	afterEach(() => {
		env.AUTO_JOIN_ROLE = undefined;
		env.DEFAULT_WORKSPACE_SLUG = undefined;
		env.PUBLIC_READ_ONLY = undefined;
	});

	it("signing in alone grants neither membership nor an access request", async () => {
		env.AUTO_JOIN_ROLE = "none";
		const newcomer = await seedUser(`signed-in-${crypto.randomUUID().slice(0, 8)}@example.com`);
		const newcomerToken = await seedUserToken(newcomer.id);

		await ensureUserProvisioned(env, newcomer);

		const wsRes = await SELF.fetch(`${HOST}/api/workspaces`, {
			headers: { Authorization: `Bearer ${newcomerToken}` },
		});
		expect(wsRes.status).toBe(200);
		expect(await wsRes.json()).toEqual([]);

		const restPending = await SELF.fetch(`${HOST}/api/workspaces/${wsA.slug}/access-requests`, {
			headers: authHeaders(ownerAToken, wsA.slug),
		});
		expect(restPending.status).toBe(200);
		expect(await restPending.json()).toEqual({ items: [], nextCursor: null });

		const mcpPending = await mcpCall<{ content: Array<{ text: string }> }>(
			wsA.id,
			"list_access_requests",
			{},
			authHeaders(ownerAToken, wsA.slug)
		);
		expect(mcpData(mcpPending)).toEqual({ items: [] });
	});

	it("creates explicit pending requests without granting membership and rejects duplicates", async () => {
		const alice = await seedNamedUser(
			`alice-${crypto.randomUUID().slice(0, 8)}@example.com`,
			"Alice"
		);
		const aliceToken = await seedUserToken(alice.id);

		const createRes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${aliceToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				workspaceSlug: wsA.slug,
				message: "  Need access for sprint planning  ",
			}),
		});
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as {
			id: string;
			workspaceId: string;
			workspaceSlug: string;
			userId: string;
			status: string;
			message: string | null;
			createdAt: number;
		};
		expect(created).toMatchObject({
			workspaceId: wsA.id,
			workspaceSlug: wsA.slug,
			userId: alice.id,
			status: "pending",
			message: "Need access for sprint planning",
		});

		// Requesting access must NOT grant workspace membership
		const wsAccessRes = await SELF.fetch(`${HOST}/api/workspaces/${wsA.slug}`, {
			headers: authHeaders(aliceToken, wsA.slug),
		});
		expect(wsAccessRes.status).toBe(403);

		// Duplicate pending request is refused with 409
		const dupRes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${aliceToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ workspaceSlug: wsA.slug }),
		});
		expect(dupRes.status).toBe(409);

		// Nonexistent workspace returns 404
		const missingRes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${aliceToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ workspaceSlug: "does-not-exist-ws" }),
		});
		expect(missingRes.status).toBe(404);

		// Existing member cannot request access again
		const alreadyMemberRes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${ownerAToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ workspaceSlug: wsA.slug }),
		});
		expect(alreadyMemberRes.status).toBe(409);

		// Workspace-confined token cannot request access to another workspace
		const confinedToken = await seedToken(wsA.id, ownerA.id);
		const confinedRes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${confinedToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ workspaceSlug: wsB.slug }),
		});
		expect(confinedRes.status).toBe(403);
	});

	it("returns identical pending requests over REST and MCP, restricted to owners and admins and isolated across workspaces", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const alice = await seedNamedUser(`alice-${suffix}@example.com`, "Alice Requester");
		const bob = await seedNamedUser(`bob-${suffix}@example.com`, "Bob OtherWs");
		await seedNamedUser(`carol-${suffix}@example.com`, "Carol SignedInOnly");
		const aliceToken = await seedUserToken(alice.id);
		const bobToken = await seedUserToken(bob.id);

		const reqARes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: { Authorization: `Bearer ${aliceToken}`, "Content-Type": "application/json" },
			body: JSON.stringify({ workspaceSlug: wsA.slug, message: "Please add me to A" }),
		});
		expect(reqARes.status).toBe(201);
		const reqA = (await reqARes.json()) as { id: string };

		const reqBRes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: { Authorization: `Bearer ${bobToken}`, "Content-Type": "application/json" },
			body: JSON.stringify({ workspaceSlug: wsB.slug, message: "Please add me to B" }),
		});
		expect(reqBRes.status).toBe(201);
		const reqB = (await reqBRes.json()) as { id: string };

		// Owner A sees ONLY Alice's request, identical on REST and MCP
		const restListRes = await SELF.fetch(`${HOST}/api/workspaces/${wsA.slug}/access-requests`, {
			headers: authHeaders(ownerAToken, wsA.slug),
		});
		expect(restListRes.status).toBe(200);
		const restPage = (await restListRes.json()) as {
			items: Array<{
				id: string;
				userId: string;
				email: string;
				name: string;
				status: string;
				message: string | null;
			}>;
			nextCursor: string | null;
		};
		const restList = restPage.items;
		expect(restPage.nextCursor).toBeNull();

		const mcpListRes = await mcpCall<{ content: Array<{ text: string }> }>(
			wsA.id,
			"list_access_requests",
			{},
			authHeaders(ownerAToken, wsA.slug)
		);
		const mcpPage = mcpData<{ items: typeof restList; next?: string }>(mcpListRes);
		const mcpList = mcpPage.items;

		expect(restList).toHaveLength(1);
		expect(restList[0]).toMatchObject({
			id: reqA.id,
			userId: alice.id,
			email: alice.email,
			name: "Alice Requester",
			status: "pending",
			message: "Please add me to A",
		});
		expect(mcpPage).not.toHaveProperty("next");
		expect(mcpList).toEqual(restList);

		// Admins can list the same pending queue on both surfaces.
		const admin = await seedNamedUser(`admin-${suffix}@example.com`, "Admin A");
		await seedMember(wsA.id, admin.id, "admin");
		const adminToken = await seedUserToken(admin.id);
		const adminRestRes = await SELF.fetch(`${HOST}/api/workspaces/${wsA.slug}/access-requests`, {
			headers: authHeaders(adminToken, wsA.slug),
		});
		expect(adminRestRes.status).toBe(200);
		expect(((await adminRestRes.json()) as { items: typeof restList }).items).toEqual(restList);
		expect(
			mcpData<{ items: typeof restList }>(
				await mcpCall(wsA.id, "list_access_requests", {}, authHeaders(adminToken, wsA.slug))
			).items
		).toEqual(restList);

		// Members and viewers cannot list, approve, or reject
		for (const role of ["member", "viewer"] as const) {
			const u = await seedUser(`${role}-${suffix}@example.com`);
			await seedMember(wsA.id, u.id, role);
			const restHeaders = authHeaders(await seedUserToken(u.id), wsA.slug);
			const mcpHeaders = authHeaders(await seedUserToken(u.id), wsA.slug);

			expect(
				(
					await SELF.fetch(`${HOST}/api/workspaces/${wsA.slug}/access-requests`, {
						headers: restHeaders,
					})
				).status
			).toBe(403);
			expect(
				(
					await SELF.fetch(
						`${HOST}/api/workspaces/${wsA.slug}/access-requests/${reqA.id}/approve`,
						{
							method: "POST",
							headers: restHeaders,
							body: JSON.stringify({ role: "member" }),
						}
					)
				).status
			).toBe(403);
			expect(
				(
					await SELF.fetch(`${HOST}/api/workspaces/${wsA.slug}/access-requests/${reqA.id}/reject`, {
						method: "POST",
						headers: restHeaders,
					})
				).status
			).toBe(403);

			expect(
				toolError(await mcpCall(wsA.id, "list_access_requests", {}, mcpHeaders))
			).toMatchObject({
				code: "forbidden",
			});
			expect(
				toolError(await mcpCall(wsA.id, "approve_access_request", { id: reqA.id }, mcpHeaders))
			).toMatchObject({ code: "forbidden" });
			expect(
				toolError(await mcpCall(wsA.id, "reject_access_request", { id: reqA.id }, mcpHeaders))
			).toMatchObject({ code: "forbidden" });
		}

		// Cross-workspace isolation: Owner A cannot approve or reject wsB's request
		const crossApprove = await SELF.fetch(
			`${HOST}/api/workspaces/${wsA.slug}/access-requests/${reqB.id}/approve`,
			{
				method: "POST",
				headers: authHeaders(ownerAToken, wsA.slug),
				body: JSON.stringify({ role: "member" }),
			}
		);
		expect(crossApprove.status).toBe(404);

		const crossRejectMcp = await mcpCall(
			wsA.id,
			"reject_access_request",
			{ id: reqB.id },
			authHeaders(ownerAToken, wsA.slug)
		);
		expect(toolError(crossRejectMcp)).toMatchObject({ code: "not_found" });

		// Bob's request in wsB is still pending
		const wsBPending = mcpData<{ items: Array<{ id: string }> }>(
			await mcpCall(wsB.id, "list_access_requests", {}, authHeaders(ownerBToken, wsB.slug))
		);
		expect(wsBPending.items.map((r) => r.id)).toEqual([reqB.id]);
	});

	it("lets admins review requests and approve only member or viewer roles", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const admin = await seedNamedUser(`admin-review-${suffix}@example.com`, "Admin Review");
		await seedMember(wsA.id, admin.id, "admin");

		async function createRequest(label: string) {
			const requester = await seedNamedUser(`requester-${label}-${suffix}@example.com`, label);
			const token = await seedUserToken(requester.id);
			const res = await SELF.fetch(`${HOST}/api/access-requests`, {
				method: "POST",
				headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
				body: JSON.stringify({ workspaceSlug: wsA.slug }),
			});
			expect(res.status).toBe(201);
			const body = (await res.json()) as { id: string };
			return { id: body.id, userId: requester.id };
		}

		const memberReq = await createRequest("Member");
		const viewerReq = await createRequest("Viewer");
		const rejectReq = await createRequest("Reject");
		const adminRoleReq = await createRequest("AdminRole");
		const ownerRoleReq = await createRequest("OwnerRole");

		const adminToken = await seedUserToken(admin.id);
		const listRes = await SELF.fetch(`${HOST}/api/workspaces/${wsA.slug}/access-requests`, {
			headers: authHeaders(adminToken, wsA.slug),
		});
		expect(listRes.status).toBe(200);
		const listed = (await listRes.json()) as { items: Array<{ id: string }> };
		expect(listed.items.map((r) => r.id).sort()).toEqual(
			[memberReq.id, viewerReq.id, rejectReq.id, adminRoleReq.id, ownerRoleReq.id].sort()
		);
		const countRes = await SELF.fetch(`${HOST}/api/workspaces/${wsA.slug}/access-requests/count`, {
			headers: authHeaders(adminToken, wsA.slug),
		});
		expect(countRes.status).toBe(200);
		expect(await countRes.json()).toEqual({ count: 5 });

		// Admin approves a member and a viewer, and rejects a request.
		const approvedMember = mcpData<{ role: string }>(
			await mcpCall(
				wsA.id,
				"approve_access_request",
				{ id: memberReq.id, role: "member" },
				authHeaders(await seedUserToken(admin.id), wsA.slug)
			)
		);
		expect(approvedMember.role).toBe("member");
		const restApprovedViewer = await SELF.fetch(
			`${HOST}/api/workspaces/${wsA.slug}/access-requests/${viewerReq.id}/approve`,
			{
				method: "POST",
				headers: authHeaders(await seedUserToken(admin.id), wsA.slug),
				body: JSON.stringify({ role: "viewer" }),
			}
		);
		expect(restApprovedViewer.status).toBe(200);
		expect(await restApprovedViewer.json()).toMatchObject({ role: "viewer" });
		const rejected = mcpData<{ status: string }>(
			await mcpCall(
				wsA.id,
				"reject_access_request",
				{ id: rejectReq.id },
				authHeaders(await seedUserToken(admin.id), wsA.slug)
			)
		);
		expect(rejected.status).toBe("rejected");

		// Admin cannot approve admin or owner roles; those requests stay pending.
		const adminRoleAttempt = await SELF.fetch(
			`${HOST}/api/workspaces/${wsA.slug}/access-requests/${adminRoleReq.id}/approve`,
			{
				method: "POST",
				headers: authHeaders(await seedUserToken(admin.id), wsA.slug),
				body: JSON.stringify({ role: "admin" }),
			}
		);
		expect(adminRoleAttempt.status).toBe(403);
		const ownerRoleAttempt = await mcpCall(
			wsA.id,
			"approve_access_request",
			{ id: ownerRoleReq.id, role: "owner" },
			authHeaders(await seedUserToken(admin.id), wsA.slug)
		);
		expect(toolError(ownerRoleAttempt)).toMatchObject({ code: "forbidden" });
		for (const requestId of [adminRoleReq.id, ownerRoleReq.id]) {
			const row = await env.DB.prepare(
				"SELECT status FROM workspace_access_requests WHERE id = ? AND workspace_id = ?"
			)
				.bind(requestId, wsA.id)
				.first<{ status: string }>();
			expect(row?.status).toBe("pending");
		}

		// Owners can approve the higher roles.
		const ownerAdmin = await SELF.fetch(
			`${HOST}/api/workspaces/${wsA.slug}/access-requests/${adminRoleReq.id}/approve`,
			{
				method: "POST",
				headers: authHeaders(ownerAToken, wsA.slug),
				body: JSON.stringify({ role: "admin" }),
			}
		);
		expect(ownerAdmin.status).toBe(200);
		expect(await ownerAdmin.json()).toMatchObject({ role: "admin" });
		const ownerOwner = mcpData<{ role: string }>(
			await mcpCall(
				wsA.id,
				"approve_access_request",
				{ id: ownerRoleReq.id, role: "owner" },
				authHeaders(ownerAToken, wsA.slug)
			)
		);
		expect(ownerOwner.role).toBe("owner");

		const memberRows = await env.DB.prepare(
			"SELECT user_id, role FROM workspace_members WHERE workspace_id = ?"
		)
			.bind(wsA.id)
			.all<{ user_id: string; role: string }>();
		const roleByUser = new Map(memberRows.results.map((r) => [r.user_id, r.role]));
		expect(roleByUser.get(memberReq.userId)).toBe("member");
		expect(roleByUser.get(viewerReq.userId)).toBe("viewer");
		expect(roleByUser.get(adminRoleReq.userId)).toBe("admin");
		expect(roleByUser.get(ownerRoleReq.userId)).toBe("owner");
		expect(roleByUser.has(rejectReq.userId)).toBe(false);
	});

	it("returns only the caller's own pending request over REST and MCP without requiring target membership", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const alice = await seedNamedUser(`alice-mine-${suffix}@example.com`, "Alice Mine");
		const bob = await seedNamedUser(`bob-mine-${suffix}@example.com`, "Bob Mine");
		const carol = await seedNamedUser(`carol-mine-${suffix}@example.com`, "Carol Mine");
		const aliceToken = await seedUserToken(alice.id);
		const bobToken = await seedUserToken(bob.id);
		const carolToken = await seedUserToken(carol.id);

		async function createRequest(token: string, workspaceSlug: string, message: string) {
			const res = await SELF.fetch(`${HOST}/api/access-requests`, {
				method: "POST",
				headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
				body: JSON.stringify({ workspaceSlug, message }),
			});
			expect(res.status).toBe(201);
		}
		async function mine(token: string | null, workspaceSlug: string) {
			const headers: Record<string, string> = {};
			if (token) headers.Authorization = `Bearer ${token}`;
			return SELF.fetch(
				`${HOST}/api/access-requests/mine?workspaceSlug=${encodeURIComponent(workspaceSlug)}`,
				{ headers }
			);
		}

		await createRequest(aliceToken, wsB.slug, "Alice to B");
		await createRequest(bobToken, wsB.slug, "Bob to B");
		await createRequest(carolToken, wsA.slug, "Carol to A");

		const unauthenticated = await mine(null, wsB.slug);
		expect(unauthenticated.status).toBe(401);
		const invalid = await mine(bobToken, "Not_A_Slug");
		expect(invalid.status).toBe(400);
		const unknown = await mine(bobToken, `does-not-exist-${suffix}`);
		expect(unknown.status).toBe(404);

		const aliceRes = await mine(aliceToken, wsB.slug);
		expect(aliceRes.status).toBe(200);
		expect(await aliceRes.json()).toMatchObject({
			request: {
				workspaceId: wsB.id,
				workspaceSlug: wsB.slug,
				userId: alice.id,
				status: "pending",
				message: "Alice to B",
			},
		});

		const bobRes = await mine(bobToken, wsB.slug);
		expect(bobRes.status).toBe(200);
		expect(await bobRes.json()).toMatchObject({
			request: { userId: bob.id, workspaceId: wsB.id, message: "Bob to B" },
		});

		// Querying the other workspace returns no request (Carol's request is not leaked).
		const aliceOtherWorkspace = await mine(aliceToken, wsA.slug);
		expect(aliceOtherWorkspace.status).toBe(200);
		expect(await aliceOtherWorkspace.json()).toEqual({ request: null });

		// Only pending requests are returned.
		await env.DB.prepare(
			"UPDATE workspace_access_requests SET status = 'approved' WHERE workspace_id = ? AND user_id = ?"
		)
			.bind(wsB.id, alice.id)
			.run();
		expect(await (await mine(aliceToken, wsB.slug)).json()).toEqual({ request: null });

		// A workspace member can use the MCP tool to read their own request to another workspace.
		const member = await seedNamedUser(`member-mine-${suffix}@example.com`, "Member Mine");
		await seedMember(wsA.id, member.id, "member");
		const memberToken = await seedUserToken(member.id);
		await createRequest(memberToken, wsB.slug, "Member to B");

		const mcpMine = mcpData<{ request: { userId: string; message: string } | null }>(
			await mcpCall(
				wsA.id,
				"get_my_access_request",
				{ workspaceSlug: wsB.slug },
				authHeaders(memberToken, wsA.slug)
			)
		);
		expect(mcpMine.request).toMatchObject({ userId: member.id, message: "Member to B" });

		// Another member of wsA cannot read the member's request.
		const ownerMine = mcpData<{ request: unknown }>(
			await mcpCall(
				wsA.id,
				"get_my_access_request",
				{ workspaceSlug: wsB.slug },
				authHeaders(ownerAToken, wsA.slug)
			)
		);
		expect(ownerMine.request).toBeNull();

		// Workspace-confined credentials are refused, matching request_workspace_access.
		const confined = await mine(await seedToken(wsA.id, ownerA.id), wsB.slug);
		expect(confined.status).toBe(403);
	});

	it("approving grants membership, clears removal tombstones/stale groups, and removes request from pending list", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const alice = await seedNamedUser(`alice-approve-${suffix}@example.com`, "Alice");
		const aliceToken = await seedUserToken(alice.id);

		// Simulate earlier removal tombstone + stale group membership
		const groupId = crypto.randomUUID();
		await env.DB.prepare(
			"INSERT INTO user_groups (id, workspace_id, name, created_at) VALUES (?, ?, ?, ?)"
		)
			.bind(groupId, wsA.id, `stale-${suffix}`, 100)
			.run();
		await env.DB.prepare(
			"INSERT INTO user_group_members (group_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?)"
		)
			.bind(groupId, alice.id, ownerA.id, 100)
			.run();
		await env.DB.prepare(
			"INSERT INTO provisioning_removals (workspace_id, user_id, removed_at) VALUES (?, ?, ?)"
		)
			.bind(wsA.id, alice.id, 100)
			.run();

		const reqRes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: { Authorization: `Bearer ${aliceToken}`, "Content-Type": "application/json" },
			body: JSON.stringify({ workspaceSlug: wsA.slug }),
		});
		expect(reqRes.status).toBe(201);
		const { id: reqId } = (await reqRes.json()) as { id: string };

		// Approve via MCP as viewer
		const approved = mcpData<{ id: string; status: string; role: string }>(
			await mcpCall(
				wsA.id,
				"approve_access_request",
				{ id: reqId, role: "viewer" },
				authHeaders(ownerAToken, wsA.slug)
			)
		);
		expect(approved).toMatchObject({ id: reqId, status: "approved", role: "viewer" });

		// Alice now has viewer access to wsA
		const wsRes = await SELF.fetch(`${HOST}/api/workspaces/${wsA.slug}`, {
			headers: authHeaders(aliceToken, wsA.slug),
		});
		expect(wsRes.status).toBe(200);
		expect(((await wsRes.json()) as { currentUserRole: string }).currentUserRole).toBe("viewer");

		// Stale group membership and removal tombstone were cleared
		const staleGroup = await env.DB.prepare(
			"SELECT 1 FROM user_group_members WHERE group_id = ? AND user_id = ?"
		)
			.bind(groupId, alice.id)
			.first();
		expect(staleGroup).toBeNull();
		const tombstone = await env.DB.prepare(
			"SELECT 1 FROM provisioning_removals WHERE workspace_id = ? AND user_id = ?"
		)
			.bind(wsA.id, alice.id)
			.first();
		expect(tombstone).toBeNull();

		// Pending list is now empty on both REST and MCP
		const restPending = await SELF.fetch(`${HOST}/api/workspaces/${wsA.slug}/access-requests`, {
			headers: authHeaders(ownerAToken, wsA.slug),
		});
		expect(await restPending.json()).toEqual({ items: [], nextCursor: null });
		expect(
			mcpData(await mcpCall(wsA.id, "list_access_requests", {}, authHeaders(ownerAToken, wsA.slug)))
		).toEqual({ items: [] });

		// Re-resolving returns 409
		const reApprove = await SELF.fetch(
			`${HOST}/api/workspaces/${wsA.slug}/access-requests/${reqId}/approve`,
			{
				method: "POST",
				headers: authHeaders(ownerAToken, wsA.slug),
				body: JSON.stringify({ role: "member" }),
			}
		);
		expect(reApprove.status).toBe(409);
	});

	it("clears stale direct project grants before approving a previously removed user", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const alice = await seedNamedUser(`alice-grants-${suffix}@example.com`, "Alice Grants");
		const aliceToken = await seedUserToken(alice.id);
		const project = await seedProject(wsA.id);
		await env.DB.prepare(
			"INSERT INTO project_access_grants (project_id, user_id, role) VALUES (?, ?, ?)"
		)
			.bind(project.id, alice.id, "member")
			.run();
		await env.DB.prepare(
			"INSERT INTO provisioning_removals (workspace_id, user_id, removed_at) VALUES (?, ?, ?)"
		)
			.bind(wsA.id, alice.id, 100)
			.run();

		const reqRes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: { Authorization: `Bearer ${aliceToken}`, "Content-Type": "application/json" },
			body: JSON.stringify({ workspaceSlug: wsA.slug }),
		});
		expect(reqRes.status).toBe(201);
		const { id: reqId } = (await reqRes.json()) as { id: string };

		const approveRes = await SELF.fetch(
			`${HOST}/api/workspaces/${wsA.slug}/access-requests/${reqId}/approve`,
			{
				method: "POST",
				headers: authHeaders(ownerAToken, wsA.slug),
				body: JSON.stringify({ role: "member" }),
			}
		);
		expect(approveRes.status).toBe(200);
		expect(await approveRes.json()).toMatchObject({ role: "member", groupIds: [] });

		expect(
			await env.DB.prepare(
				"SELECT 1 FROM project_access_grants WHERE project_id = ? AND user_id = ?"
			)
				.bind(project.id, alice.id)
				.first()
		).toBeNull();
		expect(
			await env.DB.prepare("SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
				.bind(wsA.id, alice.id)
				.first()
		).not.toBeNull();
		const projectsRes = await SELF.fetch(`${HOST}/api/projects`, {
			headers: authHeaders(aliceToken, wsA.slug),
		});
		expect(await projectsRes.json()).toEqual([]);
	});

	it("adds selected workspace groups on approval and records them over REST and MCP", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const alice = await seedNamedUser(`alice-groups-${suffix}@example.com`, "Alice Groups");
		const aliceToken = await seedUserToken(alice.id);
		const bob = await seedNamedUser(`bob-groups-${suffix}@example.com`, "Bob Groups");
		const bobToken = await seedUserToken(bob.id);
		const groupA = crypto.randomUUID();
		const groupB = crypto.randomUUID();
		await env.DB.prepare(
			"INSERT INTO user_groups (id, workspace_id, name, created_at) VALUES (?, ?, ?, ?)"
		)
			.bind(groupA, wsA.id, `group-a-${suffix}`, 100)
			.run();
		await env.DB.prepare(
			"INSERT INTO user_groups (id, workspace_id, name, created_at) VALUES (?, ?, ?, ?)"
		)
			.bind(groupB, wsA.id, `group-b-${suffix}`, 100)
			.run();

		const aliceReqRes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: { Authorization: `Bearer ${aliceToken}`, "Content-Type": "application/json" },
			body: JSON.stringify({ workspaceSlug: wsA.slug }),
		});
		expect(aliceReqRes.status).toBe(201);
		const { id: aliceReqId } = (await aliceReqRes.json()) as { id: string };

		const approveRes = await SELF.fetch(
			`${HOST}/api/workspaces/${wsA.slug}/access-requests/${aliceReqId}/approve`,
			{
				method: "POST",
				headers: authHeaders(ownerAToken, wsA.slug),
				body: JSON.stringify({ role: "viewer", groupIds: [groupA] }),
			}
		);
		expect(approveRes.status).toBe(200);
		const approved = (await approveRes.json()) as {
			role: string;
			groupIds: string[];
		};
		expect(approved).toMatchObject({ role: "viewer", groupIds: [groupA] });
		expect(
			await env.DB.prepare("SELECT 1 FROM user_group_members WHERE group_id = ? AND user_id = ?")
				.bind(groupA, alice.id)
				.first()
		).not.toBeNull();
		expect(
			await env.DB.prepare("SELECT 1 FROM user_group_members WHERE group_id = ? AND user_id = ?")
				.bind(groupB, alice.id)
				.first()
		).toBeNull();
		const activity = await env.DB.prepare(
			`SELECT entity_type, entity_id, actor_id, action, diff FROM activity
			 WHERE workspace_id = ? AND entity_type = 'member' AND entity_id = ?`
		)
			.bind(wsA.id, alice.id)
			.all<{
				entity_type: string;
				entity_id: string;
				actor_id: string | null;
				action: string;
				diff: string | null;
			}>();
		expect(activity.results).toHaveLength(1);
		expect(activity.results[0]).toMatchObject({
			entity_type: "member",
			entity_id: alice.id,
			actor_id: ownerA.id,
			action: "created",
		});
		expect(JSON.parse(activity.results[0].diff ?? "{}")).toMatchObject({
			email: alice.email,
			role: "viewer",
			groupIds: [groupA],
			via: "access_request",
			requestId: aliceReqId,
		});
		const workspaceActivity = await env.DB.prepare(
			"SELECT 1 FROM activity WHERE workspace_id = ? AND entity_type = 'workspace'"
		)
			.bind(wsA.id)
			.first();
		expect(workspaceActivity).toBeNull();

		// Same selection over MCP for a second requester.
		const bobReqRes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: { Authorization: `Bearer ${bobToken}`, "Content-Type": "application/json" },
			body: JSON.stringify({ workspaceSlug: wsA.slug }),
		});
		expect(bobReqRes.status).toBe(201);
		const { id: bobReqId } = (await bobReqRes.json()) as { id: string };
		const mcpApproved = mcpData<{ role: string; groupIds: string[] }>(
			await mcpCall(
				wsA.id,
				"approve_access_request",
				{ id: bobReqId, groupIds: [groupB] },
				authHeaders(ownerAToken, wsA.slug)
			)
		);
		expect(mcpApproved).toMatchObject({ role: "member", groupIds: [groupB] });
		expect(
			await env.DB.prepare("SELECT 1 FROM user_group_members WHERE group_id = ? AND user_id = ?")
				.bind(groupB, bob.id)
				.first()
		).not.toBeNull();
		const bobActivity = await env.DB.prepare(
			"SELECT diff FROM activity WHERE workspace_id = ? AND entity_type = 'member' AND entity_id = ?"
		)
			.bind(wsA.id, bob.id)
			.first<{ diff: string | null }>();
		expect(JSON.parse(bobActivity?.diff ?? "{}")).toMatchObject({
			email: bob.email,
			role: "member",
			groupIds: [groupB],
			via: "access_request",
			requestId: bobReqId,
		});
	});

	it("rejects unknown or cross-workspace group selections without changing the request", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const alice = await seedNamedUser(`alice-badgroups-${suffix}@example.com`, "Alice BadGroups");
		const aliceToken = await seedUserToken(alice.id);
		const foreignGroup = crypto.randomUUID();
		await env.DB.prepare(
			"INSERT INTO user_groups (id, workspace_id, name, created_at) VALUES (?, ?, ?, ?)"
		)
			.bind(foreignGroup, wsB.id, `foreign-${suffix}`, 100)
			.run();

		const reqRes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: { Authorization: `Bearer ${aliceToken}`, "Content-Type": "application/json" },
			body: JSON.stringify({ workspaceSlug: wsA.slug }),
		});
		expect(reqRes.status).toBe(201);
		const { id: reqId } = (await reqRes.json()) as { id: string };

		for (const groupIds of [[foreignGroup], ["missing-group"]]) {
			const approveRes = await SELF.fetch(
				`${HOST}/api/workspaces/${wsA.slug}/access-requests/${reqId}/approve`,
				{
					method: "POST",
					headers: authHeaders(ownerAToken, wsA.slug),
					body: JSON.stringify({ role: "member", groupIds }),
				}
			);
			expect(approveRes.status).toBe(400);
			expect(JSON.stringify(await approveRes.json())).toContain(groupIds[0]);
		}
		expect(
			await env.DB.prepare(
				"SELECT status FROM workspace_access_requests WHERE id = ? AND workspace_id = ?"
			)
				.bind(reqId, wsA.id)
				.first<{ status: string }>()
		).toEqual({ status: "pending" });
		expect(
			await env.DB.prepare("SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
				.bind(wsA.id, alice.id)
				.first()
		).toBeNull();
		expect(
			await env.DB.prepare("SELECT 1 FROM user_group_members WHERE group_id = ? AND user_id = ?")
				.bind(foreignGroup, alice.id)
				.first()
		).toBeNull();
	});

	it("rejects immediate re-requests after a rejection and allows one once the cooldown has elapsed", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			vi.setSystemTime(new Date("2026-12-24T12:00:00.000Z"));
			const suffix = crypto.randomUUID().slice(0, 8);
			const bob = await seedNamedUser(`bob-reject-${suffix}@example.com`, "Bob");
			const bobToken = await seedUserToken(bob.id);

			const req1Res = await SELF.fetch(`${HOST}/api/access-requests`, {
				method: "POST",
				headers: { Authorization: `Bearer ${bobToken}`, "Content-Type": "application/json" },
				body: JSON.stringify({ workspaceSlug: wsB.slug, message: "First try" }),
			});
			expect(req1Res.status).toBe(201);
			const { id: req1Id } = (await req1Res.json()) as { id: string };

			const rejectRes = await SELF.fetch(
				`${HOST}/api/workspaces/${wsB.slug}/access-requests/${req1Id}/reject`,
				{
					method: "POST",
					headers: authHeaders(ownerBToken, wsB.slug),
				}
			);
			expect(rejectRes.status).toBe(200);
			const rejectedReq = (await rejectRes.json()) as {
				id: string;
				status: string;
				reviewedAt: number;
			};
			expect(rejectedReq).toMatchObject({ id: req1Id, status: "rejected" });

			// Bob still has no access
			expect(
				(
					await SELF.fetch(`${HOST}/api/workspaces/${wsB.slug}`, {
						headers: authHeaders(bobToken, wsB.slug),
					})
				).status
			).toBe(403);

			// Pending list is empty, rejected list contains req1
			expect(
				mcpData(
					await mcpCall(wsB.id, "list_access_requests", {}, authHeaders(ownerBToken, wsB.slug))
				)
			).toEqual({ items: [] });
			const rejected = mcpData<{ items: Array<{ id: string; status: string }> }>(
				await mcpCall(
					wsB.id,
					"list_access_requests",
					{ status: "rejected" },
					authHeaders(ownerBToken, wsB.slug)
				)
			);
			expect(rejected.items).toHaveLength(1);
			expect(rejected.items[0].id).toBe(req1Id);

			// Cannot approve an already rejected request
			expect(
				toolError(
					await mcpCall(
						wsB.id,
						"approve_access_request",
						{ id: req1Id },
						authHeaders(ownerBToken, wsB.slug)
					)
				)
			).toMatchObject({ code: "conflict" });

			const requestAgain = () =>
				SELF.fetch(`${HOST}/api/access-requests`, {
					method: "POST",
					headers: { Authorization: `Bearer ${bobToken}`, "Content-Type": "application/json" },
					body: JSON.stringify({ workspaceSlug: wsB.slug, message: "Too soon" }),
				});

			// Immediately after the rejection Bob is refused with a retry time
			const blockedRes = await requestAgain();
			expect(blockedRes.status).toBe(409);
			const blocked = (await blockedRes.json()) as {
				error: string;
				retryAt: number;
				retryAfterSeconds: number;
			};
			expect(blocked).toMatchObject({
				retryAt: rejectedReq.reviewedAt + ACCESS_REQUEST_REJECTION_COOLDOWN_SECONDS,
				retryAfterSeconds: ACCESS_REQUEST_REJECTION_COOLDOWN_SECONDS,
			});
			expect(blocked.error).toMatch(/rejected recently/i);
			const countAfterBlocked = await env.DB.prepare(
				"SELECT COUNT(*) AS n FROM workspace_access_requests WHERE workspace_id = ? AND user_id = ?"
			)
				.bind(wsB.id, bob.id)
				.first<{ n: number }>();
			expect(countAfterBlocked?.n).toBe(1);

			// Still blocked one second before the cooldown ends
			vi.setSystemTime(
				new Date((rejectedReq.reviewedAt + ACCESS_REQUEST_REJECTION_COOLDOWN_SECONDS - 1) * 1000)
			);
			expect((await requestAgain()).status).toBe(409);

			// Once the cooldown has elapsed a new request is accepted
			vi.setSystemTime(
				new Date((rejectedReq.reviewedAt + ACCESS_REQUEST_REJECTION_COOLDOWN_SECONDS) * 1000)
			);
			const req2Res = await SELF.fetch(`${HOST}/api/access-requests`, {
				method: "POST",
				headers: { Authorization: `Bearer ${bobToken}`, "Content-Type": "application/json" },
				body: JSON.stringify({ workspaceSlug: wsB.slug, message: "Second try" }),
			});
			expect(req2Res.status).toBe(201);
			const { id: req2Id } = (await req2Res.json()) as { id: string };
			expect(req2Id).not.toBe(req1Id);

			const pendingAfter = mcpData<{ items: Array<{ id: string }> }>(
				await mcpCall(wsB.id, "list_access_requests", {}, authHeaders(ownerBToken, wsB.slug))
			);
			expect(pendingAfter.items.map((r) => r.id)).toEqual([req2Id]);

			// A second rejection restarts the waiting period
			const reject2Res = await SELF.fetch(
				`${HOST}/api/workspaces/${wsB.slug}/access-requests/${req2Id}/reject`,
				{ method: "POST", headers: authHeaders(ownerBToken, wsB.slug) }
			);
			expect(reject2Res.status).toBe(200);
			const rejectedAgain = (await reject2Res.json()) as { reviewedAt: number };
			const retryAgainRes = await requestAgain();
			expect(retryAgainRes.status).toBe(409);
			expect(await retryAgainRes.json()).toMatchObject({
				retryAt: rejectedAgain.reviewedAt + ACCESS_REQUEST_REJECTION_COOLDOWN_SECONDS,
			});

			// A rejection in one workspace does not block a request to another workspace
			const otherWorkspaceRes = await SELF.fetch(`${HOST}/api/access-requests`, {
				method: "POST",
				headers: { Authorization: `Bearer ${bobToken}`, "Content-Type": "application/json" },
				body: JSON.stringify({ workspaceSlug: wsA.slug }),
			});
			expect(otherWorkspaceRes.status).toBe(201);
		} finally {
			vi.useRealTimers();
		}
	});

	it("refuses an MCP re-request during the rejection cooldown with structured retry details", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const member = await seedNamedUser(`cooldown-mcp-${suffix}@example.com`, "Cooldown MCP");
		const memberToken = await seedUserToken(member.id);
		await seedMember(wsA.id, member.id, "member");

		const created = mcpData<{ id: string }>(
			await mcpCall(
				wsA.id,
				"request_workspace_access",
				{ workspaceSlug: wsB.slug },
				authHeaders(memberToken, wsA.slug)
			)
		);
		const rejectRes = await SELF.fetch(
			`${HOST}/api/workspaces/${wsB.slug}/access-requests/${created.id}/reject`,
			{ method: "POST", headers: authHeaders(ownerBToken, wsB.slug) }
		);
		expect(rejectRes.status).toBe(200);
		const rejected = (await rejectRes.json()) as { reviewedAt: number };

		const blocked = toolError(
			await mcpCall(
				wsA.id,
				"request_workspace_access",
				{ workspaceSlug: wsB.slug },
				authHeaders(memberToken, wsA.slug)
			)
		);
		expect(blocked).toMatchObject({
			code: "conflict",
			details: {
				retryAt: rejected.reviewedAt + ACCESS_REQUEST_REJECTION_COOLDOWN_SECONDS,
				retryAfterSeconds: ACCESS_REQUEST_REJECTION_COOLDOWN_SECONDS,
			},
		});
		expect(blocked?.hint).toContain("retryAt");
	});

	it("inviting a user with a pending request resolves that pending request and deleting a workspace cleans up requests", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const dave = await seedNamedUser(`dave-${suffix}@example.com`, "Dave");
		const daveToken = await seedUserToken(dave.id);

		const reqRes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: { Authorization: `Bearer ${daveToken}`, "Content-Type": "application/json" },
			body: JSON.stringify({ workspaceSlug: wsA.slug }),
		});
		expect(reqRes.status).toBe(201);

		const inviteRes = await SELF.fetch(`${HOST}/api/workspaces/${wsA.slug}/members`, {
			method: "POST",
			headers: authHeaders(ownerAToken, wsA.slug),
			body: JSON.stringify({ email: dave.email, role: "member" }),
		});
		expect(inviteRes.status).toBe(201);

		// Pending list should now be empty
		const pending = mcpData<{ items: unknown[] }>(
			await mcpCall(wsA.id, "list_access_requests", {}, authHeaders(ownerAToken, wsA.slug))
		);
		expect(pending).toEqual({ items: [] });

		// Deleting wsA cleans up its access request rows cleanly
		const delRes = await SELF.fetch(`${HOST}/api/workspaces/${wsA.slug}`, {
			method: "DELETE",
			headers: authHeaders(ownerAToken, wsA.slug),
		});
		expect(delRes.status).toBe(200);
		const remaining = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM workspace_access_requests WHERE workspace_id = ?"
		)
			.bind(wsA.id)
			.first<{ n: number }>();
		expect(remaining?.n).toBe(0);
	});

	it("refuses anonymous PUBLIC_READ_ONLY callers from requesting or listing access requests", async () => {
		env.PUBLIC_READ_ONLY = "true";
		const ip = { "CF-Connecting-IP": "10.33.0.1" };
		const me = (await (await SELF.fetch(`${HOST}/auth/me`, { headers: ip })).json()) as {
			user: { id: string };
		};
		// Even if the public viewer somehow had an owner row, it must be refused
		await seedMember(wsA.id, me.user.id, "owner");

		const createRes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: { "Content-Type": "application/json", ...ip },
			body: JSON.stringify({ workspaceSlug: wsB.slug }),
		});
		expect(createRes.status).toBe(403);

		const listRes = await SELF.fetch(`${HOST}/api/workspaces/${wsA.slug}/access-requests`, {
			headers: { "X-Workspace-Slug": wsA.slug, ...ip },
		});
		expect(listRes.status).toBe(403);
	});

	it("rolls back approval atomically if membership creation fails and allows a clean retry", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const alice = await seedNamedUser(`alice-rollback-${suffix}@example.com`, "Alice");
		const ownerCtx: ServiceCtx = {
			db: env.DB,
			kv: env.KV,
			r2: env.R2,
			workspaceId: wsA.id,
			workspaceSlug: wsA.slug,
			workspaceName: "WS A",
			userId: ownerA.id,
			role: "owner",
			authKind: "human",
		};
		const requesterCtx: ServiceCtx = {
			...ownerCtx,
			workspaceId: "",
			workspaceSlug: undefined,
			workspaceName: undefined,
			userId: alice.id,
			role: "viewer",
		};
		const created = await requestWorkspaceAccess(requesterCtx, { workspaceSlug: wsA.slug });

		// Force the membership INSERT inside approveAccessRequest's batch to abort
		await env.DB.prepare(
			`CREATE TRIGGER fail_member_insert_once
			 BEFORE INSERT ON workspace_members
			 WHEN NEW.user_id = '${alice.id}'
			 BEGIN
			   SELECT RAISE(ABORT, 'simulated membership write failure');
			 END`
		).run();

		try {
			await expect(
				approveAccessRequest(ownerCtx, { id: created.id, role: "member" })
			).rejects.toThrow(/simulated membership write failure/);

			// Request must still be pending with no reviewer/role, and no membership created
			const reqRow = await env.DB.prepare(
				"SELECT status, reviewed_by, reviewed_at, assigned_role FROM workspace_access_requests WHERE id = ?"
			)
				.bind(created.id)
				.first<{
					status: string;
					reviewed_by: string | null;
					reviewed_at: number | null;
					assigned_role: string | null;
				}>();
			expect(reqRow).toEqual({
				status: "pending",
				reviewed_by: null,
				reviewed_at: null,
				assigned_role: null,
			});
			const memberRow = await env.DB.prepare(
				"SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?"
			)
				.bind(wsA.id, alice.id)
				.first();
			expect(memberRow).toBeNull();
			const activityCount = await env.DB.prepare(
				"SELECT COUNT(*) AS n FROM activity WHERE workspace_id = ? AND entity_type = 'member' AND entity_id = ?"
			)
				.bind(wsA.id, alice.id)
				.first<{ n: number }>();
			expect(activityCount?.n).toBe(0);
		} finally {
			await env.DB.prepare("DROP TRIGGER IF EXISTS fail_member_insert_once").run();
		}

		// Retrying after the failure clears succeeds cleanly
		const approved = await approveAccessRequest(ownerCtx, { id: created.id, role: "member" });
		expect(approved).toMatchObject({ id: created.id, status: "approved", role: "member" });
		const memberAfter = await env.DB.prepare(
			"SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?"
		)
			.bind(wsA.id, alice.id)
			.first<{ role: string }>();
		expect(memberAfter?.role).toBe("member");
		const activity = await env.DB.prepare(
			"SELECT action, diff FROM activity WHERE workspace_id = ? AND entity_type = 'member' AND entity_id = ?"
		)
			.bind(wsA.id, alice.id)
			.all<{ action: string; diff: string | null }>();
		expect(activity.results).toHaveLength(1);
		expect(activity.results[0].action).toBe("created");
		expect(JSON.parse(activity.results[0].diff ?? "{}")).toMatchObject({
			email: alice.email,
			role: "member",
			via: "access_request",
			requestId: created.id,
		});
	});

	it("leaves membership, groups, and tombstones untouched when a concurrent reject wins the race", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const alice = await seedNamedUser(`alice-race-${suffix}@example.com`, "Alice");
		const ownerCtx: ServiceCtx = {
			db: env.DB,
			kv: env.KV,
			r2: env.R2,
			workspaceId: wsA.id,
			workspaceSlug: wsA.slug,
			workspaceName: "WS A",
			userId: ownerA.id,
			role: "owner",
			authKind: "human",
		};
		const created = await requestWorkspaceAccess(
			{ ...ownerCtx, workspaceId: "", userId: alice.id, role: "viewer" },
			{ workspaceSlug: wsA.slug }
		);

		const groupId = crypto.randomUUID();
		await env.DB.prepare(
			"INSERT INTO user_groups (id, workspace_id, name, created_at) VALUES (?, ?, ?, ?)"
		)
			.bind(groupId, wsA.id, `race-grp-${suffix}`, 100)
			.run();
		await env.DB.prepare(
			"INSERT INTO user_group_members (group_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?)"
		)
			.bind(groupId, alice.id, ownerA.id, 100)
			.run();
		await env.DB.prepare(
			"INSERT INTO provisioning_removals (workspace_id, user_id, removed_at) VALUES (?, ?, ?)"
		)
			.bind(wsA.id, alice.id, 100)
			.run();
		const raceProject = await seedProject(wsA.id);
		await env.DB.prepare(
			"INSERT INTO project_access_grants (project_id, user_id, role) VALUES (?, ?, ?)"
		)
			.bind(raceProject.id, alice.id, "member")
			.run();

		// Interleave a rejection right before approveAccessRequest commits its batch
		const racingDb = new Proxy(env.DB, {
			get(target, prop, receiver) {
				if (prop === "batch") {
					return async (stmts: D1PreparedStatement[]) => {
						await rejectAccessRequest(ownerCtx, { id: created.id });
						return target.batch(stmts);
					};
				}
				const value = Reflect.get(target, prop, receiver);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});

		await expect(
			approveAccessRequest({ ...ownerCtx, db: racingDb }, { id: created.id, role: "member" })
		).rejects.toBeInstanceOf(ConflictError);

		// Rejection stays authoritative; no membership was inserted and no cleanup ran
		const reqRow = await env.DB.prepare("SELECT status FROM workspace_access_requests WHERE id = ?")
			.bind(created.id)
			.first<{ status: string }>();
		expect(reqRow?.status).toBe("rejected");
		expect(
			await env.DB.prepare("SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
				.bind(wsA.id, alice.id)
				.first()
		).toBeNull();
		expect(
			await env.DB.prepare(
				"SELECT COUNT(*) AS n FROM activity WHERE workspace_id = ? AND entity_type = 'member' AND entity_id = ?"
			)
				.bind(wsA.id, alice.id)
				.first<{ n: number }>()
		).toEqual({ n: 0 });
		expect(
			await env.DB.prepare("SELECT 1 FROM user_group_members WHERE group_id = ? AND user_id = ?")
				.bind(groupId, alice.id)
				.first()
		).not.toBeNull();
		expect(
			await env.DB.prepare(
				"SELECT 1 FROM provisioning_removals WHERE workspace_id = ? AND user_id = ?"
			)
				.bind(wsA.id, alice.id)
				.first()
		).not.toBeNull();
		expect(
			await env.DB.prepare(
				"SELECT 1 FROM project_access_grants WHERE project_id = ? AND user_id = ?"
			)
				.bind(raceProject.id, alice.id)
				.first()
		).not.toBeNull();
	});

	it("preserves existing membership role and active groups on approval, closes pending requests on provisioning, and blocks concurrent request/invite races", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const ownerCtx: ServiceCtx = {
			db: env.DB,
			kv: env.KV,
			r2: env.R2,
			workspaceId: wsA.id,
			workspaceSlug: wsA.slug,
			workspaceName: "WS A",
			userId: ownerA.id,
			role: "owner",
			authKind: "human",
		};

		// 1. Existing membership added out-of-band while a request is pending: approval preserves
		//    the actual viewer role + active group membership and records/returns "viewer".
		const existingUser = await seedNamedUser(`existing-role-${suffix}@example.com`, "Existing");
		const pendingReq = await requestWorkspaceAccess(
			{ ...ownerCtx, workspaceId: "", userId: existingUser.id, role: "viewer" },
			{ workspaceSlug: wsA.slug }
		);
		await seedMember(wsA.id, existingUser.id, "viewer");
		const activeGroupId = crypto.randomUUID();
		await env.DB.prepare(
			"INSERT INTO user_groups (id, workspace_id, name, created_at) VALUES (?, ?, ?, ?)"
		)
			.bind(activeGroupId, wsA.id, `active-${suffix}`, 100)
			.run();
		await env.DB.prepare(
			"INSERT INTO user_group_members (group_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?)"
		)
			.bind(activeGroupId, existingUser.id, ownerA.id, 100)
			.run();
		const selectedGroupId = crypto.randomUUID();
		await env.DB.prepare(
			"INSERT INTO user_groups (id, workspace_id, name, created_at) VALUES (?, ?, ?, ?)"
		)
			.bind(selectedGroupId, wsA.id, `selected-${suffix}`, 100)
			.run();

		const approved = await approveAccessRequest(ownerCtx, {
			id: pendingReq.id,
			role: "member",
			groupIds: [selectedGroupId],
		});
		expect(approved.role).toBe("viewer");
		expect(approved.groupIds).toEqual([selectedGroupId]);
		const recordedReq = await env.DB.prepare(
			"SELECT status, assigned_role FROM workspace_access_requests WHERE id = ?"
		)
			.bind(pendingReq.id)
			.first<{ status: string; assigned_role: string | null }>();
		expect(recordedReq).toEqual({ status: "approved", assigned_role: "viewer" });
		const memberRole = await env.DB.prepare(
			"SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?"
		)
			.bind(wsA.id, existingUser.id)
			.first<{ role: string }>();
		expect(memberRole?.role).toBe("viewer");
		expect(
			await env.DB.prepare("SELECT 1 FROM user_group_members WHERE group_id = ? AND user_id = ?")
				.bind(activeGroupId, existingUser.id)
				.first()
		).not.toBeNull();
		expect(
			await env.DB.prepare("SELECT 1 FROM user_group_members WHERE group_id = ? AND user_id = ?")
				.bind(selectedGroupId, existingUser.id)
				.first()
		).not.toBeNull();

		// 2. Automatic provisioning closes pending access requests with the provisioned role
		const autoUser = await seedNamedUser(`auto-join-${suffix}@example.com`, "Auto");
		const autoReq = await requestWorkspaceAccess(
			{ ...ownerCtx, workspaceId: "", userId: autoUser.id, role: "viewer" },
			{ workspaceSlug: wsA.slug }
		);
		env.DEFAULT_WORKSPACE_SLUG = wsA.slug;
		env.AUTO_JOIN_ROLE = "viewer";
		await ensureUserProvisioned(env, autoUser);

		expect(await listAccessRequests(ownerCtx, {})).toEqual({ items: [], nextCursor: null });
		const autoRow = await env.DB.prepare(
			"SELECT status, assigned_role, reviewed_by FROM workspace_access_requests WHERE id = ?"
		)
			.bind(autoReq.id)
			.first<{ status: string; assigned_role: string | null; reviewed_by: string | null }>();
		expect(autoRow).toEqual({ status: "approved", assigned_role: "viewer", reviewed_by: null });

		// 3. Concurrent inviteMember interleaving before requestWorkspaceAccess inserts
		const racedUser = await seedNamedUser(`raced-invite-${suffix}@example.com`, "Raced");
		let invitedDuringRace = false;
		const racingInsertDb = new Proxy(env.DB, {
			get(target, prop, receiver) {
				if (prop === "prepare") {
					return (query: string) => {
						const stmt = target.prepare(query);
						if (!invitedDuringRace && query.includes("INSERT INTO workspace_access_requests")) {
							invitedDuringRace = true;
							const origBind = stmt.bind.bind(stmt);
							stmt.bind = (...values: unknown[]) => {
								const bound = origBind(...values);
								const origRun = bound.run.bind(bound);
								bound.run = async () => {
									await inviteMember(ownerCtx, { email: racedUser.email, role: "viewer" });
									return origRun();
								};
								return bound;
							};
						}
						return stmt;
					};
				}
				const value = Reflect.get(target, prop, receiver);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});

		await expect(
			requestWorkspaceAccess(
				{ ...ownerCtx, db: racingInsertDb, workspaceId: "", userId: racedUser.id, role: "viewer" },
				{ workspaceSlug: wsA.slug }
			)
		).rejects.toBeInstanceOf(ConflictError);
		expect(await listAccessRequests(ownerCtx, {})).toEqual({ items: [], nextCursor: null });
	});

	it("requires existing workspace membership for MCP request_workspace_access while allowing initial requests over REST", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const outsider = await seedNamedUser(`outsider-mcp-${suffix}@example.com`, "Outsider");
		const outsiderToken = await seedUserToken(outsider.id);

		// A user with no workspace memberships is refused by MCP workspace auth (403)
		const mcpDenied = await SELF.fetch(`${HOST}/mcp/${wsA.id}`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${outsiderToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "request_workspace_access", arguments: { workspaceSlug: wsA.slug } },
			}),
		});
		expect(mcpDenied.status).toBe(403);

		// The same user can submit their initial request over REST
		const restOk = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${outsiderToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ workspaceSlug: wsA.slug }),
		});
		expect(restOk.status).toBe(201);

		// An existing member of wsA with a user-scoped token can request access to wsB via MCP
		const wsAMember = await seedNamedUser(`member-a-${suffix}@example.com`, "Member A");
		await seedMember(wsA.id, wsAMember.id, "member");
		const memberUserToken = await seedUserToken(wsAMember.id);

		const mcpCreated = mcpData<{ workspaceId: string; status: string }>(
			await mcpCall(
				wsA.id,
				"request_workspace_access",
				{ workspaceSlug: wsB.slug, message: "Joining wsB from wsA" },
				authHeaders(memberUserToken, wsA.slug)
			)
		);
		expect(mcpCreated).toMatchObject({ workspaceId: wsB.id, status: "pending" });

		// A workspace-confined token for wsA is still refused over MCP
		const confinedToken = await seedToken(wsA.id, wsAMember.id);
		expect(
			toolError(
				await mcpCall(
					wsA.id,
					"request_workspace_access",
					{ workspaceSlug: wsB.slug },
					authHeaders(confinedToken, wsA.slug)
				)
			)
		).toMatchObject({ code: "forbidden" });

		// Owner B sees wsAMember's pending request
		const wsBPending = mcpData<{ items: Array<{ userId: string; message: string | null }> }>(
			await mcpCall(wsB.id, "list_access_requests", {}, authHeaders(ownerBToken, wsB.slug))
		);
		expect(wsBPending.items).toHaveLength(1);
		expect(wsBPending.items[0]).toMatchObject({
			userId: wsAMember.id,
			message: "Joining wsB from wsA",
		});
	});

	it("pages access requests with a limit and cursor, identically on REST and MCP", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const requesters = [];
		for (let i = 0; i < 3; i++) {
			const user = await seedNamedUser(`paged-${i}-${suffix}@example.com`, `Paged ${i}`);
			const token = await seedUserToken(user.id);
			requesters.push({ user, token });
		}
		const base = Math.floor(Date.now() / 1000);

		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			for (let i = 0; i < requesters.length; i++) {
				vi.setSystemTime(new Date((base + i) * 1000));
				const res = await SELF.fetch(`${HOST}/api/access-requests`, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${requesters[i].token}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({ workspaceSlug: wsA.slug }),
				});
				expect(res.status).toBe(201);
			}

			const listUrl = `${HOST}/api/workspaces/${wsA.slug}/access-requests`;
			const p1Res = await SELF.fetch(`${listUrl}?limit=2`, {
				headers: authHeaders(ownerAToken, wsA.slug),
			});
			expect(p1Res.status).toBe(200);
			const p1 = (await p1Res.json()) as {
				items: Array<{ id: string; userId: string; createdAt: number }>;
				nextCursor: string | null;
			};
			expect(p1.items.map((i) => i.userId)).toEqual([requesters[0].user.id, requesters[1].user.id]);
			expect(p1.nextCursor).toBe(`${base + 1}:${p1.items[1].id}`);

			const p2Res = await SELF.fetch(
				`${listUrl}?limit=2&cursor=${encodeURIComponent(p1.nextCursor!)}`,
				{ headers: authHeaders(ownerAToken, wsA.slug) }
			);
			expect(p2Res.status).toBe(200);
			const p2 = (await p2Res.json()) as {
				items: Array<{ id: string; userId: string; createdAt: number }>;
				nextCursor: string | null;
			};
			expect(p2.items.map((i) => i.userId)).toEqual([requesters[2].user.id]);
			expect(p2.nextCursor).toBeNull();

			const mcp1 = mcpData<{ items: typeof p1.items; next?: string }>(
				await mcpCall(
					wsA.id,
					"list_access_requests",
					{ limit: 2 },
					authHeaders(ownerAToken, wsA.slug)
				)
			);
			expect(mcp1.items).toEqual(p1.items);
			expect(mcp1.next).toBe(p1.nextCursor!);
			expect(mcp1).not.toHaveProperty("nextCursor");

			const mcp2 = mcpData<{ items: typeof p2.items; next?: string }>(
				await mcpCall(
					wsA.id,
					"list_access_requests",
					{ limit: 2, cursor: mcp1.next },
					authHeaders(ownerAToken, wsA.slug)
				)
			);
			expect(mcp2.items).toEqual(p2.items);
			expect(mcp2).not.toHaveProperty("next");

			const overMax = await SELF.fetch(`${listUrl}?limit=101`, {
				headers: authHeaders(ownerAToken, wsA.slug),
			});
			expect(overMax.status).toBe(400);
		} finally {
			vi.useRealTimers();
		}
	});

	it("counts access requests for owners and admins without listing them over REST and MCP", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const alice = await seedNamedUser(`alice-count-${suffix}@example.com`, "Alice Count");
		const aliceToken = await seedUserToken(alice.id);
		const bob = await seedNamedUser(`bob-count-${suffix}@example.com`, "Bob Count");
		const bobToken = await seedUserToken(bob.id);
		const admin = await seedNamedUser(`admin-count-${suffix}@example.com`, "Admin Count");
		await seedMember(wsA.id, admin.id, "admin");
		const adminToken = await seedUserToken(admin.id);

		for (const token of [aliceToken, bobToken]) {
			const res = await SELF.fetch(`${HOST}/api/access-requests`, {
				method: "POST",
				headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
				body: JSON.stringify({ workspaceSlug: wsA.slug }),
			});
			expect(res.status).toBe(201);
		}

		const countUrl = `${HOST}/api/workspaces/${wsA.slug}/access-requests/count`;
		const countRes = await SELF.fetch(countUrl, {
			headers: authHeaders(ownerAToken, wsA.slug),
		});
		expect(countRes.status).toBe(200);
		expect(await countRes.json()).toEqual({ count: 2 });
		expect(
			mcpData(
				await mcpCall(wsA.id, "get_access_request_count", {}, authHeaders(ownerAToken, wsA.slug))
			)
		).toEqual({ count: 2 });

		const rejectedRes = await SELF.fetch(`${countUrl}?status=rejected`, {
			headers: authHeaders(ownerAToken, wsA.slug),
		});
		expect(rejectedRes.status).toBe(200);
		expect(await rejectedRes.json()).toEqual({ count: 0 });

		const adminRest = await SELF.fetch(countUrl, {
			headers: authHeaders(adminToken, wsA.slug),
		});
		expect(adminRest.status).toBe(200);
		expect(await adminRest.json()).toEqual({ count: 2 });
		expect(
			mcpData(
				await mcpCall(wsA.id, "get_access_request_count", {}, authHeaders(adminToken, wsA.slug))
			)
		).toEqual({ count: 2 });

		for (const role of ["member", "viewer"] as const) {
			const user = await seedNamedUser(`${role}-count-${suffix}@example.com`, role);
			await seedMember(wsA.id, user.id, role);
			const res = await SELF.fetch(countUrl, {
				headers: authHeaders(await seedUserToken(user.id), wsA.slug),
			});
			expect(res.status).toBe(403);
		}
	});

	it("shows a prior removal in the access-request list and preserves it in the approval activity row", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const alice = await seedNamedUser(`alice-removed-${suffix}@example.com`, "Alice Removed");
		const aliceToken = await seedUserToken(alice.id);
		const fresh = await seedNamedUser(`fresh-${suffix}@example.com`, "Fresh");
		const freshToken = await seedUserToken(fresh.id);
		const removedAt = 5000;

		await env.DB.prepare(
			"INSERT INTO provisioning_removals (workspace_id, user_id, removed_at) VALUES (?, ?, ?)"
		)
			.bind(wsA.id, alice.id, removedAt)
			.run();

		const aliceReqRes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: { Authorization: `Bearer ${aliceToken}`, "Content-Type": "application/json" },
			body: JSON.stringify({ workspaceSlug: wsA.slug, message: "Back again" }),
		});
		expect(aliceReqRes.status).toBe(201);
		const aliceReq = (await aliceReqRes.json()) as { id: string };

		const freshReqRes = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: { Authorization: `Bearer ${freshToken}`, "Content-Type": "application/json" },
			body: JSON.stringify({ workspaceSlug: wsA.slug }),
		});
		expect(freshReqRes.status).toBe(201);
		const freshReq = (await freshReqRes.json()) as { id: string };

		const listRes = await SELF.fetch(`${HOST}/api/workspaces/${wsA.slug}/access-requests`, {
			headers: authHeaders(ownerAToken, wsA.slug),
		});
		expect(listRes.status).toBe(200);
		const list = (await listRes.json()) as {
			items: Array<{
				id: string;
				userId: string;
				status: string;
				message: string | null;
				previouslyRemovedAt: number | null;
			}>;
			nextCursor: string | null;
		};
		expect(list.items).toHaveLength(2);
		expect(list.items.find((r) => r.id === aliceReq.id)).toMatchObject({
			userId: alice.id,
			status: "pending",
			message: "Back again",
			previouslyRemovedAt: removedAt,
		});
		expect(list.items.find((r) => r.id === freshReq.id)?.previouslyRemovedAt).toBeNull();

		// Same rows and removal history over MCP
		const mcpList = mcpData<{ items: typeof list.items }>(
			await mcpCall(wsA.id, "list_access_requests", {}, authHeaders(ownerAToken, wsA.slug))
		);
		expect(mcpList.items).toEqual(list.items);

		const approveRes = await SELF.fetch(
			`${HOST}/api/workspaces/${wsA.slug}/access-requests/${aliceReq.id}/approve`,
			{
				method: "POST",
				headers: authHeaders(ownerAToken, wsA.slug),
				body: JSON.stringify({ role: "viewer" }),
			}
		);
		expect(approveRes.status).toBe(200);
		const approved = (await approveRes.json()) as { reviewedAt: number; role: string };
		expect(approved.role).toBe("viewer");

		// The tombstone is cleared on approval, but the removal history is not silently lost:
		// the approval's activity row carries it.
		expect(
			await env.DB.prepare(
				"SELECT 1 FROM provisioning_removals WHERE workspace_id = ? AND user_id = ?"
			)
				.bind(wsA.id, alice.id)
				.first()
		).toBeNull();
		const activityRows = await env.DB.prepare(
			`SELECT entity_type, entity_id, actor_id, action, diff, created_at
			 FROM activity
			 WHERE workspace_id = ? AND entity_type = 'member' AND entity_id = ?`
		)
			.bind(wsA.id, alice.id)
			.all<{
				entity_type: string;
				entity_id: string;
				actor_id: string | null;
				action: string;
				diff: string | null;
				created_at: number;
			}>();
		expect(activityRows.results).toHaveLength(1);
		const row = activityRows.results[0];
		expect(row.entity_type).toBe("member");
		expect(row.entity_id).toBe(alice.id);
		expect(row.actor_id).toBe(ownerA.id);
		expect(row.action).toBe("created");
		expect(row.created_at).toBeGreaterThanOrEqual(approved.reviewedAt);
		expect(JSON.parse(row.diff ?? "{}")).toMatchObject({
			email: alice.email,
			role: "viewer",
			groupIds: [],
			via: "access_request",
			requestId: aliceReq.id,
			previouslyRemovedAt: removedAt,
		});
		const workspaceRows = await env.DB.prepare(
			"SELECT 1 FROM activity WHERE workspace_id = ? AND entity_type = 'workspace'"
		)
			.bind(wsA.id)
			.all();
		expect(workspaceRows.results).toEqual([]);
	});

	it("caps the access-request list at the default page size", async () => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const base = 1_800_000_000;
		const statements: D1PreparedStatement[] = [];
		for (let i = 0; i < 51; i++) {
			const userId = crypto.randomUUID();
			statements.push(
				env.DB.prepare(
					"INSERT INTO users (id, email, name, created_at) VALUES (?1, ?2, ?3, ?4)"
				).bind(userId, `bulk-${i}-${suffix}@example.com`, `Bulk ${i}`, base + i),
				env.DB.prepare(
					`INSERT INTO workspace_access_requests (id, workspace_id, user_id, status, created_at)
					 VALUES (?1, ?2, ?3, 'pending', ?4)`
				).bind(crypto.randomUUID(), wsA.id, userId, base + i)
			);
		}
		await env.DB.batch(statements);

		const listUrl = `${HOST}/api/workspaces/${wsA.slug}/access-requests`;
		const firstRes = await SELF.fetch(listUrl, {
			headers: authHeaders(ownerAToken, wsA.slug),
		});
		expect(firstRes.status).toBe(200);
		const first = (await firstRes.json()) as {
			items: Array<{ createdAt: number; id: string }>;
			nextCursor: string | null;
		};
		expect(first.items).toHaveLength(50);
		expect(first.nextCursor).not.toBeNull();

		const secondRes = await SELF.fetch(
			`${listUrl}?cursor=${encodeURIComponent(first.nextCursor!)}`,
			{ headers: authHeaders(ownerAToken, wsA.slug) }
		);
		expect(secondRes.status).toBe(200);
		const second = (await secondRes.json()) as {
			items: Array<{ createdAt: number; id: string }>;
			nextCursor: string | null;
		};
		expect(second.items).toHaveLength(1);
		expect(second.nextCursor).toBeNull();
	});
});
