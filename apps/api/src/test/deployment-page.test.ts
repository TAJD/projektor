// PROJ-1276 step 2: administrators are managed in the app and take ownership deliberately.
import { env, SELF } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { beforeEach, describe, expect, it } from "vitest";
import { addAdministrator, removeAdministrator, takeOwnership } from "../services/deployment";
import { ConflictError, ForbiddenError } from "../services/errors";
import { ensureUserProvisioned, resetProvisioningCacheForTests } from "../services/provisioning";
import { seedMember, seedProject, seedUser, seedUserToken, seedWorkspace } from "./helpers";

const HOST = "http://localhost";
const email = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@example.com`;
const slugged = () => `dp-${crypto.randomUUID().slice(0, 8)}`;

type User = { id: string; email: string };

beforeEach(async () => {
	resetProvisioningCacheForTests();
	await env.DB.batch([
		env.DB.prepare("DELETE FROM deployment_activity"),
		env.DB.prepare("DELETE FROM workspaces"),
	]);
});

async function makeAdmin(user: User) {
	await env.DB.prepare("INSERT INTO deployment_admins (email, added_at) VALUES (?, unixepoch())")
		.bind(user.email)
		.run();
}

async function admin(name = "admin", { signedIn = true } = {}) {
	const user = await seedUser(email(name));
	await makeAdmin(user);
	if (signedIn) {
		await env.DB.prepare("UPDATE users SET last_sign_in_at = unixepoch() WHERE id = ?")
			.bind(user.id)
			.run();
	}
	return user;
}

async function call(as: User, method: string, path: string, body?: unknown) {
	env.DEV_USER_EMAIL = as.email;
	try {
		return await SELF.fetch(`${HOST}/auth/admin${path}`, {
			method,
			headers: { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	} finally {
		env.DEV_USER_EMAIL = "";
	}
}

const add = (as: User, address: string) => call(as, "POST", "/administrators", { email: address });
const remove = (as: User, address: string) =>
	call(as, "DELETE", `/administrators/${encodeURIComponent(address)}`);
const take = (as: User, workspaceId: string) =>
	call(as, "POST", `/workspaces/${workspaceId}/ownership`);

interface Overview {
	administrators: Array<{
		email: string;
		addedBy: string | null;
		signedIn: boolean;
		isYou: boolean;
	}>;
	workspaces: Array<{ id: string; slug: string; owners: string[]; yourRole: string | null }>;
}

const overview = async (as: User) =>
	(await (await call(as, "GET", "/deployment")).json()) as Overview;

async function record(as: User, query = "") {
	const res = await call(as, "GET", `/deployment/activity${query}`);
	return (await res.json()) as {
		items: Array<{
			actorEmail: string;
			action: string;
			targetEmail: string | null;
			workspaceSlug: string | null;
		}>;
		nextCursor: number | null;
	};
}

async function listed() {
	const { results } = await env.DB.prepare("SELECT email FROM deployment_admins").all<{
		email: string;
	}>();
	return results.map((r) => r.email).sort();
}

async function roleIn(workspaceId: string, userId: string) {
	const row = await env.DB.prepare(
		"SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?"
	)
		.bind(workspaceId, userId)
		.first<{ role: string }>();
	return row?.role ?? null;
}

async function count(sql: string, ...params: string[]) {
	const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${sql}`)
		.bind(...params)
		.first<{ n: number }>();
	return row?.n ?? 0;
}

const ROUTES: Array<[string, string, unknown?]> = [
	["GET", "/deployment"],
	["GET", "/deployment/activity"],
	["POST", "/administrators", { email: "new@example.com" }],
	["DELETE", "/administrators/other%40example.com"],
	["POST", "/workspaces/WORKSPACE/ownership"],
];

