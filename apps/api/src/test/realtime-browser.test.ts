import { env, SELF } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceHub } from "../realtime/workspace-hub";
import {
	authHeaders,
	seedMember,
	seedProjectFixture,
	seedUser,
	seedUserToken,
	seedWorkspace,
} from "./helpers";
import { resetRateLimits } from "./rate-limit-reset";

describe("Browser realtime connection caps", () => {
	it("caps sockets per user", async () => {
		const f = await seedProjectFixture({ role: "member" });
		const existing = Array.from({ length: 20 }, () => ({
			deserializeAttachment: () => ({
				userId: f.userId,
				workspaceId: f.workspaceId,
				role: "member",
				visibleProjectIds: [f.projectId],
			}),
		}));
		const acceptWebSocket = vi.fn();
		const hub = new WorkspaceHub(
			{
				acceptWebSocket,
				getWebSockets: vi.fn().mockReturnValue(existing),
			} as unknown as DurableObjectState,
			env as unknown as Env
		);
		const res = await hub.fetch(
			new Request("http://localhost/realtime", {
				headers: {
					Upgrade: "websocket",
					"X-Internal-User-Id": f.userId,
					"X-Internal-Workspace-Id": f.workspaceId,
				},
			})
		);
		expect(res.status).toBe(429);
		expect(acceptWebSocket).not.toHaveBeenCalled();
	});

	it("caps sockets per workspace", async () => {
		const f = await seedProjectFixture({ role: "member" });
		const existing = Array.from({ length: 200 }, (_, index) => ({
			deserializeAttachment: () => ({
				userId: `other-${index}`,
				workspaceId: f.workspaceId,
				role: "member",
				visibleProjectIds: [f.projectId],
			}),
		}));
		const acceptWebSocket = vi.fn();
		const hub = new WorkspaceHub(
			{
				acceptWebSocket,
				getWebSockets: vi.fn().mockReturnValue(existing),
			} as unknown as DurableObjectState,
			env as unknown as Env
		);
		const res = await hub.fetch(
			new Request("http://localhost/realtime", {
				headers: {
					Upgrade: "websocket",
					"X-Internal-User-Id": f.userId,
					"X-Internal-Workspace-Id": f.workspaceId,
				},
			})
		);
		expect(res.status).toBe(429);
		expect(acceptWebSocket).not.toHaveBeenCalled();
	});
});

describe("Browser realtime workspace query fallback", () => {
	it("resolves ?workspace=<slug> for a member's WebSocket upgrade (reaches the hub check)", async () => {
		const f = await seedProjectFixture({ role: "member" });
		await resetRateLimits();
		const res = await SELF.fetch(
			`http://localhost/api/realtime?workspace=${encodeURIComponent(f.slug)}`,
			{
				headers: { Authorization: `Bearer ${f.token}`, Upgrade: "websocket" },
			}
		);
		// WORKSPACE_HUB is absent in the test config: 501 proves auth + workspace
		// resolution passed (not the 400 "missing X-Workspace-Slug" response).
		expect(res.status).toBe(501);
	});

	it("still rejects a missing workspace, an unknown workspace and a non-member", async () => {
		const f = await seedProjectFixture({ role: "member" });
		await resetRateLimits();
		const missing = await SELF.fetch("http://localhost/api/realtime", {
			headers: { Authorization: `Bearer ${f.token}`, Upgrade: "websocket" },
		});
		expect(missing.status).toBe(400);

		const unknown = await SELF.fetch("http://localhost/api/realtime?workspace=nope-nope", {
			headers: { Authorization: `Bearer ${f.token}`, Upgrade: "websocket" },
		});
		expect(unknown.status).toBe(404);

		const other = await seedWorkspace(`other-${crypto.randomUUID().slice(0, 8)}`);
		const otherUser = await seedUser(`outsider-${crypto.randomUUID().slice(0, 8)}@example.com`);
		await seedMember(other.id, otherUser.id, "member");
		const userToken = await seedUserToken(f.userId);
		await resetRateLimits();
		const nonMember = await SELF.fetch(
			`http://localhost/api/realtime?workspace=${encodeURIComponent(other.slug)}`,
			{
				headers: { Authorization: `Bearer ${userToken}`, Upgrade: "websocket" },
			}
		);
		expect(nonMember.status).toBe(403);
	});

	it("does not broaden the query fallback to other API paths", async () => {
		const f = await seedProjectFixture({ role: "member" });
		await resetRateLimits();
		const res = await SELF.fetch(
			`http://localhost/api/issues?workspace=${encodeURIComponent(f.slug)}`,
			{ headers: { Authorization: `Bearer ${f.token}` } }
		);
		expect(res.status).toBe(400);
	});
});

