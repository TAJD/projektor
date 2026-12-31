import { env } from "cloudflare:workers";
import type { Env } from "@projektor/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type SocketAttachment, WorkspaceHub } from "../realtime/workspace-hub";
import { deleteGroup, removeGroupGrant, removeGroupMember } from "../services/groups";
import { deleteProject } from "../services/projects";
import type { ServiceCtx } from "../services/types";
import { deleteWorkspace, removeMember, updateMemberRole } from "../services/workspaces";
import { seedGroupGrant, seedMember, seedProject, seedUser, seedWorkspaceRoles } from "./helpers";

const now = () => Math.floor(Date.now() / 1000);

function socket(attachment: Partial<SocketAttachment> & { userId: string; workspaceId: string }) {
	let stored: SocketAttachment = {
		role: "member",
		visibleProjectIds: [],
		subscribedAt: now(),
		snapshotAt: now(),
		credential: null,
		...attachment,
	};
	const received: string[] = [];
	const ws = {
		closedWith: undefined as number | undefined,
		received,
		attachment: () => stored,
		serializeAttachment: (next: SocketAttachment) => {
			stored = structuredClone(next);
		},
		deserializeAttachment: () => structuredClone(stored),
		send: (message: string) => {
			if (ws.closedWith !== undefined) throw new Error("closed");
			const parsed = JSON.parse(message);
			if (parsed.data) received.push(parsed.data.id);
		},
		close: (code: number) => {
			ws.closedWith = code;
		},
	};
	return ws;
}

type FakeSocket = ReturnType<typeof socket>;

function makeHub(sockets: FakeSocket[], db: D1Database = env.DB) {
	const state = { acceptWebSocket: vi.fn(), getWebSockets: () => sockets };
	return new WorkspaceHub(
		state as unknown as DurableObjectState,
		{ ...env, DB: db } as unknown as Env
	);
}

/** env.DB, calling `afterQuery` once each statement's result is in hand. */
function watchedDb(afterQuery: () => unknown): D1Database {
	const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
		new Proxy(statement, {
			get(target, property) {
				const value = Reflect.get(target, property);
				if (typeof value !== "function") return value;
				if (property === "bind") return (...args: unknown[]) => wrap(value.apply(target, args));
				return async (...args: unknown[]) => {
					const result = await value.apply(target, args);
					await afterQuery();
					return result;
				};
			},
		});
	return { prepare: (sql: string) => wrap(env.DB.prepare(sql)) } as unknown as D1Database;
}

