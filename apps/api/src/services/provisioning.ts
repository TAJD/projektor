import { drizzle, schema } from "@projektor/db";
import type { Env } from "@projektor/types";
import { and, eq, sql } from "drizzle-orm";
import { setBounded } from "../lib/bounded-map";
import { memberActivityStatement, SYSTEM_ACTOR, whenNotMember } from "./activity";
import { isDeploymentAdmin, needsFirstAdministrator } from "./deployment-admins";
import { ConflictError } from "./errors";
import { accountsSharingEmail } from "./user-emails";
import {
	createWorkspace,
	deleteDirectGrantsOfNonMember,
	deleteGroupRowsOfNonMember,
} from "./workspaces";

// PROJ-436: an owner's explicit removeMember call is durable — provisioning must not
// re-add a tombstoned (workspace, user) pair, even though AUTO_JOIN_ROLE /
// WORKSPACE_DOMAIN_MAP would otherwise say they belong. An owner's inviteMember clears it.
async function isRemovalTombstoned(
	orm: ReturnType<typeof drizzle>,
	workspaceId: string,
	userId: string
): Promise<boolean> {
	const row = await orm
		.select({ workspaceId: schema.provisioningRemovals.workspaceId })
		.from(schema.provisioningRemovals)
		.where(
			and(
				eq(schema.provisioningRemovals.workspaceId, workspaceId),
				// A removal holds for the person, so for every spelling of their address.
				sql`${schema.provisioningRemovals.userId} IN ${accountsSharingEmail(userId)}`
			)
		)
		.get();
	return !!row;
}

const VALID_ROLES = ["owner", "admin", "member", "viewer"] as const;
type Role = (typeof VALID_ROLES)[number];

const refusedSettings = new Set<string>();

// PROJ-1201: owner comes only from first setup or the app, admin only from an owner.
function capAutomaticRole(role: Role, setting: string): Role {
	if (role !== "owner" && role !== "admin") return role;
	if (!refusedSettings.has(setting)) {
		refusedSettings.add(setting);
		console.error(
			`[provisioning] ${setting} asks for "${role}", which automatic joining never grants; using "viewer"`
		);
	}
	return "viewer";
}

function resolveAutoJoinRole(raw?: string): Role | null {
	// Safe default for public self-hosting (PROJ-193): invite-only. When AUTO_JOIN_ROLE
	// is unset we do NOT auto-join CF-Access-admitted users — an operator who wants
	// open auto-join must opt in explicitly (e.g. AUTO_JOIN_ROLE=viewer). This prevents
	// a fresh public instance from silently granting every admitted user read access to
	// the default workspace.
	const v = raw?.trim().toLowerCase() || "none";
	if (v === "none") return null;
	if ((VALID_ROLES as readonly string[]).includes(v)) {
		return capAutomaticRole(v as Role, "AUTO_JOIN_ROLE");
	}
	if (!refusedSettings.has("AUTO_JOIN_ROLE")) {
		refusedSettings.add("AUTO_JOIN_ROLE");
		console.error(
			`[provisioning] AUTO_JOIN_ROLE is ${JSON.stringify(raw)}, which is not a role or "none"; nobody is joined automatically`
		);
	}
	return null;
}

/**
 * Parse WORKSPACE_DOMAIN_MAP — a JSON object mapping an email domain to the
 * workspace its (non-admin) users are confined to, e.g.
 *   {"example.com": {"slug": "example-team", "role": "member"}}
 * Invalid entries are skipped; a malformed value yields an empty map (so the
 * default-workspace behaviour applies, never a crash).
 */
function parseDomainMapValue(v: unknown): { slug: string; role: Role } | null {
	if (!v || typeof v !== "object") return null;
	const slug =
		typeof (v as { slug?: unknown }).slug === "string" ? (v as { slug: string }).slug.trim() : "";
	const roleRaw =
		typeof (v as { role?: unknown }).role === "string"
			? (v as { role: string }).role.trim().toLowerCase()
			: "member";
	const role = (VALID_ROLES as readonly string[]).includes(roleRaw) ? (roleRaw as Role) : "member";
	if (!slug) return null;
	return { slug, role: capAutomaticRole(role, "WORKSPACE_DOMAIN_MAP") };
}

