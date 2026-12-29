// PROJ-1272: an email address is the same person however it is capitalised.
import { env, SELF } from "cloudflare:test";
import type { Env } from "@projektor/types";
import { beforeEach, describe, expect, it } from "vitest";
import { resetAuthCachesForTests } from "../middleware/auth";
import { ensureUserProvisioned, resetProvisioningCacheForTests } from "../services/provisioning";
import type { ServiceCtx } from "../services/types";
import { inviteMember, removeMember } from "../services/workspaces";
import { seedMember, seedUser, seedWorkspace } from "./helpers";

beforeEach(() => {
	resetAuthCachesForTests();
	resetProvisioningCacheForTests();
});

// Mixed case and unique, so each test is its own person in the shared database.
const address = () => `Person-${crypto.randomUUID().slice(0, 8)}@Example.com`;

async function setup() {
	const workspace = await seedWorkspace();
	const owner = await seedUser(`owner-${crypto.randomUUID()}@example.com`);
	await seedMember(workspace.id, owner.id, "owner");
	return { workspace, ownerCtx: ctxFor(workspace.id, owner.id, "owner") };
}

function ctxFor(workspaceId: string, userId: string, role: ServiceCtx["role"]): ServiceCtx {
	return {
		db: env.DB,
		kv: env.KV,
		r2: env.R2,
		workspaceId,
		userId,
		role,
		authKind: "human",
	};
}

async function signIn(email: string) {
	const prev = env.DEV_USER_EMAIL;
	env.DEV_USER_EMAIL = email;
	try {
		const res = await SELF.fetch("http://localhost/auth/me");
		expect(res.status).toBe(200);
		return ((await res.json()) as { user: { id: string; email: string } }).user;
	} finally {
		env.DEV_USER_EMAIL = prev;
	}
}

async function accounts(email: string) {
	const { results } = await env.DB.prepare(
		"SELECT id, email FROM users WHERE lower(email) = lower(?)"
	)
		.bind(email)
		.all<{ id: string; email: string }>();
	return results;
}

async function roleOf(workspaceId: string, userId: string) {
	const row = await env.DB.prepare(
		"SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?"
	)
		.bind(workspaceId, userId)
		.first<{ role: string }>();
	return row?.role ?? null;
}

describe("invite", () => {
	it("refuses a second invite that differs only in capitals", async () => {
		const { ownerCtx } = await setup();
		const email = address();
		await inviteMember(ownerCtx, { email, role: "member" });

		await expect(
			inviteMember(ownerCtx, { email: email.toLowerCase(), role: "member" })
		).rejects.toThrow("Already a member");
		expect(await accounts(email)).toHaveLength(1);
	});

	it("reuses an account that was stored with capitals", async () => {
		const { workspace, ownerCtx } = await setup();
		const email = address();
		const existing = await seedUser(email);

		await inviteMember(ownerCtx, { email: email.toUpperCase(), role: "viewer" });

		expect(await accounts(email)).toHaveLength(1);
		expect(await roleOf(workspace.id, existing.id)).toBe("viewer");
	});
});

describe("sign-in", () => {
	it("picks up an invite typed with other capitals", async () => {
		const { workspace, ownerCtx } = await setup();
		const email = address();
		await inviteMember(ownerCtx, { email, role: "member" });

		const user = await signIn(email.toLowerCase());

		expect(await roleOf(workspace.id, user.id)).toBe("member");
		expect(await accounts(email)).toHaveLength(1);
	});

	it("finds an account stored with capitals", async () => {
		const email = address();
		const existing = await seedUser(email);

		expect((await signIn(email.toLowerCase())).id).toBe(existing.id);
	});

	it("stores a new account in lower case, and keeps one for every spelling", async () => {
		const email = address();
		const first = await signIn(email);
		const second = await signIn(email.toUpperCase());

		expect(first.email).toBe(email.toLowerCase());
		expect(second.id).toBe(first.id);
	});
});

