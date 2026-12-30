import { env } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	ensureUserProvisioned,
	forgetProvisionedForTests,
	provisionPublicViewer,
	resetProvisioningCacheForTests,
} from "../services/provisioning";
import { seedGroupGrant, seedMember, seedProject, seedUser, seedWorkspace } from "./helpers";

// PROJ-433: provisioning short-circuits on a cached marker, which is module state and
// outlives an individual test. Clear it between cases, or a test asserting on
// provisioning's writes could be reading the previous test's.
beforeEach(resetProvisioningCacheForTests);

// ensureUserProvisioned reads its config from the Env it's handed, so each test builds an
// Env by spreading the test bindings and overriding the provisioning vars. Unique slugs +
// emails per test keep the shared D1 from leaking state across cases.
function envWith(overrides: Partial<Env>): Env {
	return { ...(env as unknown as Env), ...overrides };
}

async function memberRole(workspaceId: string, userId: string) {
	const row = await env.DB.prepare(
		"SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?"
	)
		.bind(workspaceId, userId)
		.first<{ role: string }>();
	return row?.role ?? null;
}

// Simulates a prior removeMember call without going through the HTTP route.
async function tombstoneRemoval(workspaceId: string, userId: string) {
	await env.DB.prepare(
		"INSERT INTO provisioning_removals (workspace_id, user_id, removed_at) VALUES (?, ?, ?)"
	)
		.bind(workspaceId, userId, Math.floor(Date.now() / 1000))
		.run();
}