describe.each(ROUTES)("%s %s", (method, path, body) => {
	const at = (id: string) => path.replace("WORKSPACE", id);

	it("is refused to a workspace owner who is not an administrator", async () => {
		await admin();
		await makeAdmin({ id: "", email: "other@example.com" });
		const workspace = await seedWorkspace(slugged());
		const owner = await seedUser(email("owner"));
		await seedMember(workspace.id, owner.id, "owner");
		const other = await seedWorkspace(slugged());

		const res = await call(owner, method, at(other.id), body);

		expect(res.status).toBe(403);
		expect(await listed()).toContain("other@example.com");
		expect(await listed()).not.toContain("new@example.com");
		expect(await roleIn(other.id, owner.id)).toBeNull();
		expect(await count("deployment_activity")).toBe(0);
	});

	it("is refused to an administrator's API token", async () => {
		const user = await admin();
		await makeAdmin({ id: "", email: "other@example.com" });
		const workspace = await seedWorkspace(slugged());
		const token = await seedUserToken(user.id, { scopes: ["read", "write"] });

		const res = await SELF.fetch(`${HOST}/auth/admin${at(workspace.id)}`, {
			method,
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		});

		expect(res.status).toBe(403);
		expect(await count("deployment_activity")).toBe(0);
	});
});

describe("requests made by another site", () => {
	const post = async (as: User, address: string, headers: Record<string, string>) => {
		env.DEV_USER_EMAIL = as.email;
		try {
			return await SELF.fetch(`${HOST}/auth/admin/administrators`, {
				method: "POST",
				// What a plain HTML form can send without a preflight.
				headers: { "Content-Type": "text/plain", ...headers },
				body: JSON.stringify({ email: address }),
			});
		} finally {
			env.DEV_USER_EMAIL = "";
		}
	};

	it.each([
		["a cross-site page", { "Sec-Fetch-Site": "cross-site" }],
		["a sibling subdomain", { "Sec-Fetch-Site": "same-site" }],
		["another origin, from a browser without fetch metadata", { Origin: "https://example.org" }],
		["an opaque origin", { Origin: "null" }],
	])("are refused from %s", async (_, headers: Record<string, string>) => {
		const me = await admin("me");
		const target = email("forged");

		const res = await post(me, target, headers);

		expect(res.status).toBe(403);
		expect(await listed()).not.toContain(target);
	});

	it.each([
		["the app itself", { "Sec-Fetch-Site": "same-origin", Origin: HOST }],
		["the same origin without fetch metadata", { Origin: HOST }],
		[
			"an origin listed in CORS_ALLOWED_ORIGINS",
			{ "Sec-Fetch-Site": "cross-site", Origin: "https://app.example.net" },
		],
	])("are allowed from %s", async (_, headers: Record<string, string>) => {
		env.CORS_ALLOWED_ORIGINS = "https://app.example.net";
		const me = await admin("me");
		const target = email("mine");

		const res = await post(me, target, headers);
		env.CORS_ALLOWED_ORIGINS = undefined;

		expect(res.status).toBe(200);
		expect(await listed()).toContain(target);
	});
});

describe("the overview", () => {
	it("lists administrators and whether each has signed in, and every workspace", async () => {
		const me = await admin("me");
		const invited = await admin("invited", { signedIn: false });
		const owned = await seedWorkspace(slugged());
		const owner = await seedUser(email("owner"));
		await seedMember(owned.id, owner.id, "owner");
		await seedMember(owned.id, me.id, "viewer");
		const orphan = await seedWorkspace(slugged());

		const { administrators, workspaces } = await overview(me);

		expect(administrators.find((a) => a.email === me.email)).toMatchObject({
			signedIn: true,
			isYou: true,
			addedBy: null,
		});
		expect(administrators.find((a) => a.email === invited.email)).toMatchObject({
			signedIn: false,
			isYou: false,
		});
		expect(workspaces.find((w) => w.id === owned.id)).toMatchObject({
			owners: [owner.email],
			yourRole: "viewer",
		});
		expect(workspaces.find((w) => w.id === orphan.id)).toMatchObject({
			owners: [],
			yourRole: null,
		});
	});
});