// Pairs made before this fix. They are never merged, because that could give access.
describe("existing duplicates", () => {
	async function pair() {
		const email = address();
		const mixed = await seedUser(email);
		const lower = await seedUser(email.toLowerCase());
		return { email, mixed, lower };
	}

	it("each spelling still signs in to its own account", async () => {
		const { mixed, lower } = await pair();

		expect((await signIn(mixed.email)).id).toBe(mixed.id);
		expect((await signIn(lower.email)).id).toBe(lower.id);
	});

	it("a third spelling signs in to the lower case one", async () => {
		const { email, lower } = await pair();

		expect((await signIn(email.toUpperCase())).id).toBe(lower.id);
	});

	it("refuses an invite when either of them is already a member", async () => {
		const { workspace, ownerCtx } = await setup();
		const { mixed, lower } = await pair();
		await seedMember(workspace.id, mixed.id, "member");

		await expect(inviteMember(ownerCtx, { email: lower.email, role: "member" })).rejects.toThrow(
			"Already a member"
		);
		expect(await roleOf(workspace.id, lower.id)).toBeNull();
	});
});

describe("removal", () => {
	async function removed() {
		const { workspace, ownerCtx } = await setup();
		const email = address();
		const mixed = await seedUser(email);
		const lower = await seedUser(email.toLowerCase());
		await seedMember(workspace.id, lower.id, "member");
		await removeMember(ownerCtx, lower.id);
		return { workspace, ownerCtx, mixed, lower };
	}

	const autoJoin = (slug: string): Env => ({
		...(env as unknown as Env),
		ADMIN_EMAILS: "",
		AUTO_JOIN_ROLE: "member",
		DEFAULT_WORKSPACE_SLUG: slug,
	});

	it("also stops automatic joining for the other spelling", async () => {
		const { workspace, mixed } = await removed();

		await ensureUserProvisioned(autoJoin(workspace.slug), mixed);

		expect(await roleOf(workspace.id, mixed.id)).toBeNull();
	});

	it("needs an owner to invite the other spelling again", async () => {
		const { workspace, mixed } = await removed();
		const admin = await seedUser(`admin-${crypto.randomUUID()}@example.com`);
		await seedMember(workspace.id, admin.id, "admin");

		await expect(
			inviteMember(ctxFor(workspace.id, admin.id, "admin"), {
				email: mixed.email,
				role: "member",
			})
		).rejects.toThrow("only an owner");
		expect(await roleOf(workspace.id, mixed.id)).toBeNull();
	});

	it("is cleared for both spellings when an owner invites the person again", async () => {
		const { workspace, ownerCtx, mixed } = await removed();

		await inviteMember(ownerCtx, { email: mixed.email, role: "member" });

		const left = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM provisioning_removals WHERE workspace_id = ?"
		)
			.bind(workspace.id)
			.first<{ n: number }>();
		expect(left?.n).toBe(0);
	});
});

// The reserved anonymous account is its exact stored address, never a copy of it.
describe("public viewer", () => {
	const COPY = "Public-Viewer@Projektor.Local";

	async function onlyACopy() {
		await env.DB.prepare(
			"DELETE FROM users WHERE lower(email) = 'public-viewer@projektor.local'"
		).run();
		return seedUser(COPY);
	}

	async function visitAnonymously() {
		env.PUBLIC_READ_ONLY = "true";
		try {
			const res = await SELF.fetch("http://localhost/auth/me");
			expect(res.status).toBe(200);
			return ((await res.json()) as { user: { id: string; email: string } }).user;
		} finally {
			env.PUBLIC_READ_ONLY = undefined;
		}
	}

	it("never gives anonymous visitors an account that differs only in capitals", async () => {
		const copy = await onlyACopy();

		const visitor = await visitAnonymously();

		expect(visitor.id).not.toBe(copy.id);
		expect(visitor.email).toBe("public-viewer@projektor.local");
	});

	it("is not replaced by a copy that signed in first", async () => {
		const copy = await onlyACopy();
		expect((await signIn(COPY)).id).toBe(copy.id);

		expect((await visitAnonymously()).id).not.toBe(copy.id);
	});
});
