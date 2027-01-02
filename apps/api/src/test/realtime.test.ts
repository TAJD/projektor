import { env, SELF } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceHub } from "../realtime/workspace-hub";
import { createIssue } from "../services/issue-create";
import { broadcastWorkspaceEvent } from "../services/realtime";
import type { ServiceCtx } from "../services/types";
import {
	authHeaders,
	seedGroupGrant,
	seedProject,
	seedProjectFixture,
	seedWorkspaceRoles,
} from "./helpers";

describe("Realtime WebSockets (Opt-In)", () => {
	let token: string;
	let slug: string;
	let workspaceId: string;
	let userId: string;
	let projectId: string;

	beforeEach(async () => {
		({ token, slug, workspaceId, userId, projectId } = await seedProjectFixture({ role: "owner" }));
	});

	it("returns 501 when WORKSPACE_HUB is not configured (graceful degradation)", async () => {
		const res = await SELF.fetch(`http://localhost/api/workspaces/${slug}/realtime`, {
			headers: {
				...authHeaders(token, slug),
				Upgrade: "websocket",
			},
		});
		expect(res.status).toBe(501);
		const body = (await res.json()) as { error: string };
		expect(body.error).toContain("Realtime WebSockets are not enabled");
	});

	it("broadcastWorkspaceEvent is a silent no-op when WORKSPACE_HUB is undefined", async () => {
		const ctx: ServiceCtx = {
			db: env.DB,
			kv: env.KV,
			r2: env.R2,
			workspaceId,
			userId,
		};

		await expect(
			broadcastWorkspaceEvent(ctx, {
				type: "issue.created",
				projectId,
				data: { id: "test-id" },
			})
		).resolves.toBeUndefined();
	});

	it("WorkspaceHub rejects WebSocket upgrades without internal identity headers", async () => {
		const state = {
			acceptWebSocket: vi.fn(),
			getWebSockets: vi.fn().mockReturnValue([]),
		};

		const hub = new WorkspaceHub(state as unknown as DurableObjectState, env as unknown as Env);

		const wsReq = new Request("http://localhost/realtime", {
			headers: { Upgrade: "websocket" },
		});
		const wsRes = await hub.fetch(wsReq);
		expect(wsRes.status).toBe(401);
		expect(state.acceptWebSocket).not.toHaveBeenCalled();
	});

	it("WorkspaceHub handles WebSocket upgrade, ping/pong, and subscription filtering", async () => {
		const state = {
			acceptWebSocket: vi.fn(),
			getWebSockets: vi.fn().mockReturnValue([]),
		};

		const hub = new WorkspaceHub(state as unknown as DurableObjectState, env as unknown as Env);

		// Non-websocket request
		const httpReq = new Request("http://localhost/realtime");
		const httpRes = await hub.fetch(httpReq);
		expect(httpRes.status).toBe(426);

		// WebSocket upgrade request with identity headers
		const wsReq = new Request("http://localhost/realtime", {
			headers: {
				Upgrade: "websocket",
				"X-Internal-User-Id": userId,
				"X-Internal-Workspace-Id": workspaceId,
				"X-Internal-Role": "owner",
			},
		});
		const wsRes = await hub.fetch(wsReq);
		expect(wsRes.status).toBe(101);
		expect(state.acceptWebSocket).toHaveBeenCalled();

		// Test ping message
		const mockWs = {
			send: vi.fn(),
			serializeAttachment: vi.fn(),
			deserializeAttachment: vi.fn().mockReturnValue({
				userId,
				workspaceId,
				role: "owner",
				visibleProjectIds: [projectId],
				subscribedAt: 12345,
				snapshotAt: Math.floor(Date.now() / 1000),
				credential: null,
			}),
			close: vi.fn(),
		};

		await hub.webSocketMessage(mockWs as unknown as WebSocket, JSON.stringify({ action: "ping" }));
		expect(mockWs.send).toHaveBeenCalledWith(expect.stringContaining('"type":"pong"'));

		// Test subscribe message
		await hub.webSocketMessage(
			mockWs as unknown as WebSocket,
			JSON.stringify({
				action: "subscribe",
				projects: [projectId],
				eventTypes: ["issue.*"],
			})
		);
		expect(mockWs.serializeAttachment).toHaveBeenCalledWith(
			expect.objectContaining({
				filters: {
					projects: [projectId],
					eventTypes: ["issue.*"],
				},
			})
		);
		expect(mockWs.send).toHaveBeenCalledWith(expect.stringContaining('"type":"subscribed"'));
	});

	it("WorkspaceHub.subscribe intersects requested projects with the caller's visible set", async () => {
		const mockWs = {
			send: vi.fn(),
			serializeAttachment: vi.fn(),
			deserializeAttachment: vi.fn().mockReturnValue({
				userId,
				workspaceId,
				role: "member",
				visibleProjectIds: [projectId],
				subscribedAt: 12345,
				snapshotAt: Math.floor(Date.now() / 1000),
				credential: null,
			}),
			close: vi.fn(),
		};

		const state = {
			acceptWebSocket: vi.fn(),
			getWebSockets: vi.fn().mockReturnValue([]),
		};
		const hub = new WorkspaceHub(state as unknown as DurableObjectState, env as unknown as Env);

		await hub.webSocketMessage(
			mockWs as unknown as WebSocket,
			JSON.stringify({
				action: "subscribe",
				projects: [projectId, "forbidden-project-id"],
				eventTypes: ["issue.*"],
			})
		);

		expect(mockWs.serializeAttachment).toHaveBeenCalledWith(
			expect.objectContaining({
				filters: {
					projects: [projectId],
					eventTypes: ["issue.*"],
				},
			})
		);
		const subscribedCall = mockWs.send.mock.calls.find((call) =>
			String(call[0]).includes('"type":"subscribed"')
		);
		expect(subscribedCall).toBeTruthy();
	});

	it("WorkspaceHub.broadcast sends events to matching sockets and filters non-matching", async () => {
		const matchingWs = {
			send: vi.fn(),
			deserializeAttachment: vi.fn().mockReturnValue({
				userId,
				workspaceId,
				role: "member",
				visibleProjectIds: [projectId],
				snapshotAt: Math.floor(Date.now() / 1000),
				credential: null,
				filters: {
					projects: [projectId],
					eventTypes: ["issue.*"],
				},
			}),
		};

		const otherProjectWs = {
			send: vi.fn(),
			deserializeAttachment: vi.fn().mockReturnValue({
				userId,
				workspaceId,
				role: "member",
				visibleProjectIds: ["other-project-id"],
				snapshotAt: Math.floor(Date.now() / 1000),
				credential: null,
				filters: {
					projects: ["other-project-id"],
					eventTypes: ["issue.*"],
				},
			}),
		};

		const otherTypeWs = {
			send: vi.fn(),
			deserializeAttachment: vi.fn().mockReturnValue({
				userId,
				workspaceId,
				role: "member",
				visibleProjectIds: [projectId],
				snapshotAt: Math.floor(Date.now() / 1000),
				credential: null,
				filters: {
					projects: [projectId],
					eventTypes: ["comment.*"],
				},
			}),
		};

		const state = {
			acceptWebSocket: vi.fn(),
			getWebSockets: vi.fn().mockReturnValue([matchingWs, otherProjectWs, otherTypeWs]),
		};

		const hub = new WorkspaceHub(state as unknown as DurableObjectState, env as unknown as Env);

		const result = await hub.broadcast({
			type: "issue.created",
			workspaceId,
			projectId,
			data: { id: "issue-123", title: "Test" },
			timestamp: Math.floor(Date.now() / 1000),
		});

		expect(result.recipientCount).toBe(1);
		expect(matchingWs.send).toHaveBeenCalledWith(expect.stringContaining('"type":"issue.created"'));
		expect(otherProjectWs.send).not.toHaveBeenCalled();
		expect(otherTypeWs.send).not.toHaveBeenCalled();
	});

	it("WorkspaceHub.broadcast enforces server-side visibility even without a client filter", async () => {
		const allowedWs = {
			send: vi.fn(),
			deserializeAttachment: vi.fn().mockReturnValue({
				userId,
				workspaceId,
				role: "member",
				visibleProjectIds: [projectId],
				snapshotAt: Math.floor(Date.now() / 1000),
				credential: null,
				filters: {},
			}),
		};

		const forbiddenWs = {
			send: vi.fn(),
			deserializeAttachment: vi.fn().mockReturnValue({
				userId,
				workspaceId,
				role: "member",
				visibleProjectIds: ["allowed-but-other"],
				snapshotAt: Math.floor(Date.now() / 1000),
				credential: null,
				filters: {},
			}),
		};

		const adminWs = {
			send: vi.fn(),
			deserializeAttachment: vi.fn().mockReturnValue({
				userId,
				workspaceId,
				role: "owner",
				visibleProjectIds: [projectId],
				snapshotAt: Math.floor(Date.now() / 1000),
				credential: null,
				filters: {},
			}),
		};

		const state = {
			acceptWebSocket: vi.fn(),
			getWebSockets: vi.fn().mockReturnValue([allowedWs, forbiddenWs, adminWs]),
		};

		const hub = new WorkspaceHub(state as unknown as DurableObjectState, env as unknown as Env);

		const result = await hub.broadcast({
			type: "issue.created",
			workspaceId,
			projectId,
			data: { id: "issue-123" },
			timestamp: Math.floor(Date.now() / 1000),
		});

		expect(result.recipientCount).toBe(2);
		expect(allowedWs.send).toHaveBeenCalled();
		expect(forbiddenWs.send).not.toHaveBeenCalled();
		expect(adminWs.send).toHaveBeenCalled();
	});

	it("WorkspaceHub.broadcast drops events for projects the socket cannot see", async () => {
		const spyWs = {
			send: vi.fn(),
			deserializeAttachment: vi.fn().mockReturnValue({
				userId,
				workspaceId,
				role: "member",
				visibleProjectIds: ["some-other-project"],
				snapshotAt: Math.floor(Date.now() / 1000),
				credential: null,
				filters: {
					projects: [projectId],
				},
			}),
		};

		const state = {
			acceptWebSocket: vi.fn(),
			getWebSockets: vi.fn().mockReturnValue([spyWs]),
		};

		const hub = new WorkspaceHub(state as unknown as DurableObjectState, env as unknown as Env);

		const result = await hub.broadcast({
			type: "issue.created",
			workspaceId,
			projectId,
			data: { id: "issue-123" },
			timestamp: Math.floor(Date.now() / 1000),
		});

		expect(result.recipientCount).toBe(0);
		expect(spyWs.send).not.toHaveBeenCalled();
	});

	it("WorkspaceHub.broadcast fails closed for non-admins when projectId is missing", async () => {
		const memberWs = {
			send: vi.fn(),
			deserializeAttachment: vi.fn().mockReturnValue({
				userId,
				workspaceId,
				role: "member",
				visibleProjectIds: [projectId],
				snapshotAt: Math.floor(Date.now() / 1000),
				credential: null,
				filters: {},
			}),
		};

		const adminWs = {
			send: vi.fn(),
			deserializeAttachment: vi.fn().mockReturnValue({
				userId,
				workspaceId,
				role: "owner",
				visibleProjectIds: [projectId],
				snapshotAt: Math.floor(Date.now() / 1000),
				credential: null,
				filters: {},
			}),
		};

		const state = {
			acceptWebSocket: vi.fn(),
			getWebSockets: vi.fn().mockReturnValue([memberWs, adminWs]),
		};

		const hub = new WorkspaceHub(state as unknown as DurableObjectState, env as unknown as Env);

		const result = await hub.broadcast({
			type: "workspace.announcement",
			workspaceId,
			data: { id: "announcement-1" },
			timestamp: Math.floor(Date.now() / 1000),
		});

		expect(result.recipientCount).toBe(1);
		expect(memberWs.send).not.toHaveBeenCalled();
		expect(adminWs.send).toHaveBeenCalled();
	});

	it("WorkspaceHub refreshes a stale visibility snapshot on ping", async () => {
		const roles = await seedWorkspaceRoles();
		const grantedProject = await seedProject(roles.workspace.id, "SEEN");
		await seedGroupGrant(roles.workspace.id, roles.member.user.id, grantedProject.id, "member");

		const serializeAttachment = vi.fn();
		const mockWs = {
			send: vi.fn(),
			serializeAttachment,
			deserializeAttachment: vi.fn().mockReturnValue({
				userId: roles.member.user.id,
				workspaceId: roles.workspace.id,
				role: "member",
				visibleProjectIds: [],
				subscribedAt: 1,
				snapshotAt: 1,
				credential: null,
			}),
			close: vi.fn(),
		};

		const state = {
			acceptWebSocket: vi.fn(),
			getWebSockets: vi.fn().mockReturnValue([]),
		};
		const hub = new WorkspaceHub(state as unknown as DurableObjectState, env as unknown as Env);

		await hub.webSocketMessage(mockWs as unknown as WebSocket, JSON.stringify({ action: "ping" }));

		expect(serializeAttachment).toHaveBeenCalledWith(
			expect.objectContaining({
				visibleProjectIds: [grantedProject.id],
			})
		);
		expect(mockWs.send).toHaveBeenCalledWith(expect.stringContaining('"type":"pong"'));
	});

	it("WorkspaceHub drops a removed admin's stale elevated access on refresh", async () => {
		const roles = await seedWorkspaceRoles();
		await env.DB.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
			.bind(roles.workspace.id, roles.owner.user.id)
			.run();

		const serializeAttachment = vi.fn();
		let attachment = {
			userId: roles.owner.user.id,
			workspaceId: roles.workspace.id,
			role: "owner",
			visibleProjectIds: [],
			subscribedAt: 1,
			snapshotAt: 1,
			credential: null,
		};
		const mockWs = {
			send: vi.fn(),
			serializeAttachment: serializeAttachment.mockImplementation((next) => {
				attachment = next;
			}),
			deserializeAttachment: vi.fn().mockImplementation(() => attachment),
			close: vi.fn(),
		};

		const state = {
			acceptWebSocket: vi.fn(),
			getWebSockets: vi.fn().mockReturnValue([mockWs]),
		};
		const hub = new WorkspaceHub(state as unknown as DurableObjectState, env as unknown as Env);

		await hub.webSocketMessage(mockWs as unknown as WebSocket, JSON.stringify({ action: "ping" }));

		expect(serializeAttachment).toHaveBeenCalledWith(
			expect.objectContaining({ role: undefined, visibleProjectIds: [] })
		);

		const { recipientCount } = await hub.broadcast({
			type: "workspace.event",
			workspaceId: roles.workspace.id,
			data: { id: "should-not-reach-removed-admin" },
			timestamp: Math.floor(Date.now() / 1000),
		});
		expect(recipientCount).toBe(0);
		expect(mockWs.send).not.toHaveBeenCalledWith(
			expect.stringContaining("should-not-reach-removed-admin")
		);
	});

	it("WorkspaceHub.fetch computes visibleProjectIds from the database on upgrade", async () => {
		const roles = await seedWorkspaceRoles();
		const grantedProject = await seedProject(roles.workspace.id, "SEEN");
		await seedProject(roles.workspace.id, "HID");
		await seedGroupGrant(roles.workspace.id, roles.member.user.id, grantedProject.id, "member");

		const acceptWebSocket = vi.fn();
		const state = {
			acceptWebSocket,
			getWebSockets: vi.fn().mockReturnValue([]),
		};

		const hub = new WorkspaceHub(state as unknown as DurableObjectState, env as unknown as Env);

		const req = new Request("http://localhost/realtime", {
			headers: {
				Upgrade: "websocket",
				"X-Internal-User-Id": roles.member.user.id,
				"X-Internal-Workspace-Id": roles.workspace.id,
				"X-Internal-Role": "member",
			},
		});

		const res = await hub.fetch(req);
		expect(res.status).toBe(101);
		expect(acceptWebSocket).toHaveBeenCalled();
	});

	it("WorkspaceHub.fetch computes all project IDs for owner/admin on upgrade", async () => {
		const roles = await seedWorkspaceRoles();
		await seedProject(roles.workspace.id, "P1");
		await seedProject(roles.workspace.id, "P2");

		const acceptWebSocket = vi.fn();
		const state = {
			acceptWebSocket,
			getWebSockets: vi.fn().mockReturnValue([]),
		};

		const hub = new WorkspaceHub(state as unknown as DurableObjectState, env as unknown as Env);

		const req = new Request("http://localhost/realtime", {
			headers: {
				Upgrade: "websocket",
				"X-Internal-User-Id": roles.owner.user.id,
				"X-Internal-Workspace-Id": roles.workspace.id,
				"X-Internal-Role": "owner",
			},
		});

		const res = await hub.fetch(req);
		expect(res.status).toBe(101);
		expect(acceptWebSocket).toHaveBeenCalled();
	});

	it("dispatches broadcast event when creating an issue with WORKSPACE_HUB stub", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(new Response(JSON.stringify({ recipientCount: 1 })));
		const mockStub = {
			fetch: fetchMock,
		};
		const mockHubNamespace = {
			idFromName: vi.fn().mockReturnValue("mock-do-id"),
			get: vi.fn().mockReturnValue(mockStub),
		};

		const ctx: ServiceCtx = {
			db: env.DB,
			kv: env.KV,
			r2: env.R2,
			workspaceId,
			userId,
			role: "owner",
			workspaceHub: mockHubNamespace as unknown as DurableObjectNamespace,
		};

		const created = await createIssue(ctx, {
			projectId,
			title: "Realtime test issue",
		});

		expect(created.id).toBeTruthy();
		expect(fetchMock).toHaveBeenCalledWith(
			"http://do/broadcast",
			expect.objectContaining({
				method: "POST",
				body: expect.stringContaining('"type":"issue.created"'),
			})
		);
	});
});