describe("login provisioning", () => {
	it("first admin login creates the default workspace and makes them owner", async () => {
		const slug = "prov-admin-create";
		const admin = await seedUser("admin-create@example.com");

		await ensureUserProvisioned(
			envWith({
				ADMIN_EMAILS: "admin-create@example.com",
				DEFAULT_WORKSPACE_SLUG: slug,
				AUTO_JOIN_ROLE: "viewer",
			}),
			admin
		);

		const ws = await env.DB.prepare("SELECT id FROM workspaces WHERE slug = ?")
			.bind(slug)
			.first<{ id: string }>();
		expect(ws).not.toBeNull();
		expect(await memberRole(ws!.id, admin.id)).toBe("owner");
	});

	it("non-admin auto-joins an existing workspace as viewer", async () => {
		const slug = "prov-viewer";
		const ws = await seedWorkspace(slug);
		const user = await seedUser("viewer-join@example.com");

		await ensureUserProvisioned(
			envWith({
				ADMIN_EMAILS: "someone-else@example.com",
				DEFAULT_WORKSPACE_SLUG: slug,
				AUTO_JOIN_ROLE: "viewer",
			}),
			user
		);

		expect(await memberRole(ws.id, user.id)).toBe("viewer");
	});

	it("non-admin logging in before any workspace exists gets nothing (no workspace, no membership)", async () => {
		const slug = "prov-not-yet";
		const user = await seedUser("early-bird@example.com");

		await ensureUserProvisioned(
			envWith({
				ADMIN_EMAILS: "boss@example.com",
				DEFAULT_WORKSPACE_SLUG: slug,
				AUTO_JOIN_ROLE: "viewer",
			}),
			user
		);

		const ws = await env.DB.prepare("SELECT id FROM workspaces WHERE slug = ?").bind(slug).first();
		expect(ws).toBeNull();
	});

	it("AUTO_JOIN_ROLE=none leaves non-admins without a membership (invite-only)", async () => {
		const slug = "prov-invite-only";
		const ws = await seedWorkspace(slug);
		const user = await seedUser("no-autojoin@example.com");

		await ensureUserProvisioned(
			envWith({
				ADMIN_EMAILS: "boss@example.com",
				DEFAULT_WORKSPACE_SLUG: slug,
				AUTO_JOIN_ROLE: "none",
			}),
			user
		);

		expect(await memberRole(ws.id, user.id)).toBeNull();
	});

	it("PROJ-193: defaults to invite-only (no auto-join) when AUTO_JOIN_ROLE is unset", async () => {
		const slug = "prov-default-invite-only";
		const ws = await seedWorkspace(slug);
		const user = await seedUser("unset-autojoin@example.com");

		await ensureUserProvisioned(
			envWith({
				ADMIN_EMAILS: "boss@example.com",
				DEFAULT_WORKSPACE_SLUG: slug,
				AUTO_JOIN_ROLE: undefined,
			}),
			user
		);

		expect(await memberRole(ws.id, user.id)).toBeNull();
	});

	it("promotes an existing lower-role member to owner when they are now an admin", async () => {
		const slug = "prov-promote";
		const ws = await seedWorkspace(slug);
		const user = await seedUser("promote-me@example.com");
		await seedMember(ws.id, user.id, "viewer");

		await ensureUserProvisioned(
			envWith({
				ADMIN_EMAILS: "promote-me@example.com",
				DEFAULT_WORKSPACE_SLUG: slug,
				AUTO_JOIN_ROLE: "viewer",
			}),
			user
		);

		expect(await memberRole(ws.id, user.id)).toBe("owner");
	});

	it("confines a non-admin to the workspace mapped to their email domain (not the default)", async () => {
		const mappedWs = await seedWorkspace("prov-mapped");
		const defaultWs = await seedWorkspace("prov-default-1");
		const user = await seedUser("colleague@example.com");

		await ensureUserProvisioned(
			envWith({
				ADMIN_EMAILS: "boss@example.com",
				DEFAULT_WORKSPACE_SLUG: "prov-default-1",
				AUTO_JOIN_ROLE: "viewer",
				WORKSPACE_DOMAIN_MAP: '{"example.com":{"slug":"prov-mapped","role":"member"}}',
			}),
			user
		);

		expect(await memberRole(mappedWs.id, user.id)).toBe("member");
		// Confinement: they must NOT have been auto-joined to the default workspace.
		expect(await memberRole(defaultWs.id, user.id)).toBeNull();
	});

	it("an admin in a mapped domain owns default + mapped workspace (ADMIN_EMAILS beats confinement)", async () => {
		const mappedWs = await seedWorkspace("prov-mapped-2");
		const defaultWs = await seedWorkspace("prov-default-2");
		const admin = await seedUser("tajd@example.com");

		await ensureUserProvisioned(
			envWith({
				ADMIN_EMAILS: "tajd@example.com",
				DEFAULT_WORKSPACE_SLUG: "prov-default-2",
				AUTO_JOIN_ROLE: "viewer",
				WORKSPACE_DOMAIN_MAP: '{"example.com":{"slug":"prov-mapped-2","role":"member"}}',
			}),
			admin
		);

		// The domain rule never confines an admin; admins own every workspace, mapped or not.
		expect(await memberRole(defaultWs.id, admin.id)).toBe("owner");
		expect(await memberRole(mappedWs.id, admin.id)).toBe("owner");
	});

	it("an admin is made owner of every existing workspace on login, not just the default", async () => {
		const defaultWs = await seedWorkspace("prov-own-all-default");
		const wsA = await seedWorkspace("prov-own-all-a");
		const wsB = await seedWorkspace("prov-own-all-b");
		const admin = await seedUser("owns-everything@example.com");
		// Pre-existing low role in one of them must be promoted to owner, not left as-is.
		await seedMember(wsA.id, admin.id, "viewer");

		await ensureUserProvisioned(
			envWith({
				ADMIN_EMAILS: "owns-everything@example.com",
				DEFAULT_WORKSPACE_SLUG: "prov-own-all-default",
				AUTO_JOIN_ROLE: "viewer",
			}),
			admin
		);

		expect(await memberRole(defaultWs.id, admin.id)).toBe("owner");
		expect(await memberRole(wsA.id, admin.id)).toBe("owner");
		expect(await memberRole(wsB.id, admin.id)).toBe("owner");
	});

	it("matches ADMIN_EMAILS case-insensitively", async () => {
		const slug = "prov-case";
		const user = await seedUser("mixed-case@example.com");

		await ensureUserProvisioned(
			envWith({
				ADMIN_EMAILS: "Mixed-Case@Example.com",
				DEFAULT_WORKSPACE_SLUG: slug,
				AUTO_JOIN_ROLE: "viewer",
			}),
			user
		);

		const ws = await env.DB.prepare("SELECT id FROM workspaces WHERE slug = ?")
			.bind(slug)
			.first<{ id: string }>();
		expect(ws).not.toBeNull();
		expect(await memberRole(ws!.id, user.id)).toBe("owner");
	});
});

