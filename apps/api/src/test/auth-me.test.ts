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
