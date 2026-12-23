import { createExecutionContext, env, SELF, waitOnExecutionContext } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../index";
import { type SocketAttachment, WorkspaceHub } from "../realtime/workspace-hub";
import { deleteUserToken } from "../services/user-tokens";
import { removeMember, revokeToken } from "../services/workspaces";
import {
	authHeaders,
	seedGroupGrant,
	seedMember,
	seedProject,
	seedProjectFixture,
	seedToken,
	seedUser,
	seedUserToken,
	seedWorkspaceRoles,
} from "./helpers";

const nowSecs = () => Math.floor(Date.now() / 1000);

function socket(attachment: SocketAttachment) {
	let stored = structuredClone(attachment);
	const ws = {
		closedWith: undefined as number | undefined,
		received: [] as string[],
		serializeAttachment: (next: SocketAttachment) => {
			stored = structuredClone(next);
		},
		deserializeAttachment: () => structuredClone(stored),
		send: (message: string) => {
			if (ws.closedWith !== undefined) throw new Error("closed");
			const parsed = JSON.parse(message);
			ws.received.push(parsed.data?.id ?? parsed.type);
		},
		close: (code: number) => {
			ws.closedWith = code;
		},
	};
	return ws;
}

type FakeSocket = ReturnType<typeof socket>;

// A new hub per call has no memory, like one woken from hibernation.
function makeHub(sockets: FakeSocket[] = [], accepted: WebSocket[] = []) {
	const state = {
		acceptWebSocket: (ws: WebSocket) => accepted.push(ws),
		getWebSockets: () => sockets,
	};
	return new WorkspaceHub(state as unknown as DurableObjectState, env as unknown as Env);
}

function namespace(sockets: FakeSocket[]) {
	return {
		idFromName: (name: string) => name,
		get: () => ({
			fetch: (url: string, init?: RequestInit) => makeHub(sockets).fetch(new Request(url, init)),
		}),
	} as unknown as DurableObjectNamespace;
}

async function tokenId(userId: string) {
	const row = await env.DB.prepare("SELECT id FROM api_tokens WHERE user_id = ?")
		.bind(userId)
		.first<{ id: string }>();
	return row?.id as string;
}