describe("PROJ-1201: automatic joining never grants owner or admin", () => {
	async function join(slug: string, email: string, config: Partial<Env>) {
		const ws = await seedWorkspace(slug);
		const user = await seedUser(email);
		await ensureUserProvisioned(
			envWith({ ADMIN_EMAILS: "boss@example.com", DEFAULT_WORKSPACE_SLUG: slug, ...config }),
			user
		);
		return memberRole(ws.id, user.id);
	}

	const viaDomain = (slug: string, role: string) => ({
		WORKSPACE_DOMAIN_MAP: JSON.stringify({ "example.com": { slug, role } }),
	});

	it.each([
		["owner", "viewer"],
		["admin", "viewer"],
		["member", "member"],
		["viewer", "viewer"],
	])("AUTO_JOIN_ROLE=%s joins as %s", async (configured, granted) => {
		const role = await join(`prov-1201-auto-${configured}`, `auto-${configured}@example.com`, {
			AUTO_JOIN_ROLE: configured,
		});
		expect(role).toBe(granted);
	});

	it.each([
		["owner", "viewer"],
		[" Admin ", "viewer"],
		["member", "member"],
		["viewer", "viewer"],
	])("a domain mapping with role %j joins as %s", async (configured, granted) => {
		const name = configured.trim().toLowerCase();
		const slug = `prov-1201-domain-${name}`;
		const role = await join(slug, `domain-${name}@example.com`, viaDomain(slug, configured));
		expect(role).toBe(granted);
	});

	// PROJ-1274: a typo must close the instance, not open it.
	it.each(["non", "veiwer", "off", ""])("AUTO_JOIN_ROLE=%j joins nothing", async (configured) => {
		const name = configured || "empty";
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const role = await join(`prov-1274-${name}`, `${name}@example.org`, {
				AUTO_JOIN_ROLE: configured,
			});
			expect(role).toBeNull();
		} finally {
			errors.mockRestore();
		}
	});

	it("logs an unknown AUTO_JOIN_ROLE once, with the value, and nothing for a blank one", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			await join("prov-1274-log-blank", "log-blank@example.org", { AUTO_JOIN_ROLE: "  " });
			expect(errors).not.toHaveBeenCalled();
			for (const n of [1, 2]) {
				await join(`prov-1274-log-${n}`, `log-typo-${n}@example.org`, { AUTO_JOIN_ROLE: "non" });
			}
			expect(errors.mock.calls).toHaveLength(1);
			expect(errors.mock.calls[0][0]).toContain('AUTO_JOIN_ROLE is "non"');
		} finally {
			errors.mockRestore();
		}
	});

	it("logs each refused setting once, naming it", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			for (const n of [1, 2]) {
				await join(`prov-1201-log-auto-${n}`, `log-auto-${n}@example.org`, {
					AUTO_JOIN_ROLE: "owner",
				});
				const slug = `prov-1201-log-domain-${n}`;
				await join(slug, `log-domain-${n}@example.com`, viaDomain(slug, "admin"));
			}
			expect(errors.mock.calls.map(([message]) => String(message).split(" ")[1])).toEqual([
				"AUTO_JOIN_ROLE",
				"WORKSPACE_DOMAIN_MAP",
			]);
		} finally {
			errors.mockRestore();
		}
	});
});

