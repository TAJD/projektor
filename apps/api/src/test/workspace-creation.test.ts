// PROJ-1270: only people who already belong somewhere, and deployment admins, create workspaces.
import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { ensureUserProvisioned, resetProvisioningCacheForTests } from "../services/provisioning";
import { removeMember } from "../services/workspaces";
import { seedMember, seedUser, seedUserToken, seedWorkspace, toolError } from "./helpers";

const HOST = "http://localhost";
const REFUSAL = /Ask an administrator to invite you/;

const unique = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}`;
const email = (name: string) => `${unique(name)}@example.com`;

afterEach(() => {
	env.DEV_USER_EMAIL = "";
	env.ADMIN_EMAILS = undefined;
});

const exists = async (slug: string) =>
	!!(await env.DB.prepare("SELECT 1 FROM workspaces WHERE slug = ?").bind(slug).first());

async function create(headers: Record<string, string> = {}) {
	const slug = unique("new");
	const res = await SELF.fetch(`${HOST}/api/workspaces`, {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify({ name: "New", slug }),
	});
	return { res, slug };
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function mcpCreate(workspaceId: string, token: string) {
	const slug = unique("new");
	const res = await SELF.fetch(`${HOST}/mcp/${workspaceId}`, {
		method: "POST",
		headers: { ...bearer(token), "Content-Type": "application/json" },
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "create_workspace", arguments: { name: "New", slug } },
		}),
	});
	return { res, slug };
}

async function person(role?: string) {
	const user = await seedUser(email(role ?? "loner"));
	const workspace = await seedWorkspace(unique("home"));
	if (role) await seedMember(workspace.id, user.id, role);
	return { user, workspace, token: await seedUserToken(user.id) };
}

describe("creating a workspace", () => {
	// First in the file: each file starts with an empty database.
	it("still works for the first login on an empty database", async () => {
		expect(await env.DB.prepare("SELECT 1 FROM users").first()).toBeNull();
		const user = await seedUser(email("first"));
		const slug = unique("default");

		resetProvisioningCacheForTests();
		await ensureUserProvisioned(
			{ ...env, ADMIN_EMAILS: user.email, DEFAULT_WORKSPACE_SLUG: slug },
			user
		);

		expect(await exists(slug)).toBe(true);
	});

	it("is refused to a person with no workspace in a browser session", async () => {
		const { user } = await person();
		env.DEV_USER_EMAIL = user.email;

		const { res, slug } = await create();

		expect(res.status).toBe(403);
		expect((await res.json<{ error: string }>()).error).toMatch(REFUSAL);
		expect(await exists(slug)).toBe(false);
	});

	it("is refused to a person with no workspace using a personal token", async () => {
		const { token } = await person();

		const { res, slug } = await create(bearer(token));

		expect(res.status).toBe(403);
		expect((await res.json<{ error: string }>()).error).toMatch(REFUSAL);
		expect(await exists(slug)).toBe(false);
	});

	it("is refused to a person with no workspace over MCP", async () => {
		const { token, workspace } = await person();

		const { res, slug } = await mcpCreate(workspace.id, token);

		expect(res.status).toBe(403);
		expect(await exists(slug)).toBe(false);
	});

	it.each(["viewer", "member"])("is allowed to a %s, over REST and MCP", async (role) => {
		const { token, workspace } = await person(role);

		const rest = await create(bearer(token));
		expect(rest.res.status).toBe(201);

		const mcp = await mcpCreate(workspace.id, token);
		expect(toolError(await mcp.res.json())).toBeUndefined();
		expect(await exists(mcp.slug)).toBe(true);
	});

	it("is allowed to a deployment admin with no workspace", async () => {
		const { user, token } = await person();
		env.ADMIN_EMAILS = user.email.toUpperCase();

		const { res } = await create(bearer(token));

		expect(res.status).toBe(201);
	});

	it("is refused to a removed person with the token they still hold", async () => {
		const { user, workspace, token } = await person("member");
		const owner = await seedUser(email("owner"));
		await seedMember(workspace.id, owner.id, "owner");
		await removeMember(
			{
				db: env.DB,
				kv: env.KV,
				r2: env.R2,
				workspaceId: workspace.id,
				userId: owner.id,
				role: "owner",
			},
			user.id
		);

		const { res, slug } = await create(bearer(token));

		expect(res.status).toBe(403);
		expect((await res.json<{ error: string }>()).error).toMatch(REFUSAL);
		expect(await exists(slug)).toBe(false);
	});
});
