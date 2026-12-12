// Drizzle tables for the school daily scrum (fork-only). The SQL lives in
// packages/db/migrations/0085_school_daily.sql; these are kept here, not in
// packages/db, so upstream merges never touch them.
import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const schoolDailyMembers = sqliteTable(
	"school_daily_members",
	{
		workspaceId: text("workspace_id").notNull(),
		userId: text("user_id").notNull(),
		position: integer("position").notNull().default(0),
		callNames: text("call_names", { mode: "json" }).$type<string[]>().notNull(),
		discordId: text("discord_id"),
		avatarHash: text("avatar_hash"),
		active: integer("active").notNull().default(1),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => ({ pk: primaryKey({ columns: [t.workspaceId, t.userId] }) })
);

export const schoolDays = sqliteTable(
	"school_days",
	{
		workspaceId: text("workspace_id").notNull(),
		date: text("date").notNull(),
		school: integer("school").notNull(),
		event: text("event"),
	},
	(t) => ({ pk: primaryKey({ columns: [t.workspaceId, t.date] }) })
);

export const schoolDailyEntries = sqliteTable(
	"school_daily_entries",
	{
		workspaceId: text("workspace_id").notNull(),
		date: text("date").notNull(),
		userId: text("user_id").notNull(),
		yesterday: text("yesterday").notNull().default(""),
		today: text("today").notNull().default(""),
		blockers: text("blockers").notNull().default(""),
		absent: integer("absent").notNull().default(0),
		rev: integer("rev").notNull().default(0),
		updatedBy: text("updated_by"),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => ({ pk: primaryKey({ columns: [t.workspaceId, t.date, t.userId] }) })
);

export const schoolDailyNotes = sqliteTable(
	"school_daily_notes",
	{
		workspaceId: text("workspace_id").notNull(),
		date: text("date").notNull(),
		phase: text("phase", { enum: ["general", "teacher"] }).notNull(),
		body: text("body").notNull().default(""),
		rev: integer("rev").notNull().default(0),
		updatedBy: text("updated_by"),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => ({ pk: primaryKey({ columns: [t.workspaceId, t.date, t.phase] }) })
);