// PROJ-436: removeMember tombstones the removal (provisioning_removals); provisioning must
// respect it across all three re-add paths, without affecting workspaces the user wasn't
// removed from.
describe("PROJ-436: removal tombstone", () => {
	it("a tombstoned admin is not re-owned of that workspace, but still owns others", async () => {
		const removedFrom = await seedWorkspace("prov-436-admin-removed");
		const stillOwns = await seedWorkspace("prov-436-admin-other");
		const admin = await seedUser("removed-admin@example.com");
		await tombstoneRemoval(removedFrom.id, admin.id);

		await ensureUserProvisioned(
			envWith({
				ADMIN_EMAILS: "removed-admin@example.com",
				DEFAULT_WORKSPACE_SLUG: "prov-436-admin-default-unused",
				AUTO_JOIN_ROLE: "viewer",
			}),
			admin
		);

		expect(await memberRole(removedFrom.id, admin.id)).toBeNull();
		expect(await memberRole(stillOwns.id, admin.id)).toBe("owner");
	});

	it("a tombstoned user is not auto-rejoined to the default workspace", async () => {
		const slug = "prov-436-autojoin-removed";
		const ws = await seedWorkspace(slug);
		const user = await seedUser("removed-viewer@example.com");
		await tombstoneRemoval(ws.id, user.id);

		await ensureUserProvisioned(
			envWith({
				ADMIN_EMAILS: "boss@example.com",
				DEFAULT_WORKSPACE_SLUG: slug,
				AUTO_JOIN_ROLE: "viewer",
			}),
			user
		);

		expect(await memberRole(ws.id, user.id)).toBeNull();
	});

	it("a tombstoned user is not re-mapped into their domain's workspace", async () => {
		const mappedWs = await seedWorkspace("prov-436-domain-removed");
		const user = await seedUser("removed-colleague@example.com");
		await tombstoneRemoval(mappedWs.id, user.id);

		await ensureUserProvisioned(
			envWith({
				ADMIN_EMAILS: "boss@example.com",
				DEFAULT_WORKSPACE_SLUG: "prov-436-domain-default-unused",
				AUTO_JOIN_ROLE: "viewer",
				WORKSPACE_DOMAIN_MAP: '{"example.com":{"slug":"prov-436-domain-removed","role":"member"}}',
			}),
			user
		);

		expect(await memberRole(mappedWs.id, user.id)).toBeNull();
	});
});

// PROJ-433: provisioning used to run in full on every authenticated request. It now runs
// once per user per TTL. There's no query counter to assert against here, so these prove
// the short-circuit the way it's actually observable: delete what provisioning wrote, call
// again, and see whether it comes back.
describe("PROJ-433: provisioning runs once per user, not per request", () => {
	async function dropMembership(workspaceId: string, userId: string) {
		await env.DB.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
			.bind(workspaceId, userId)
			.run();
	}

	it("does not re-run for a user it has already provisioned", async () => {
		const slug = "prov-cache-hit";
		const ws = await seedWorkspace(slug);
		const user = await seedUser("cache-hit@example.com");
		const config = envWith({
			ADMIN_EMAILS: "",
			DEFAULT_WORKSPACE_SLUG: slug,
			AUTO_JOIN_ROLE: "viewer",
		});

		await ensureUserProvisioned(config, user);
		expect(await memberRole(ws.id, user.id)).toBe("viewer");

		await dropMembership(ws.id, user.id);
		await ensureUserProvisioned(config, user);

		// Still gone: the second call short-circuited instead of re-writing the membership.
		expect(await memberRole(ws.id, user.id)).toBeNull();
	});

	it("re-runs once the marker is gone", async () => {
		const slug = "prov-cache-expiry";
		const ws = await seedWorkspace(slug);
		const user = await seedUser("cache-expiry@example.com");
		const config = envWith({
			ADMIN_EMAILS: "",
			DEFAULT_WORKSPACE_SLUG: slug,
			AUTO_JOIN_ROLE: "viewer",
		});

		await ensureUserProvisioned(config, user);
		await dropMembership(ws.id, user.id);

		await forgetProvisionedForTests(config, user.id);
		await ensureUserProvisioned(config, user);

		expect(await memberRole(ws.id, user.id)).toBe("viewer");
	});

	it("re-runs safely when the provisioned-marker read fails, instead of throwing", async () => {
		const slug = "prov-kv-read-fail";
		const ws = await seedWorkspace(slug);
		const user = await seedUser("kv-read-fail@example.com");
		const config = envWith({
			ADMIN_EMAILS: "",
			DEFAULT_WORKSPACE_SLUG: slug,
			AUTO_JOIN_ROLE: "viewer",
		});

		await ensureUserProvisioned(config, user);
		await dropMembership(ws.id, user.id);
		await resetProvisioningCacheForTests();

		vi.spyOn(env.KV, "get").mockRejectedValueOnce(new Error("KV read failed"));
		try {
			await ensureUserProvisioned(config, user);
		} finally {
			vi.restoreAllMocks();
		}

		expect(await memberRole(ws.id, user.id)).toBe("viewer");
	});

	// yet — that user would then stay unprovisioned for the whole TTL after bootstrap.
	it("does not cache a run that bailed waiting for the default workspace", async () => {
		const slug = "prov-cache-early-bird";
		const user = await seedUser("cache-early-bird@example.com");
		const config = envWith({
			ADMIN_EMAILS: "",
			DEFAULT_WORKSPACE_SLUG: slug,
			AUTO_JOIN_ROLE: "viewer",
		});

		await ensureUserProvisioned(config, user);

		const ws = await seedWorkspace(slug);
		await ensureUserProvisioned(config, user);

		expect(await memberRole(ws.id, user.id)).toBe("viewer");
	});

	it("caches the public viewer too", async () => {
		const slug = "prov-cache-public";
		const ws = await seedWorkspace(slug);
		const user = await seedUser("cache-public@projektor.local");
		const config = envWith({ DEFAULT_WORKSPACE_SLUG: slug });

		await provisionPublicViewer(config, user);
		await dropMembership(ws.id, user.id);
		await provisionPublicViewer(config, user);

		expect(await memberRole(ws.id, user.id)).toBeNull();
	});
});