describe("adding an administrator", () => {
	it("stores the address in lower case, records it once, and gives the powers", async () => {
		const me = await admin();
		const address = email("New");

		expect((await add(me, ` ${address.toUpperCase()} `)).status).toBe(200);
		expect((await add(me, address)).status).toBe(200);

		expect(await listed()).toContain(address.toLowerCase());
		expect((await record(me)).items).toEqual([
			expect.objectContaining({
				action: "admin_added",
				actorEmail: me.email,
				targetEmail: address.toLowerCase(),
			}),
		]);
		const added = (await overview(me)).administrators.find(
			(a) => a.email === address.toLowerCase()
		);
		expect(added?.addedBy).toBe(me.email);
		const theirs = await seedUser(address.toLowerCase());
		expect((await call(theirs, "GET", "/deployment")).status).toBe(200);
	});

	it("refuses something that is not an address", async () => {
		const me = await admin();
		expect((await add(me, "nobody")).status).toBe(400);
		expect(await listed()).toEqual([me.email]);
	});
});

describe("removing an administrator", () => {
	it("takes the powers on their next request, in any capitals, and records it", async () => {
		const me = await admin("me");
		const them = await admin("them");
		expect((await call(them, "GET", "/deployment")).status).toBe(200);

		expect((await remove(me, them.email.toUpperCase())).status).toBe(200);

		expect((await call(them, "GET", "/deployment")).status).toBe(403);
		expect((await record(me)).items).toEqual([
			expect.objectContaining({ action: "admin_removed", targetEmail: them.email }),
		]);
	});

	it("records nothing for someone who is not listed", async () => {
		const me = await admin();
		expect((await remove(me, email("nobody"))).status).toBe(200);
		expect(await count("deployment_activity")).toBe(0);
	});

	it("refuses to remove the last one", async () => {
		const me = await admin();
		const res = await remove(me, me.email);
		expect(res.status).toBe(409);
		expect(await listed()).toEqual([me.email]);
		expect(await count("deployment_activity")).toBe(0);
	});

	// Called directly: the dev sign-in names one person at a time, so requests can't overlap.
	const removeNow = (as: User, address: string) =>
		removeAdministrator({ db: env.DB, env, userId: as.id, email: as.email }, address);

	it("leaves one when two remove each other at once", async () => {
		const one = await admin("one");
		const two = await admin("two");

		const results = await Promise.allSettled([
			removeNow(one, two.email),
			removeNow(two, one.email),
		]);

		const refused = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
		expect(refused).toEqual([expect.any(ForbiddenError)]);
		expect(await listed()).toHaveLength(1);
		expect(await count("deployment_activity")).toBe(1);
	});

	it("leaves one when two remove themselves at once", async () => {
		const one = await admin("one");
		const two = await admin("two");

		const results = await Promise.allSettled([
			removeNow(one, one.email),
			removeNow(two, two.email),
		]);

		const refused = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
		expect(refused).toEqual([expect.any(ConflictError)]);
		expect(await listed()).toHaveLength(1);
		expect(await count("deployment_activity")).toBe(1);
	});

	it("does not let you leave only people who have never signed in", async () => {
		const me = await admin("me");
		const invited = await admin("invited", { signedIn: false });
		await makeAdmin({ id: "", email: email("unknown") });

		const res = await remove(me, me.email);

		expect(res.status).toBe(409);
		expect(await listed()).toContain(me.email);

		await env.DB.prepare("UPDATE users SET last_sign_in_at = unixepoch() WHERE id = ?")
			.bind(invited.id)
			.run();
		expect((await remove(me, me.email)).status).toBe(200);
		expect(await listed()).not.toContain(me.email);
	});

	it("leaves their workspace roles alone", async () => {
		const me = await admin("me");
		const them = await admin("them");
		const workspace = await seedWorkspace(slugged());
		await seedMember(workspace.id, them.id, "owner");

		await remove(me, them.email);

		expect(await roleIn(workspace.id, them.id)).toBe("owner");
	});
});