describe("Browser realtime Origin validation", () => {
	const queryPath = (slug: string) => `/api/realtime?workspace=${encodeURIComponent(slug)}`;

	it("allows a same-origin upgrade on both realtime routes", async () => {
		const f = await seedProjectFixture({ role: "member" });
		await resetRateLimits();
		const queryRes = await SELF.fetch(`http://localhost${queryPath(f.slug)}`, {
			headers: {
				Authorization: `Bearer ${f.token}`,
				Upgrade: "websocket",
				Origin: "http://localhost",
			},
		});
		expect(queryRes.status).toBe(501);

		await resetRateLimits();
		const slugRes = await SELF.fetch(`http://localhost/api/workspaces/${f.slug}/realtime`, {
			headers: {
				...authHeaders(f.token, f.slug),
				Upgrade: "websocket",
				Origin: "http://localhost",
			},
		});
		expect(slugRes.status).toBe(501);
	});

	it("rejects a cross-origin upgrade before the hub on both routes", async () => {
		const f = await seedProjectFixture({ role: "member" });
		for (const origin of ["https://attacker.example", "null"]) {
			await resetRateLimits();
			const queryRes = await SELF.fetch(`http://localhost${queryPath(f.slug)}`, {
				headers: {
					Authorization: `Bearer ${f.token}`,
					Upgrade: "websocket",
					Origin: origin,
				},
			});
			expect(queryRes.status, origin).toBe(403);
			expect(((await queryRes.json()) as { error: string }).error).toContain("Cross-origin");

			await resetRateLimits();
			const slugRes = await SELF.fetch(`http://localhost/api/workspaces/${f.slug}/realtime`, {
				headers: {
					...authHeaders(f.token, f.slug),
					Upgrade: "websocket",
					Origin: origin,
				},
			});
			expect(slugRes.status, origin).toBe(403);
			expect(((await slugRes.json()) as { error: string }).error).toContain("Cross-origin");
		}
	});

	it("allows an origin explicitly listed in CORS_ALLOWED_ORIGINS", async () => {
		const f = await seedProjectFixture({ role: "member" });
		const previous = env.CORS_ALLOWED_ORIGINS;
		env.CORS_ALLOWED_ORIGINS = "https://app.example, https://other.example";
		try {
			await resetRateLimits();
			const queryRes = await SELF.fetch(`http://localhost${queryPath(f.slug)}`, {
				headers: {
					Authorization: `Bearer ${f.token}`,
					Upgrade: "websocket",
					Origin: "https://app.example",
				},
			});
			expect(queryRes.status).toBe(501);

			await resetRateLimits();
			const slugRes = await SELF.fetch(`http://localhost/api/workspaces/${f.slug}/realtime`, {
				headers: {
					...authHeaders(f.token, f.slug),
					Upgrade: "websocket",
					Origin: "https://other.example",
				},
			});
			expect(slugRes.status).toBe(501);
		} finally {
			env.CORS_ALLOWED_ORIGINS = previous;
		}
	});

	it("allows an absent Origin for non-browser clients", async () => {
		const f = await seedProjectFixture({ role: "member" });
		await resetRateLimits();
		const queryRes = await SELF.fetch(`http://localhost${queryPath(f.slug)}`, {
			headers: { Authorization: `Bearer ${f.token}`, Upgrade: "websocket" },
		});
		expect(queryRes.status).toBe(501);

		await resetRateLimits();
		const slugRes = await SELF.fetch(`http://localhost/api/workspaces/${f.slug}/realtime`, {
			headers: { ...authHeaders(f.token, f.slug), Upgrade: "websocket" },
		});
		expect(slugRes.status).toBe(501);
	});
});