// PROJ-432/433: the point of this work was round trips, so count them. A Proxy over the
// D1 binding records every statement the code under test issues.
function countingDb(db: D1Database) {
	const counts = { prepare: 0, batch: 0 };
	const proxy = new Proxy(db, {
		get(target, prop, receiver) {
			if (prop === "prepare") {
				counts.prepare++;
			} else if (prop === "batch") {
				counts.batch++;
			}
			const value = Reflect.get(target, prop, receiver);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	return { counts, proxy };
}

describe("PROJ-433: provisioning query count", () => {
	it("costs two queries for an already-owning admin, regardless of workspace count", async () => {
		const admin = await seedUser("count-admin@example.com");
		const slug = "prov-count-default";
		for (const s of [slug, "prov-count-a", "prov-count-b", "prov-count-c"]) {
			await seedWorkspace(s);
		}
		const config = envWith({
			ADMIN_EMAILS: "count-admin@example.com",
			DEFAULT_WORKSPACE_SLUG: slug,
		});

		// An admin owns *every* workspace, and this suite's D1 is shared, so the first run
		// legitimately writes a membership for each one. Measure the steady state after that:
		// same admin, same workspaces, nothing left to do.
		await ensureUserProvisioned(config, admin);
		await forgetProvisionedForTests(config, admin.id);

		const { counts, proxy } = countingDb(env.DB);
		await ensureUserProvisioned(envWith({ ...config, DB: proxy }), admin);

		// The administrator lookup, then one joined read of every workspace plus this admin's
		// role in each. Previously it was a membership SELECT per workspace — dozens here.
		expect(counts.prepare).toBe(2);
	});

	it("costs nothing at all once the user is cached", async () => {
		const admin = await seedUser("count-admin-warm@example.com");
		const ws = await seedWorkspace("prov-count-warm");
		await seedMember(ws.id, admin.id, "owner");
		const config = envWith({
			ADMIN_EMAILS: "count-admin-warm@example.com",
			DEFAULT_WORKSPACE_SLUG: "prov-count-warm",
		});

		await ensureUserProvisioned(config, admin);

		const { counts, proxy } = countingDb(env.DB);
		await ensureUserProvisioned(envWith({ ...config, DB: proxy }), admin);

		expect(counts.prepare).toBe(0);
	});
});

// PROJ-373: the anonymous public-viewer's workspace membership, provisioned by
// middleware/auth.ts's PUBLIC_READ_ONLY path. HTTP-level behavior (auth fallback
// order, 401 when off) is covered in auth.test.ts.
describe("public viewer provisioning (PROJ-373)", () => {
	it("joins the default workspace as viewer", async () => {
		const slug = "prov-public-viewer";
		const ws = await seedWorkspace(slug);
		const user = await seedUser("public-viewer@projektor.local");

		await provisionPublicViewer(envWith({ DEFAULT_WORKSPACE_SLUG: slug }), user);

		expect(await memberRole(ws.id, user.id)).toBe("viewer");
	});

	it("is a no-op until the default workspace is bootstrapped", async () => {
		const user = await seedUser("public-viewer-early@projektor.local");

		await provisionPublicViewer(
			envWith({ DEFAULT_WORKSPACE_SLUG: "prov-public-viewer-not-yet" }),
			user
		);

		const ws = await env.DB.prepare("SELECT id FROM workspaces WHERE slug = ?")
			.bind("prov-public-viewer-not-yet")
			.first();
		expect(ws).toBeNull();
	});

	it("never promotes an existing membership above viewer (idempotent, not privilege-escalating)", async () => {
		const slug = "prov-public-viewer-existing-owner";
		const ws = await seedWorkspace(slug);
		const user = await seedUser("public-viewer-owner@projektor.local");
		await seedMember(ws.id, user.id, "owner");

		await provisionPublicViewer(envWith({ DEFAULT_WORKSPACE_SLUG: slug }), user);

		expect(await memberRole(ws.id, user.id)).toBe("owner");
	});
});

describe("PROJ-1233: joining clears group rows and direct grants left by an earlier removal", () => {
	async function setup(name: string, member: "new" | "existing") {
		const slug = `prov-rows-${member}-${name}`;
		const ws = await seedWorkspace(slug);
		const user = await seedUser(`${member}@${name}.example`);
		const project = await seedProject(ws.id);
		await seedGroupGrant(ws.id, user.id, project.id);
		await env.DB.prepare(
			"INSERT INTO project_access_grants (project_id, user_id, role) VALUES (?, ?, 'member')"
		)
			.bind(project.id, user.id)
			.run();
		const rows = async () =>
			(
				await env.DB.prepare(
					"SELECT COUNT(*) AS n FROM user_group_members m JOIN user_groups g ON g.id = m.group_id WHERE g.workspace_id = ? AND m.user_id = ? AND g.name != 'Public viewers'"
				)
					.bind(ws.id, user.id)
					.first<{ n: number }>()
			)?.n;
		const grants = async () =>
			(
				await env.DB.prepare(
					"SELECT COUNT(*) AS n FROM project_access_grants WHERE user_id = ? AND project_id IN (SELECT id FROM projects WHERE workspace_id = ?)"
				)
					.bind(user.id, ws.id)
					.first<{ n: number }>()
			)?.n;
		return { slug, ws, user, rows, grants };
	}

	const paths = [
		[
			"auto-join",
			(slug: string) => ({ DEFAULT_WORKSPACE_SLUG: slug, AUTO_JOIN_ROLE: "viewer" }),
			ensureUserProvisioned,
		],
		[
			"domain-map",
			(slug: string) => ({
				WORKSPACE_DOMAIN_MAP: JSON.stringify({ "domain-map.example": { slug } }),
			}),
			ensureUserProvisioned,
		],
		[
			"admin",
			(slug: string) => ({
				DEFAULT_WORKSPACE_SLUG: slug,
				ADMIN_EMAILS: "new@admin.example,existing@admin.example",
			}),
			ensureUserProvisioned,
		],
		["public-viewer", (slug: string) => ({ DEFAULT_WORKSPACE_SLUG: slug }), provisionPublicViewer],
	] as const;

	it.each(paths)("%s", async (name, config, provision) => {
		const s = await setup(name, "new");
		await provision(envWith(config(s.slug)), s.user);
		expect(await memberRole(s.ws.id, s.user.id)).not.toBeNull();
		expect(await s.rows()).toBe(0);
		expect(await s.grants()).toBe(0);
	});

	it.each(paths)(
		"%s leaves an existing member's groups and direct grants alone",
		async (name, config, provision) => {
			const s = await setup(name, "existing");
			await seedMember(s.ws.id, s.user.id, "member");
			const sql: string[] = [];
			const db = new Proxy(env.DB, {
				get(target, key) {
					if (key === "prepare") {
						return (query: string) => {
							sql.push(query);
							return target.prepare(query);
						};
					}
					const value = Reflect.get(target, key);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
			await provision(envWith({ ...config(s.slug), DB: db }), s.user);
			expect(await s.rows()).toBe(1);
			expect(await s.grants()).toBe(1);
			// The admin path promotes this member, and public-viewer keeps its own group up to date.
			if (name === "auto-join" || name === "domain-map") {
				expect(sql.filter((q) => /^\s*(insert|update|delete)/i.test(q))).toEqual([]);
			}
		}
	);
});