/** A group membership and a project grant, as an earlier membership would leave behind. */
async function leftovers(workspaceId: string, userId: string) {
	const project = await seedProject(workspaceId, `P${crypto.randomUUID().slice(0, 6)}`);
	const groupId = crypto.randomUUID();
	await env.DB.batch([
		env.DB.prepare(
			"INSERT INTO user_groups (id, workspace_id, name, created_at) VALUES (?, ?, ?, unixepoch())"
		).bind(groupId, workspaceId, groupId),
		env.DB.prepare(
			"INSERT INTO user_group_members (group_id, user_id, added_by, added_at) VALUES (?, ?, ?, unixepoch())"
		).bind(groupId, userId, userId),
		env.DB.prepare(
			"INSERT INTO project_access_grants (project_id, user_id, role) VALUES (?, ?, 'member')"
		).bind(project.id, userId),
	]);
	return async () => ({
		groups: await count("user_group_members WHERE user_id = ?", userId),
		grants: await count("project_access_grants WHERE user_id = ?", userId),
	});
}

async function audit(workspaceId: string) {
	const { results } = await env.DB.prepare(
		`SELECT action, json_extract(diff, '$.reason') AS reason FROM activity
		 WHERE workspace_id = ? AND entity_type = 'member'`
	)
		.bind(workspaceId)
		.all<{ action: string; reason: string }>();
	return results;
}

describe("taking ownership", () => {
	it("makes a new person the owner without old access, and records it in both places", async () => {
		const me = await admin();
		const workspace = await seedWorkspace(slugged());
		const left = await leftovers(workspace.id, me.id);
		await env.DB.prepare(
			"INSERT INTO provisioning_removals (workspace_id, user_id, removed_at) VALUES (?, ?, unixepoch())"
		)
			.bind(workspace.id, me.id)
			.run();

		expect((await take(me, workspace.id)).status).toBe(200);

		expect(await roleIn(workspace.id, me.id)).toBe("owner");
		expect(await left()).toEqual({ groups: 0, grants: 0 });
		expect(await count("provisioning_removals WHERE user_id = ?", me.id)).toBe(0);
		expect(await audit(workspace.id)).toEqual([{ action: "created", reason: "ownership_taken" }]);
		expect((await record(me)).items).toEqual([
			expect.objectContaining({
				action: "ownership_taken",
				actorEmail: me.email,
				workspaceSlug: workspace.slug,
			}),
		]);
	});

	it("only raises a current member's role, keeping their groups and grants", async () => {
		const me = await admin();
		const workspace = await seedWorkspace(slugged());
		await seedMember(workspace.id, me.id, "viewer");
		const left = await leftovers(workspace.id, me.id);

		await take(me, workspace.id);

		expect(await roleIn(workspace.id, me.id)).toBe("owner");
		expect(await left()).toEqual({ groups: 1, grants: 1 });
		expect(await audit(workspace.id)).toEqual([{ action: "updated", reason: "ownership_taken" }]);
	});

	it("changes and records nothing for someone who is already owner", async () => {
		const me = await admin();
		const workspace = await seedWorkspace(slugged());

		await take(me, workspace.id);
		expect((await take(me, workspace.id)).status).toBe(200);

		expect(await audit(workspace.id)).toHaveLength(1);
		expect(await count("deployment_activity")).toBe(1);
	});

	it("answers an unknown workspace as not found", async () => {
		const me = await admin();
		expect((await take(me, crypto.randomUUID())).status).toBe(404);
		expect(await count("deployment_activity")).toBe(0);
	});
});