describe("PROJ-1223: realtime sockets end with the credential that opened them", () => {
	let workspaceId: string;
	let ownerId: string;
	let memberId: string;
	let projectId: string;

	beforeEach(async () => {
		const roles = await seedWorkspaceRoles();
		workspaceId = roles.workspace.id;
		ownerId = roles.owner.user.id;
		memberId = (await seedUser(`rt-${crypto.randomUUID()}@example.com`)).id;
		await seedMember(workspaceId, memberId, "member");
		projectId = (await seedProject(workspaceId, "RTC")).id;
		await seedGroupGrant(workspaceId, memberId, projectId);
	});

	afterEach(() => vi.useRealTimers());

	const memberSocket = (credential?: SocketAttachment["credential"]) =>
		socket({
			userId: memberId,
			workspaceId,
			role: "member",
			visibleProjectIds: [projectId],
			subscribedAt: nowSecs(),
			snapshotAt: nowSecs(),
			...(credential !== undefined ? { credential } : {}),
		});

	const serviceCtx = (sockets: FakeSocket[]) => ({
		db: env.DB,
		kv: env.KV,
		r2: env.R2,
		workspaceId,
		userId: ownerId,
		role: "owner" as const,
		workspaceHub: namespace(sockets),
	});

	const emit = (sockets: FakeSocket[], id: string) =>
		makeHub(sockets).broadcast({
			type: "issue.updated",
			workspaceId,
			projectId,
			data: { id },
			timestamp: nowSecs(),
		});

	const upgrade = (headers: Record<string, string>) =>
		new Request("http://do/api/realtime", {
			headers: {
				Upgrade: "websocket",
				"X-Internal-User-Id": memberId,
				"X-Internal-Workspace-Id": workspaceId,
				...headers,
			},
		});

	async function attach(headers: Record<string, string>) {
		const accepted: WebSocket[] = [];
		const response = await makeHub([], accepted).fetch(upgrade(headers));
		return { response, attachment: accepted[0]?.deserializeAttachment() as SocketAttachment };
	}

	it("records the token's id and expiry, never the token", async () => {
		const expiresAt = nowSecs() + 3600;
		const raw = await seedToken(workspaceId, memberId, { expiresAt });
		const id = await tokenId(memberId);

		const { response, attachment } = await attach({ "X-Internal-Token-Id": id });

		expect(response.status).toBe(101);
		expect(attachment.credential).toEqual({ tokenId: id, expiresAt });
		expect(JSON.stringify(attachment)).not.toContain(raw);
	});

	it("records no credential for a browser session", async () => {
		expect((await attach({})).attachment.credential).toBeNull();
	});

	it("refuses an upgrade whose token was revoked since the Worker authorised it", async () => {
		const { response } = await attach({ "X-Internal-Token-Id": "gone" });
		expect(response.status).toBe(403);
	});

	it.each([
		[
			"the workspace revoke",
			(id: string, sockets: FakeSocket[]) => revokeToken(serviceCtx(sockets), id),
		],
		[
			"the owner of a workspace token deleting it",
			(id: string, sockets: FakeSocket[]) =>
				deleteUserToken({ ...serviceCtx(sockets), userId: memberId }, id),
		],
	])("closes the token's socket on %s and leaves the others", async (_name, revoke) => {
		await seedToken(workspaceId, memberId);
		const id = await tokenId(memberId);
		const revoked = memberSocket({ tokenId: id, expiresAt: null });
		const browser = memberSocket(null);

		await revoke(id, [revoked, browser]);

		expect(revoked.closedWith).toBe(1008);
		expect(browser.closedWith).toBeUndefined();
		await emit([revoked, browser], "after");
		expect(revoked.received).toEqual([]);
		expect(browser.received).toEqual(["after"]);
	});

	it("closes a user-scoped token's socket when it is deleted", async () => {
		await seedUserToken(memberId);
		const id = await tokenId(memberId);
		const ws = memberSocket({ tokenId: id, expiresAt: null });

		await deleteUserToken({ ...serviceCtx([ws]), userId: memberId }, id);

		expect(ws.closedWith).toBe(1008);
	});

	it("closes a token socket when its owner is removed", async () => {
		await seedToken(workspaceId, memberId);
		const ws = memberSocket({ tokenId: await tokenId(memberId), expiresAt: null });

		await removeMember(serviceCtx([ws]), memberId);

		expect(ws.closedWith).toBe(1008);
	});

	it("notices a revocation whose push was lost once the snapshot goes stale", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const ws = memberSocket({ tokenId: "revoked-without-a-push", expiresAt: null });

		vi.setSystemTime(Date.now() + 301_000);
		await emit([ws], "after");

		expect(ws.closedWith).toBe(1008);
		expect(ws.received).toEqual([]);
	});

	it("sends nothing once the token expires, without any revoke or re-read", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const ws = memberSocket({ tokenId: "t", expiresAt: nowSecs() + 60 });
		await emit([ws], "before");

		vi.setSystemTime(Date.now() + 61_000);
		await emit([ws], "after");

		expect(ws.received).toEqual(["before"]);
		expect(ws.closedWith).toBe(1008);
	});

	it("does not answer a message on an expired socket", async () => {
		const ws = memberSocket({ tokenId: "t", expiresAt: nowSecs() - 1 });

		await makeHub([ws]).webSocketMessage(ws as unknown as WebSocket, '{"action":"ping"}');

		expect(ws.received).toEqual([]);
		expect(ws.closedWith).toBe(1008);
	});

	it("asks a socket attached by the previous version to reconnect", async () => {
		const legacy = memberSocket();

		await emit([legacy], "one");

		expect(legacy.received).toEqual([]);
		expect(legacy.closedWith).toBe(1012);
	});
});

describe("PROJ-1223: what the realtime route tells the hub", () => {
	it("passes the authenticating token's id and drops a client-supplied one", async () => {
		const { token, slug, userId } = await seedProjectFixture({ role: "owner" });
		let forwarded: Request | undefined;
		const hub = {
			idFromName: () => "hub",
			get: () => ({
				fetch: (request: Request) => {
					forwarded = request;
					return new Response(null, { status: 204 });
				},
			}),
		};
		const ctx = createExecutionContext();
		await app.fetch(
			new Request("http://localhost/api/realtime", {
				headers: {
					...authHeaders(token, slug),
					Upgrade: "websocket",
					"X-Internal-Token-Id": "spoofed",
				},
			}),
			{ ...(env as unknown as Env), WORKSPACE_HUB: hub as unknown as DurableObjectNamespace },
			ctx
		);
		await waitOnExecutionContext(ctx);

		expect(forwarded?.headers.get("X-Internal-Token-Id")).toBe(await tokenId(userId));
	});

	it("does not open a socket for an OAuth access token", async () => {
		const { slug } = await seedProjectFixture({ role: "owner" });
		const res = await SELF.fetch("http://localhost/api/realtime", {
			headers: { ...authHeaders("user:grant:secret", slug), Upgrade: "websocket" },
		});
		expect(res.status).toBe(401);
	});
});
