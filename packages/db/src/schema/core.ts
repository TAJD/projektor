import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export interface WorkspaceBrand {
	displayName?: string;
	accent?: string;
	onAccent?: string;
	logoR2Key?: string;
	fontFamily?: string;
	fontUrl?: string;
}

export const workspaces = sqliteTable("workspaces", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	slug: text("slug").notNull().unique(),
	createdAt: integer("created_at").notNull(),
	brand: text("brand", { mode: "json" })
		.$type<WorkspaceBrand>()
		.notNull()
		.$defaultFn(() => ({})),
	maxTokenLifetimeDays: integer("max_token_lifetime_days").notNull().default(90),
	credentialLapseDays: integer("credential_lapse_days").notNull().default(30),
});

export const users = sqliteTable("users", {
	id: text("id").primaryKey(),
	email: text("email").notNull().unique(),
	name: text("name").notNull(),
	nameSource: text("name_source", { enum: ["fallback", "provider", "user", "skipped"] }),
	avatarUrl: text("avatar_url"),
	createdAt: integer("created_at").notNull(),
	// Last Cloudflare Access (or dev bypass) sign-in; never set by a token or OAuth grant.
	lastSignInAt: integer("last_sign_in_at"),
});

export const workspaceMembers = sqliteTable(
	"workspace_members",
	{
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		role: text("role", { enum: ["owner", "admin", "member", "viewer"] })
			.notNull()
			.default("member"),
		// Delegated project creation: owner/admin may let this member create projects
		// without granting workspace administration. Off by default.
		canCreateProjects: integer("can_create_projects", { mode: "boolean" }).notNull().default(false),
		joinedAt: integer("joined_at").notNull(),
	},
	(t) => ({
		pk: primaryKey({ columns: [t.workspaceId, t.userId] }),
	})
);

// PROJ-436: a durable record that an owner explicitly removed this user from this
// workspace, so provisioning (ADMIN_EMAILS / AUTO_JOIN_ROLE / WORKSPACE_DOMAIN_MAP) skips
// re-adding them here. Cleared by re-inviting the user to the same workspace.
export const provisioningRemovals = sqliteTable(
	"provisioning_removals",
	{
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		removedAt: integer("removed_at").notNull(),
	},
	(t) => ({
		pk: primaryKey({ columns: [t.workspaceId, t.userId] }),
	})
);

export const workspaceAccessRequests = sqliteTable("workspace_access_requests", {
	id: text("id").primaryKey(),
	workspaceId: text("workspace_id")
		.notNull()
		.references(() => workspaces.id, { onDelete: "cascade" }),
	userId: text("user_id")
		.notNull()
		.references(() => users.id, { onDelete: "cascade" }),
	status: text("status", { enum: ["pending", "approved", "rejected"] })
		.notNull()
		.default("pending"),
	message: text("message"),
	createdAt: integer("created_at").notNull(),
	reviewedBy: text("reviewed_by").references(() => users.id, { onDelete: "set null" }),
	reviewedAt: integer("reviewed_at"),
	assignedRole: text("assigned_role", { enum: ["owner", "admin", "member", "viewer"] }),
});

export const apiTokens = sqliteTable("api_tokens", {
	id: text("id").primaryKey(),
	// NULL = user-scoped token (valid across all workspaces the user is a member of)
	workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
	userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
	name: text("name").notNull(),
	tokenHash: text("token_hash").notNull().unique(),
	scopes: text("scopes", { mode: "json" }).$type<string[]>().notNull(),
	lastUsedAt: integer("last_used_at"),
	expiresAt: integer("expires_at"),
	createdAt: integer("created_at").notNull(),
});

export const enabledPlugins = sqliteTable(
	"enabled_plugins",
	{
		workspaceId: text("workspace_id")
			.notNull()
			.references(() => workspaces.id, { onDelete: "cascade" }),
		pluginId: text("plugin_id").notNull(),
		config: text("config", { mode: "json" })
			.$type<Record<string, unknown>>()
			.notNull()
			.$defaultFn(() => ({})),
		enabledAt: integer("enabled_at").notNull(),
	},
	(t) => ({
		pk: primaryKey({ columns: [t.workspaceId, t.pluginId] }),
	})
);