function parseDomainMapJson(raw: string): unknown {
	try {
		return JSON.parse(raw);
	} catch {
		return null;
	}
}

function parseDomainMap(raw?: string): Map<string, { slug: string; role: Role }> {
	const map = new Map<string, { slug: string; role: Role }>();
	if (!raw) return map;
	const obj = parseDomainMapJson(raw);
	if (!obj || typeof obj !== "object") return map;
	for (const [domain, v] of Object.entries(obj as Record<string, unknown>)) {
		const entry = parseDomainMapValue(v);
		const d = domain.trim().toLowerCase();
		if (entry && d) map.set(d, entry);
	}
	return map;
}

function resolveDomainMapping(
	raw: string | undefined,
	email: string
): { slug: string; role: Role } | null {
	const at = email.lastIndexOf("@");
	if (at < 0) return null;
	return parseDomainMap(raw).get(email.slice(at + 1).toLowerCase()) ?? null;
}

// PROJ-1233: group rows and direct project grants left by an earlier removal must not
// give a new member old access. Reads first so that an existing member costs no write.
async function joinWorkspace(
	db: D1Database,
	workspaceId: string,
	userId: string,
	role: Role,
	reason: "auto_join" | "domain_map" | "public_viewer"
): Promise<void> {
	const member = await db
		.prepare("SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
		.bind(workspaceId, userId)
		.first();
	if (member) return;
	await db.batch([
		deleteGroupRowsOfNonMember(db, workspaceId, userId),
		deleteDirectGrantsOfNonMember(db, workspaceId, userId),
		memberActivityStatement(db, SYSTEM_ACTOR, {
			workspaceId,
			userId,
			action: "created",
			role: ["?", role],
			reason,
			from: whenNotMember(workspaceId, userId),
		}),
		db
			.prepare(
				`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)
				 ON CONFLICT (workspace_id, user_id) DO NOTHING`
			)
			.bind(workspaceId, userId, role, Math.floor(Date.now() / 1000)),
	]);
}

/**
 * First setup: the first administrator to sign in to an instance with no workspace creates the
 * default one and owns it. Nothing else makes an administrator an owner (PROJ-1276).
 */
async function createFirstWorkspace(
	env: Env,
	userId: string,
	slug: string,
	name: string
): Promise<boolean> {
	if (await env.DB.prepare("SELECT 1 FROM workspaces LIMIT 1").first()) return false;
	try {
		await createWorkspace(
			env.DB,
			userId,
			{ name, slug },
			{ actor: SYSTEM_ACTOR, reason: "admin_list" }
		);
	} catch (e) {
		// Another administrator signing in at the same moment created it.
		if (e instanceof ConflictError) return false;
		throw e;
	}
	return true;
}

// PROJ-433: this is reached on every authenticated request, not on a login event —
// Cloudflare Access mints its cookie at the edge, so the Worker only ever sees an
// already-valid JWT and there is no login to hang the work off. Its inputs (the administrator
// list, AUTO_JOIN_ROLE, WORKSPACE_DOMAIN_MAP) rarely change and the work is
// idempotent, so re-running it per request bought nothing but D1 latency. Remember that it
// ran instead: isolate-local, with KV behind it for cold isolates — the same two-layer
// shape middleware/auth.ts already uses for Access keys and users (PROJ-354).
const inMemoryProvisionedCache = new Map<string, number>();
const PROVISIONED_LOCAL_TTL_MS = 300 * 1000;
const PROVISIONED_KV_TTL_SECS = 300;

function provisionedKey(userId: string): string {
	return `provisioned:${userId}`;
}

async function alreadyProvisioned(env: Env, userId: string): Promise<boolean> {
	const localExpiry = inMemoryProvisionedCache.get(userId);
	if (localExpiry && localExpiry > Date.now()) return true;

	let marker: string | null;
	try {
		marker = await env.KV.get(provisionedKey(userId));
	} catch (err) {
		console.error(`[provisioning] failed to read provisioned marker for ${userId} from KV:`, err);
		return false;
	}
	if (!marker) return false;
	setBounded(inMemoryProvisionedCache, userId, Date.now() + PROVISIONED_LOCAL_TTL_MS);
	return true;
}

async function markProvisioned(env: Env, userId: string): Promise<void> {
	setBounded(inMemoryProvisionedCache, userId, Date.now() + PROVISIONED_LOCAL_TTL_MS);
	try {
		await env.KV.put(provisionedKey(userId), "1", { expirationTtl: PROVISIONED_KV_TTL_SECS });
	} catch (err) {
		console.error(
			`[provisioning] failed to cache provisioned marker for ${userId} in KV, continuing without it:`,
			err
		);
	}
}

/**
 * Test-only: drop the isolate-local marker. Module state outlives an individual test, so
 * without this a test that provisions the same user twice would silently skip the second
 * run and assert against the first one's writes.
 */
export function resetProvisioningCacheForTests(): void {
	inMemoryProvisionedCache.clear();
	refusedSettings.clear();
}

/**
 * Test-only: forget a specific user in *both* layers, so the next call really re-provisions.
 * Clearing the isolate-local map alone isn't enough — the KV marker would still short-circuit.
 */
export async function forgetProvisionedForTests(env: Env, userId: string): Promise<void> {
	inMemoryProvisionedCache.delete(userId);
	await env.KV.delete(provisionedKey(userId));
}

/**
 * Idempotent, config-driven provisioning for a Cloudflare Access (browser) identity.
 *
 * Cloudflare Access (backed by the Entra email list) is the gate — it decides *who* may log
 * in. This decides *what they get* once inside:
 *   - deployment administrator, on an instance with no workspace → creates the default one
 *                             and owns it (first setup). Otherwise the same as anyone else.
 *   - domain-mapped           → confined to the single mapped workspace (never the default).
 *   - otherwise             → AUTO_JOIN_ROLE in the default workspace; the default `none`,
 *                             and any value that isn't a role, disable auto-join.
 *
 * Others who log in before any workspace exists simply get no membership yet (they will
 * 403 on workspace routes) until an admin has bootstrapped the default workspace.
 *
 * API-token / MCP auth never reaches here — those identities are provisioned explicitly when
 * the token is minted, so we leave them untouched.
 *
 * Runs at most once per user per TTL — up to 2× PROVISIONED_LOCAL_TTL_MS in the worst case,
 * since a KV hit re-extends the isolate-local marker. Changing AUTO_JOIN_ROLE or
 * WORKSPACE_DOMAIN_MAP takes up to that long to affect an already-marked user — the KV
 * marker outlives a redeploy.
 *
 * PROJ-436: removeMember (services/workspaces.ts) tombstones the removal in
 * provisioning_removals, and the domain-map and auto-join paths check it before re-adding,
 * so a match (AUTO_JOIN_ROLE, WORKSPACE_DOMAIN_MAP)
 * no longer undoes an explicit removal. An owner's inviteMember clears the tombstone.
 */
export async function ensureUserProvisioned(
	env: Env,
	user: { id: string; email: string }
): Promise<void> {
	if (await alreadyProvisioned(env, user.id)) return;
	// Only remember runs that reached a settled outcome. Bailing because a workspace hasn't
	// been bootstrapped yet is transient — caching it would leave that user unprovisioned
	// for the whole TTL after an admin finally creates it.
	if (await runProvisioning(env, user)) await markProvisioned(env, user.id);
}

async function runProvisioning(env: Env, user: { id: string; email: string }): Promise<boolean> {
	const slug = env.DEFAULT_WORKSPACE_SLUG?.trim() || "projektor";
	const name = env.DEFAULT_WORKSPACE_NAME?.trim() || "Projektor";
	const isAdmin = await isDeploymentAdmin(env, user.email);
	if (isAdmin && (await createFirstWorkspace(env, user.id, slug, name))) return true;

	const orm = drizzle(env.DB, { schema });

	// Domain confinement: someone whose email domain is mapped joins ONLY the mapped
	// workspace (never the default), so membership-scoped reads naturally confine them to it.
	const mapped = resolveDomainMapping(env.WORKSPACE_DOMAIN_MAP, user.email);
	if (mapped) {
		const ws = await orm
			.select({ id: schema.workspaces.id })
			.from(schema.workspaces)
			.where(eq(schema.workspaces.slug, mapped.slug))
			.get();
		if (!ws) return false; // mapped workspace doesn't exist yet — nothing to join
		// PROJ-436: a removed user's domain mapping no longer re-adds them to this workspace.
		if (await isRemovalTombstoned(orm, ws.id, user.id)) return true;
		await joinWorkspace(env.DB, ws.id, user.id, mapped.role, "domain_map");
		return true;
	}

	// Everyone else: auto-join the default workspace at AUTO_JOIN_ROLE, if it exists.
	const role = resolveAutoJoinRole(env.AUTO_JOIN_ROLE);
	// Auto-join disabled is settled by config, except while this person could still be
	// added as the first administrator.
	if (!role) return isAdmin || !(await needsFirstAdministrator(env));

	const ws = await orm
		.select({ id: schema.workspaces.id })
		.from(schema.workspaces)
		.where(eq(schema.workspaces.slug, slug))
		.get();
	if (!ws) return false; // wait for an admin to bootstrap the default workspace

	// PROJ-436: a removed user isn't auto-rejoined to the default workspace.
	if (await isRemovalTombstoned(orm, ws.id, user.id)) return true;
	await joinWorkspace(env.DB, ws.id, user.id, role, "auto_join");
	return true;
}

/**
 * PROJ-373: idempotently join the shared anonymous "public viewer" user (see
 * middleware/auth.ts's PUBLIC_READ_ONLY path) to the default workspace as
 * `viewer`. Deliberately hardcoded to `viewer` — unlike AUTO_JOIN_ROLE, this
 * has no configurable role; anonymous access is read-only or it doesn't exist.
 * A no-op until an admin has bootstrapped the default workspace.
 *
 * Cached like ensureUserProvisioned above, and for the same reason: with PUBLIC_READ_ONLY
 * on this is the hot path for every anonymous request. There is exactly one public-viewer
 * identity, so the marker is shared by all of them.
 */
// PROJ-581: the group the public viewer is placed in. Project access stays default-deny
// (PROJ-311) for the public viewer exactly as for any other viewer: an admin publishes a
// project to anonymous visitors by granting it to this group — nothing is public by
// default. Bumping the marker suffix re-runs provisioning for deploys provisioned before
// the group existed.
export const PUBLIC_VIEWERS_GROUP_NAME = "Public viewers";
const PUBLIC_VIEWER_MARKER_SUFFIX = ":public-v2";

export async function provisionPublicViewer(
	env: Env,
	user: Readonly<{ id: string }>
): Promise<void> {
	const marker = `${user.id}${PUBLIC_VIEWER_MARKER_SUFFIX}`;
	if (await alreadyProvisioned(env, marker)) return;

	const slug = env.DEFAULT_WORKSPACE_SLUG?.trim() || "projektor";
	const orm = drizzle(env.DB, { schema });

	const ws = await orm
		.select({ id: schema.workspaces.id })
		.from(schema.workspaces)
		.where(eq(schema.workspaces.slug, slug))
		.get();
	if (!ws) return;

	await joinWorkspace(env.DB, ws.id, user.id, "viewer", "public_viewer");

	const now = Math.floor(Date.now() / 1000);
	await orm
		.insert(schema.userGroups)
		.values({
			id: crypto.randomUUID(),
			workspaceId: ws.id,
			name: PUBLIC_VIEWERS_GROUP_NAME,
			description:
				"Anonymous PUBLIC_READ_ONLY visitors. Grant a project to this group to publish it read-only.",
			createdAt: now,
		})
		.onConflictDoNothing();
	const group = await orm
		.select({ id: schema.userGroups.id })
		.from(schema.userGroups)
		.where(
			and(
				eq(schema.userGroups.workspaceId, ws.id),
				eq(schema.userGroups.name, PUBLIC_VIEWERS_GROUP_NAME)
			)
		)
		.get();
	if (group) {
		await orm
			.insert(schema.userGroupMembers)
			.values({ groupId: group.id, userId: user.id, addedBy: user.id, addedAt: now })
			.onConflictDoNothing();
	}
	await markProvisioned(env, marker);
}
