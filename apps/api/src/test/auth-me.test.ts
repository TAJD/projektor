import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { seedMember, seedToken, seedUser, seedUserToken, seedWorkspace } from "./helpers";

describe("PROJ-1231: GET /auth/me and workspace-confined tokens", () => {
	async function setup() {
		const home = await seedWorkspace();
		const other = await seedWorkspace();
		const user = await seedUser(`me-${crypto.randomUUID()}@example.com`);
		await seedMember(home.id, user.id, "owner");
		await seedMember(other.id, user.id, "owner");
		return { home, other, user };
	}

	async function slugs(token: string) {
		const res = await SELF.fetch("http://localhost/auth/me", {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(res.status).toBe(200);
		const { workspaces } = await res.json<{ workspaces: Array<{ slug: string }> }>();
		return workspaces.map((w) => w.slug).sort();
	}

	it("shows a confined token only its own workspace", async () => {
		const { home, user } = await setup();
		expect(await slugs(await seedToken(home.id, user.id))).toEqual([home.slug]);
	});

	it("shows a user-scoped token every membership", async () => {
		const { home, other, user } = await setup();
		expect(await slugs(await seedUserToken(user.id))).toEqual([home.slug, other.slug].sort());
	});
});

describe("GET /auth/me effective workspace membership", () => {
	async function setup() {
		const home = await seedWorkspace();
		const other = await seedWorkspace();
		const outsiderTarget = await seedWorkspace();
		const user = await seedUser(`effective-${crypto.randomUUID()}@example.com`);
		await seedMember(home.id, user.id, "owner");
		await seedMember(other.id, user.id, "viewer");
		return { home, other, outsiderTarget, user };
	}

	async function me(token: string, workspaceSlug?: string) {
		const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
		if (workspaceSlug) headers["X-Workspace-Slug"] = workspaceSlug;
		const res = await SELF.fetch("http://localhost/auth/me", { headers });
		expect(res.status).toBe(200);
		return res.json<{
			currentWorkspace: { id: string; name: string; slug: string; role: string | null } | null;
			workspaces: Array<{ id: string; slug: string; role: string }>;
		}>();
	}

	it("reports the effective workspace and the caller's role in it", async () => {
		const { home, user } = await setup();
		const token = await seedUserToken(user.id);
		const body = await me(token, home.slug);
		expect(body.currentWorkspace).toMatchObject({
			id: home.id,
			slug: home.slug,
			role: "owner",
		});
		expect(body.workspaces).toHaveLength(2);
	});

	it("keeps other memberships but marks a non-member of the effective workspace", async () => {
		const { home, other, outsiderTarget, user } = await setup();
		const token = await seedUserToken(user.id);
		const body = await me(token, outsiderTarget.slug);
		expect(body.currentWorkspace).toMatchObject({
			id: outsiderTarget.id,
			slug: outsiderTarget.slug,
			role: null,
		});
		expect(body.workspaces.map((w) => w.slug).sort()).toEqual([home.slug, other.slug].sort());
	});

	it("leaves the effective workspace null when the request names no workspace", async () => {
		const { user } = await setup();
		const body = await me(await seedUserToken(user.id));
		expect(body.currentWorkspace).toBeNull();
	});

	it("does not reveal a workspace outside a confined token's workspace", async () => {
		const { home, other, user } = await setup();
		const token = await seedToken(home.id, user.id);
		const body = await me(token, other.slug);
		expect(body.currentWorkspace).toBeNull();
	});
});