function deferred() {
	let resolve = () => {};
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

/** A DB whose nth query result is held back until `release()`. */
function gatedDb(nth = 1) {
	const reached = deferred();
	const gate = deferred();
	let queries = 0;
	const db = watchedDb(async () => {
		if (++queries !== nth) return;
		reached.resolve();
		await gate.promise;
	});
	return { db, reached: reached.promise, release: () => gate.resolve() };
}

/**
 * Sequential D1 round trips, more than a competing hub task needs. A hub that let it run
 * beside the held read would finish it in this time; a correct one leaves it queued.
 */
async function letCompetingTaskRun() {
	for (let i = 0; i < 10; i++) await env.DB.prepare("SELECT 1").first();
}

function namespace(fetch: (request: Request) => Promise<Response>) {
	return {
		idFromName: () => "hub",
		get: () => ({ fetch: (url: string, init?: RequestInit) => fetch(new Request(url, init)) }),
	} as unknown as DurableObjectNamespace;
}

describe("realtime access revocation (PROJ-1212)", () => {
	let workspaceId: string;
	let slug: string;
	let ownerId: string;
	let memberId: string;
	let a: string;
	let b: string;
	let groupA: string;

	beforeEach(async () => {
		const roles = await seedWorkspaceRoles();
		workspaceId = roles.workspace.id;
		slug = roles.workspace.slug;
		ownerId = roles.owner.user.id;
		memberId = roles.member.user.id;
		a = (await seedProject(workspaceId, "AAA")).id;
		b = (await seedProject(workspaceId, "BBB")).id;
		groupA = (await seedGroupGrant(workspaceId, memberId, a)).groupId;
		await seedGroupGrant(workspaceId, memberId, b);
	});

	const memberSocket = (extra: Partial<SocketAttachment> = {}) =>
		socket({ userId: memberId, workspaceId, visibleProjectIds: [a, b], ...extra });

	const ownerCtx = (hub: WorkspaceHub): ServiceCtx => ({
		db: env.DB,
		kv: env.KV,
		r2: env.R2,
		workspaceId,
		userId: ownerId,
		role: "owner",
		workspaceHub: namespace((request) => hub.fetch(request)),
	});

	const emit = (hub: WorkspaceHub, id: string, projectId?: string) =>
		hub.broadcast({
			type: "issue.updated",
			workspaceId,
			projectId,
			data: { id },
			timestamp: now(),
		});

	const removeMemberRow = () =>
		env.DB.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
			.bind(workspaceId, memberId)
			.run();

	it("closes a removed member's idle socket and sends it nothing more", async () => {
		const ws = memberSocket();
		const hub = makeHub([ws]);
		await emit(hub, "before", a);

		await removeMember(ownerCtx(hub), memberId);

		expect(ws.closedWith).toBe(1008);
		expect((await emit(hub, "after", a)).recipientCount).toBe(0);
		expect(ws.received).toEqual(["before"]);
	});

	it("stops events for a project whose grant is removed and keeps the others", async () => {
		const ws = memberSocket();
		const hub = makeHub([ws]);

		await removeGroupGrant(ownerCtx(hub), groupA, a);
		await emit(hub, "a", a);
		await emit(hub, "b", b);

		expect(ws.received).toEqual(["b"]);
		expect(ws.closedWith).toBeUndefined();
	});

	it.each([
		["removing the group member", (ctx: ServiceCtx) => removeGroupMember(ctx, groupA, memberId)],
		["deleting the group", (ctx: ServiceCtx) => deleteGroup(ctx, groupA)],
		["deleting the project", (ctx: ServiceCtx) => deleteProject(ctx, a)],
	])("updates the snapshot at once after %s", async (_name, revoke) => {
		const ws = memberSocket();
		const hub = makeHub([ws]);

		await revoke(ownerCtx(hub));

		expect(ws.attachment().visibleProjectIds).toEqual([b]);
	});

	it("closes sockets when the workspace is deleted", async () => {
		await deleteProject(ownerCtx(makeHub([])), a);
		await deleteProject(ownerCtx(makeHub([])), b);
		const ws = memberSocket();

		await deleteWorkspace(ownerCtx(makeHub([ws])), slug, "projektor");

		expect(ws.closedWith).toBe(1008);
	});

	it("drops a demoted admin to their grants", async () => {
		const admin = await seedUser(`admin-${crypto.randomUUID()}@example.com`);
		await seedMember(workspaceId, admin.id, "admin");
		await seedGroupGrant(workspaceId, admin.id, b);
		const ws = socket({
			userId: admin.id,
			workspaceId,
			role: "admin",
			visibleProjectIds: [a, b],
		});
		const hub = makeHub([ws]);

		await updateMemberRole(ownerCtx(hub), admin.id, { role: "member" });
		await emit(hub, "a", a);
		await emit(hub, "b", b);
		await emit(hub, "workspace");

		expect(ws.received).toEqual(["b"]);
	});

	it("refreshes a stale snapshot in broadcast when no push arrived", async () => {
		const ws = memberSocket({ snapshotAt: 0 });
		const hub = makeHub([ws]);
		await removeMemberRow();

		expect((await emit(hub, "after", a)).recipientCount).toBe(0);
		expect(ws.closedWith).toBe(1008);
	});

	it("does not query for a fresh snapshot", async () => {
		const query = vi.fn();
		const hub = makeHub([memberSocket()], watchedDb(query));

		await emit(hub, "one", a);
		await emit(hub, "two", a);

		expect(query).not.toHaveBeenCalled();
	});

	it("reads stale access in one batch for all users and sockets", async () => {
		const query = vi.fn();
		const viewer = await seedUser(`viewer-${crypto.randomUUID()}@example.com`);
		await seedMember(workspaceId, viewer.id, "viewer");
		const sockets = [
			memberSocket({ snapshotAt: 0 }),
			memberSocket({ snapshotAt: 0 }),
			socket({ userId: viewer.id, workspaceId, snapshotAt: 0 }),
			socket({ userId: ownerId, workspaceId, snapshotAt: 0 }),
		];
		const hub = makeHub(sockets, watchedDb(query));

		expect((await emit(hub, "one", a)).recipientCount).toBe(3);
		// Memberships, the admin's project list, everyone else's grants.
		expect(query).toHaveBeenCalledTimes(3);
	});

	it("delivers nothing to a stale socket when the refresh fails", async () => {
		const stale = memberSocket({ snapshotAt: 0 });
		const fresh = memberSocket();
		let failing = true;
		const hub = makeHub(
			[stale, fresh],
			watchedDb(() => {
				if (failing) throw new Error("D1 unavailable");
			})
		);

		await emit(hub, "during", a);
		failing = false;
		await emit(hub, "after", a);

		expect(stale.received).toEqual(["after"]);
		expect(fresh.received).toEqual(["during", "after"]);
	});

	it("closes only the socket whose attachment cannot be stored", async () => {
		const broken = memberSocket({ snapshotAt: 0 });
		broken.serializeAttachment = () => {
			throw new Error("attachment too large");
		};
		const healthy = memberSocket({ snapshotAt: 0 });
		const hub = makeHub([broken, healthy]);

		await emit(hub, "one", a);

		expect(broken.closedWith).toBe(1011);
		expect(healthy.received).toEqual(["one"]);
	});

	it("withholds events when the push cannot re-read access", async () => {
		const ws = memberSocket();
		const hub = makeHub(
			[ws],
			watchedDb(() => {
				throw new Error("D1 unavailable");
			})
		);

		await removeMember(ownerCtx(hub), memberId);

		expect((await emit(hub, "after", a)).recipientCount).toBe(0);
	});

	it("does not lose a subscribe that arrives during a refresh", async () => {
		const ws = memberSocket({ snapshotAt: 0 });
		const { db, reached, release } = gatedDb();
		const hub = makeHub([ws], db);

		const broadcast = emit(hub, "first", a);
		// Racing the broadcast fails on the assertions, not a timeout, if it never reads.
		await Promise.race([reached, broadcast]);
		const subscribe = hub.webSocketMessage(
			ws as unknown as WebSocket,
			JSON.stringify({ action: "subscribe", projects: [b] })
		);
		await letCompetingTaskRun();
		release();
		await Promise.all([broadcast, subscribe]);

		expect(ws.attachment().filters?.projects).toEqual([b]);
	});

	it("does not let an older read restore access revoked while it was in flight", async () => {
		const ws = memberSocket({ snapshotAt: 0 });
		// Hold the grants read, so the older refresh has the pre-revocation answer in hand.
		const { db, reached, release } = gatedDb(2);
		const hub = makeHub([ws], db);
		const pushed = deferred();
		const ctx = {
			...ownerCtx(hub),
			workspaceHub: namespace((request) => {
				const response = hub.fetch(request);
				pushed.resolve();
				return response;
			}),
		};

		const first = emit(hub, "first", a);
		await Promise.race([reached, first]);
		const removal = removeGroupGrant(ctx, groupA, a);
		await Promise.race([pushed.promise, removal]);
		await letCompetingTaskRun();
		release();
		await Promise.all([first, removal]);

		expect(ws.attachment().visibleProjectIds).toEqual([b]);
		expect((await emit(hub, "after", a)).recipientCount).toBe(0);
	});

	it("does not widen a filter that narrows to nothing", async () => {
		const ws = memberSocket({ filters: { projects: [a] } });
		const hub = makeHub([ws]);

		await removeGroupGrant(ownerCtx(hub), groupA, a);
		await emit(hub, "b", b);

		expect(ws.received).toEqual([]);
	});

	it("gives a subscribe naming only invisible projects nothing", async () => {
		const ws = memberSocket();
		const hub = makeHub([ws]);

		await hub.webSocketMessage(
			ws as unknown as WebSocket,
			JSON.stringify({ action: "subscribe", projects: ["not-visible"] })
		);
		await emit(hub, "a", a);

		expect(ws.received).toEqual([]);
	});

	it("refuses an upgrade from someone removed since the Worker authorised it", async () => {
		await removeMemberRow();

		const response = await makeHub([]).fetch(
			new Request("http://do/api/realtime", {
				headers: {
					Upgrade: "websocket",
					"X-Internal-User-Id": memberId,
					"X-Internal-Workspace-Id": workspaceId,
				},
			})
		);

		expect(response.status).toBe(403);
	});

	it("still removes the member when the hub fails", async () => {
		const ctx = {
			...ownerCtx(makeHub([])),
			workspaceHub: namespace(() => Promise.reject(new Error("hub down"))),
		};

		await expect(removeMember(ctx, memberId)).resolves.toEqual({ ok: true });
	});
});
