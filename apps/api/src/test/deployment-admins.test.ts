// PROJ-1276: ADMIN_EMAILS seeds the stored list of deployment administrators once.
import { env, SELF } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import guide from "../../../docs/src/content/docs/guides/adding-and-removing-people.md?raw";
import { ConflictError } from "../services/errors";
import { ensureUserProvisioned, resetProvisioningCacheForTests } from "../services/provisioning";
import { createWorkspace } from "../services/workspaces";
import {
	authHeaders,
	seedMember,
	seedToken,
	seedUser,
	seedUserToken,
	seedWorkspace,
} from "./helpers";

const HOST = "http://localhost";
const email = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@example.com`;
const slugged = () => `deploy-${crypto.randomUUID().slice(0, 8)}`;

beforeEach(resetProvisioningCacheForTests);
afterEach(() => {
	env.DEV_USER_EMAIL = "";
	env.ADMIN_EMAILS = undefined;
});

async function signIn(user: { id: string; email: string }, config: Partial<Env>, slug = slugged()) {
	resetProvisioningCacheForTests();
	await env.KV.delete(`provisioned:${user.id}`);
	await ensureUserProvisioned(
		{ ...(env as unknown as Env), DEFAULT_WORKSPACE_SLUG: slug, ...config },
		user
	);
}

async function listed() {
	const { results } = await env.DB.prepare(
		"SELECT email FROM deployment_admins ORDER BY email"
	).all<{ email: string }>();
	return results.map((r) => r.email);
}

async function roleIn(slug: string, userId: string) {
	const row = await env.DB.prepare(
		`SELECT m.role FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
		 WHERE w.slug = ? AND m.user_id = ?`
	)
		.bind(slug, userId)
		.first<{ role: string }>();
	return row?.role ?? null;
}

async function me(as: { email: string }) {
	env.DEV_USER_EMAIL = as.email;
	try {
		const res = await SELF.fetch(`${HOST}/auth/me`);
		return (await res.json()) as { deploymentAdmin: boolean; needsAdministrator: boolean };
	} finally {
		env.DEV_USER_EMAIL = "";
	}
}

describe("seeding the administrators from ADMIN_EMAILS", () => {
	it("on a new install, copies the list and gives the first to sign in the default workspace", async () => {
		const slug = slugged();
		const first = await seedUser(email("first"));
		const absent = email("Absent").toUpperCase();

		await signIn(first, { ADMIN_EMAILS: ` ${first.email}, ${absent}` }, slug);

		expect(await listed()).toEqual([first.email, absent.toLowerCase()].sort());
		expect(await roleIn(slug, first.id)).toBe("owner");
	});

	it("on an upgrade, changes nobody else's role", async () => {
		const workspace = await seedWorkspace(slugged());
		const admin = await seedUser(email("admin"));
		const other = await seedUser(email("other"));
		await seedMember(workspace.id, admin.id, "owner");
		await seedMember(workspace.id, other.id, "viewer");

		await signIn(admin, { ADMIN_EMAILS: admin.email }, workspace.slug);

		expect(await roleIn(workspace.slug, admin.id)).toBe("owner");
		expect(await roleIn(workspace.slug, other.id)).toBe("viewer");
	});

	it("ignores the variable afterwards, both for additions and for removals", async () => {
		const slug = slugged();
		const seeded = await seedUser(email("seeded"));
		const later = await seedUser(email("later"));
		await signIn(seeded, { ADMIN_EMAILS: seeded.email }, slug);

		await signIn(later, { ADMIN_EMAILS: later.email }, slug);

		expect(await listed()).toEqual([seeded.email]);
		expect(await roleIn(slug, later.id)).toBeNull();
	});

	it("does not bring back an administrator who was removed while still in the variable", async () => {
		const admin = await seedUser(email("removed"));
		const config = { ADMIN_EMAILS: admin.email };
		await signIn(admin, config);
		await env.DB.prepare("DELETE FROM deployment_admins").run();

		const slug = slugged();
		await seedWorkspace(slug);
		await signIn(admin, config, slug);

		expect(await listed()).toEqual([]);
		expect(await roleIn(slug, admin.id)).toBeNull();
	});

	it("is not used up by an empty variable or the template's placeholder", async () => {
		const admin = await seedUser(email("late"));
		await signIn(admin, { ADMIN_EMAILS: "" });
		await signIn(admin, { ADMIN_EMAILS: "REPLACE_WITH_YOUR_ADMIN_EMAILS_COMMA_SEPARATED" });
		expect(await listed()).toEqual([]);

		await signIn(admin, { ADMIN_EMAILS: admin.email });

		expect(await listed()).toEqual([admin.email]);
	});

	it("happens once when two first requests arrive together", async () => {
		await env.DB.prepare("DELETE FROM workspaces").run();
		const one = await seedUser(email("one"));
		const two = await seedUser(email("two"));
		const slug = slugged();
		const config = { ADMIN_EMAILS: `${one.email},${two.email}`, AUTO_JOIN_ROLE: "viewer" };

		await Promise.all([signIn(one, config, slug), signIn(two, config, slug)]);

		expect(await listed()).toEqual([one.email, two.email].sort());
		const workspaces = await env.DB.prepare("SELECT slug FROM workspaces").all();
		expect(workspaces.results).toEqual([{ slug }]);
		// Only whoever created it owns it; the other joins like anyone else.
		const roles = [await roleIn(slug, one.id), await roleIn(slug, two.id)];
		expect(roles.sort()).toEqual(["owner", "viewer"]);
	});
});

/** A person on the stored list only; ADMIN_EMAILS names somebody else. */
async function storedAdmin() {
	const user = await seedUser(email("stored"));
	await env.DB.prepare("INSERT INTO deployment_admins (email, added_at) VALUES (?, unixepoch())")
		.bind(user.email.toUpperCase())
		.run();
	env.ADMIN_EMAILS = email("somebody-else");
	return user;
}

const POWERS: Record<string, (user: { id: string; email: string }) => Promise<boolean>> = {
	"see resource usage": async (user) => {
		const workspace = await seedWorkspace(slugged());
		await seedMember(workspace.id, user.id, "owner");
		const token = await seedToken(workspace.id, user.id);
		const res = await SELF.fetch(`${HOST}/api/admin/resource-limits`, {
			headers: authHeaders(token, workspace.slug),
		});
		return res.status === 200;
	},
	"create a workspace without belonging to one": async (user) => {
		const token = await seedUserToken(user.id, { scopes: ["read", "write"] });
		const res = await SELF.fetch(`${HOST}/api/workspaces`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ name: "New", slug: slugged() }),
		});
		return res.status === 201;
	},
	"see everyone's personal tokens": async (user) => {
		env.DEV_USER_EMAIL = user.email;
		try {
			const res = await SELF.fetch(`${HOST}/auth/admin/tokens`);
			return res.status === 200;
		} finally {
			env.DEV_USER_EMAIL = "";
		}
	},
	"be told so by /auth/me": async (user) => (await me(user)).deploymentAdmin,
};

describe.each(Object.entries(POWERS))("the power to %s", (_, can) => {
	it("comes from the stored list, in any capitals", async () => {
		expect(await can(await storedAdmin())).toBe(true);
	});

	it("is not given by ADMIN_EMAILS once the list is seeded", async () => {
		await signIn(await seedUser(email("seed")), { ADMIN_EMAILS: email("seed") });
		const user = await seedUser(email("env-only"));
		env.ADMIN_EMAILS = user.email;
		expect(await can(user)).toBe(false);
	});
});

it("takes the powers from a removed administrator on their next request", async () => {
	const user = await storedAdmin();
	expect((await me(user)).deploymentAdmin).toBe(true);

	await env.DB.prepare("DELETE FROM deployment_admins WHERE email = ?").bind(user.email).run();

	expect((await me(user)).deploymentAdmin).toBe(false);
});

describe("an instance with no administrator", () => {
	it("says so to someone on an instance with no workspace", async () => {
		await env.DB.prepare("DELETE FROM workspaces").run();
		const user = await seedUser(email("stranded"));
		expect((await me(user)).needsAdministrator).toBe(true);
	});

	it("says nothing to someone who has a workspace", async () => {
		const workspace = await seedWorkspace(slugged());
		const user = await seedUser(email("member"));
		await seedMember(workspace.id, user.id);
		expect((await me(user)).needsAdministrator).toBe(false);
	});

	it("says nothing to someone waiting for access to an existing workspace", async () => {
		await seedWorkspace(slugged());
		expect((await me(await seedUser(email("waiting")))).needsAdministrator).toBe(false);
	});

	it("says nothing once there is an administrator", async () => {
		await env.DB.prepare("DELETE FROM workspaces").run();
		await storedAdmin();
		expect((await me(await seedUser(email("waiting")))).needsAdministrator).toBe(false);
	});
});

describe("adding the first administrator while they are using the app", () => {
	const config = (slug: string) =>
		({ ...(env as unknown as Env), DEFAULT_WORKSPACE_SLUG: slug, AUTO_JOIN_ROLE: "none" }) as Env;
	const addAdmin = (address: string) =>
		env.DB.prepare("INSERT INTO deployment_admins (email, added_at) VALUES (?, unixepoch())")
			.bind(address)
			.run();

	it("creates the default workspace on their next request", async () => {
		await env.DB.prepare("DELETE FROM workspaces").run();
		const slug = slugged();
		const user = await seedUser(email("first"));
		await ensureUserProvisioned(config(slug), user);

		await addAdmin(user.email);
		await ensureUserProvisioned(config(slug), user);

		expect(await roleIn(slug, user.id)).toBe("owner");
	});

	it("serves every request of a page load that arrives at once", async () => {
		await env.DB.prepare("DELETE FROM workspaces").run();
		const slug = slugged();
		const user = await seedUser(email("reload"));
		await addAdmin(user.email);

		await Promise.all([1, 2, 3].map(() => ensureUserProvisioned(config(slug), user)));

		expect(await roleIn(slug, user.id)).toBe("owner");
	});

	it("answers a slug taken at the same moment as a conflict", async () => {
		const user = await seedUser(email("twice"));
		const input = { name: "Twice", slug: slugged() };

		const results = await Promise.allSettled([
			createWorkspace(env.DB, user.id, input),
			createWorkspace(env.DB, user.id, input),
		]);

		const refused = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
		expect(refused).toHaveLength(1);
		expect(refused[0]).toBeInstanceOf(ConflictError);
	});
});

describe("the recovery commands in the guide", () => {
	const commands = [...guide.matchAll(/d1 execute .*?--command "(.*?deployment_admins.*?)"/g)].map(
		(m) => m[1]
	);
	const run = (verb: string, address: string) => {
		const sql = commands.find((c) => c.startsWith(verb));
		if (!sql) throw new Error(`the guide has no ${verb} command`);
		return env.DB.prepare(sql.replace("you@example.com", address)).run();
	};

	it("adds an administrator, more than once without error, and removes one", async () => {
		const user = await seedUser(email("recovered"));

		await run("INSERT", user.email.toUpperCase());
		await run("INSERT", user.email);
		expect((await me(user)).deploymentAdmin).toBe(true);
		expect(await listed()).toHaveLength(1);

		await run("DELETE", user.email);
		expect((await me(user)).deploymentAdmin).toBe(false);
	});
});
