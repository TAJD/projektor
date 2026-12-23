import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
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
		expect(await restPending.json()).toEqual([]);

		const mcpPending = await mcpCall<{ content: Array<{ text: string }> }>(
			wsA.id,
			"list_access_requests",
			{},
			authHeaders(ownerAToken, wsA.slug)
		);
		expect(mcpData(mcpPending)).toEqual([]);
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

	it("returns identical pending requests over REST and MCP, restricted to workspace owner and isolated across workspaces", async () => {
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
		const restList = (await restListRes.json()) as Array<{
			id: string;
			userId: string;
			email: string;
			name: string;
			status: string;
			message: string | null;
		}>;

		const mcpListRes = await mcpCall<{ content: Array<{ text: string }> }>(
			wsA.id,
			"list_access_requests",
			{},
			authHeaders(ownerAToken, wsA.slug)
		);
		const mcpList = mcpData<typeof restList>(mcpListRes);

		expect(restList).toHaveLength(1);
		expect(restList[0]).toMatchObject({
			id: reqA.id,
			userId: alice.id,
			email: alice.email,
			name: "Alice Requester",
			status: "pending",
			message: "Please add me to A",
		});
		expect(mcpList).toEqual(restList);

		// Admin, member, and viewer cannot list, approve, or reject
		for (const role of ["admin", "member", "viewer"] as const) {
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
		const wsBPending = mcpData<Array<{ id: string }>>(
			await mcpCall(wsB.id, "list_access_requests", {}, authHeaders(ownerBToken, wsB.slug))
		);
		expect(wsBPending.map((r) => r.id)).toEqual([reqB.id]);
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
		expect(await restPending.json()).toEqual([]);
		expect(
			mcpData(await mcpCall(wsA.id, "list_access_requests", {}, authHeaders(ownerAToken, wsA.slug)))
		).toEqual([]);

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

	it("rejecting removes request from pending without granting membership and allows a later re-request", async () => {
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
		expect(await rejectRes.json()).toMatchObject({ id: req1Id, status: "rejected" });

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
			mcpData(await mcpCall(wsB.id, "list_access_requests", {}, authHeaders(ownerBToken, wsB.slug)))
		).toEqual([]);
		const rejected = mcpData<Array<{ id: string; status: string }>>(
			await mcpCall(
				wsB.id,
				"list_access_requests",
				{ status: "rejected" },
				authHeaders(ownerBToken, wsB.slug)
			)
		);
		expect(rejected).toHaveLength(1);
		expect(rejected[0].id).toBe(req1Id);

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

		// Bob can submit a new request later
		const req2Res = await SELF.fetch(`${HOST}/api/access-requests`, {
			method: "POST",
			headers: { Authorization: `Bearer ${bobToken}`, "Content-Type": "application/json" },
			body: JSON.stringify({ workspaceSlug: wsB.slug, message: "Second try" }),
		});
		expect(req2Res.status).toBe(201);
		const { id: req2Id } = (await req2Res.json()) as { id: string };
		expect(req2Id).not.toBe(req1Id);

		const pendingAfter = mcpData<Array<{ id: string }>>(
			await mcpCall(wsB.id, "list_access_requests", {}, authHeaders(ownerBToken, wsB.slug))
		);
		expect(pendingAfter.map((r) => r.id)).toEqual([req2Id]);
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
		const pending = mcpData<unknown[]>(
			await mcpCall(wsA.id, "list_access_requests", {}, authHeaders(ownerAToken, wsA.slug))
		);
		expect(pending).toEqual([]);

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

		const approved = await approveAccessRequest(ownerCtx, {
			id: pendingReq.id,
			role: "member",
		});
		expect(approved.role).toBe("viewer");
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

		// 2. Automatic provisioning closes pending access requests with the provisioned role
		const autoUser = await seedNamedUser(`auto-join-${suffix}@example.com`, "Auto");
		const autoReq = await requestWorkspaceAccess(
			{ ...ownerCtx, workspaceId: "", userId: autoUser.id, role: "viewer" },
			{ workspaceSlug: wsA.slug }
		);
		env.DEFAULT_WORKSPACE_SLUG = wsA.slug;
		env.AUTO_JOIN_ROLE = "viewer";
		await ensureUserProvisioned(env, autoUser);

		expect(await listAccessRequests(ownerCtx, {})).toEqual([]);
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
		expect(await listAccessRequests(ownerCtx, {})).toEqual([]);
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
		const wsBPending = mcpData<Array<{ userId: string; message: string | null }>>(
			await mcpCall(wsB.id, "list_access_requests", {}, authHeaders(ownerBToken, wsB.slug))
		);
		expect(wsBPending).toHaveLength(1);
		expect(wsBPending[0]).toMatchObject({
			userId: wsAMember.id,
			message: "Joining wsB from wsA",
		});
	});
});