// The administrator is removed after the permission check and before the change runs.
function removedMidway(as: User) {
	const db = new Proxy(env.DB, {
		get(target, key) {
			if (key === "batch") {
				return async (statements: D1PreparedStatement[]) => {
					await target
						.prepare("DELETE FROM deployment_admins WHERE email = ?")
						.bind(as.email)
						.run();
					return target.batch(statements);
				};
			}
			const value = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	return { db, env, userId: as.id, email: as.email };
}

describe("a change by someone who has just been removed", () => {
	it("does not add an administrator", async () => {
		const me = await admin("me");
		const other = await admin("other");

		await expect(addAdministrator(removedMidway(me), { email: email("new") })).rejects.toThrow(
			ForbiddenError
		);

		expect(await listed()).toEqual([other.email]);
		expect(await count("deployment_activity")).toBe(0);
	});

	it("does not remove one", async () => {
		const me = await admin("me");
		const others = [await admin("one"), await admin("two")];

		await expect(removeAdministrator(removedMidway(me), others[0].email)).rejects.toThrow(
			ForbiddenError
		);

		expect(await listed()).toEqual(others.map((o) => o.email).sort());
		expect(await count("deployment_activity")).toBe(0);
	});

	it.each<[string, string?]>([["a new owner"], ["a member", "viewer"]])(
		"does not make %s owner",
		async (_, role) => {
			const me = await admin("me");
			await admin("other");
			const workspace = await seedWorkspace(slugged());
			if (role) await seedMember(workspace.id, me.id, role);
			await expect(takeOwnership(removedMidway(me), workspace.id)).rejects.toThrow(ForbiddenError);

			expect(await roleIn(workspace.id, me.id)).toBe(role ?? null);
			expect(await audit(workspace.id)).toEqual([]);
			expect(await count("deployment_activity")).toBe(0);
		}
	);
});

describe("the record", () => {
	it("is newest first, in pages", async () => {
		const me = await admin();
		const addresses = Array.from({ length: 51 }, (_, i) => `p${i}-${crypto.randomUUID()}@x.test`);
		await env.DB.batch(
			addresses.map((address) =>
				env.DB.prepare(
					`INSERT INTO deployment_activity (created_at, actor_id, actor_email, action, target_email)
					 VALUES (unixepoch(), ?, ?, 'admin_added', ?)`
				).bind(me.id, me.email, address)
			)
		);

		const first = await record(me);
		const second = await record(me, `?before=${first.nextCursor}`);

		expect(first.items).toHaveLength(50);
		expect(first.items[0]?.targetEmail).toBe(addresses[50]);
		expect(second.items.map((i) => i.targetEmail)).toEqual([addresses[0]]);
		expect(second.nextCursor).toBeNull();
	});
});

const config = (slug: string, extra: Partial<Env> = {}) =>
	({
		...(env as unknown as Env),
		DEFAULT_WORKSPACE_SLUG: slug,
		AUTO_JOIN_ROLE: "none",
		...extra,
	}) as Env;

async function signIn(user: User, settings: Env) {
	resetProvisioningCacheForTests();
	await env.KV.delete(`provisioned:${user.id}`);
	await ensureUserProvisioned(settings, user);
}

async function memberships() {
	const { results } = await env.DB.prepare(
		"SELECT workspace_id, user_id, role, joined_at FROM workspace_members ORDER BY workspace_id, user_id"
	).all();
	return results;
}

describe("automatic ownership", () => {
	it("changes no membership on an upgrade where administrators own several workspaces", async () => {
		const one = await admin("one");
		const two = await admin("two");
		const slug = slugged();
		const main = await seedWorkspace(slug);
		const sales = await seedWorkspace(slugged());
		const ops = await seedWorkspace(slugged());
		for (const workspace of [main, sales, ops]) {
			await seedMember(workspace.id, one.id, "owner");
			await seedMember(workspace.id, two.id, "owner");
		}
		const before = await memberships();

		await signIn(one, config(slug));
		await signIn(two, config(slug, { AUTO_JOIN_ROLE: "viewer" }));

		expect(await memberships()).toEqual(before);
	});

	it("gives an administrator nothing in a workspace someone else owns, and keeps a demotion", async () => {
		const me = await admin();
		const demoted = await seedWorkspace(slugged());
		await seedMember(demoted.id, me.id, "viewer");
		const other = await seedWorkspace(slugged());

		await signIn(me, config(slugged()));

		expect(await roleIn(demoted.id, me.id)).toBe("viewer");
		expect(await roleIn(other.id, me.id)).toBeNull();
		expect(await count("workspaces")).toBe(2);
	});

	it("has administrators follow the joining rules", async () => {
		const me = await admin();
		const slug = slugged();
		const main = await seedWorkspace(slug);

		await signIn(me, config(slug, { AUTO_JOIN_ROLE: "member" }));

		expect(await roleIn(main.id, me.id)).toBe("member");
	});
});
