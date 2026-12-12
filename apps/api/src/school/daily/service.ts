// The school daily scrum (fork-only): what the daily screen reads and writes.
// Every query is scoped by ctx.workspaceId. The sprint, its tasks and the work trace are
// read from Projektor's own records (sprints, issues, issue_assignees, activity) and only
// from projects the caller can see.
import { drizzle, schema } from "@projektor/db";
import { and, asc, desc, eq, gte, inArray, lt, ne } from "drizzle-orm";
import { isWorkspaceAdmin, visibleProjectIds } from "../../services/access";
import {
	ConflictError,
	ForbiddenError,
	NotFoundError,
	ValidationError,
} from "../../services/errors";
import { inChunks } from "../../services/sql";
import type { ServiceCtx } from "../../services/types";
import {
	addDays,
	isSchoolDay,
	jstDate,
	jstStartUnix,
	type KnownDays,
	previousSchoolDay,
	sprintDay,
	validDate,
} from "./calendar";
import { schoolDailyEntries, schoolDailyMembers, schoolDailyNotes, schoolDays } from "./schema";

export const FIELDS = ["yesterday", "today", "blockers"] as const;
export type Field = (typeof FIELDS)[number];
export const FIELD_MAX = 2000;
export const NOTE_MAX = 4000;
export const CALL_NAMES_MAX = 8; // the same as the current board
export const CALL_NAME_MAX = 20;
export const DAYS_PER_WRITE_MAX = 400;
export const AVATAR_MAX_BYTES = 64 * 1024;
export const NOTE_PHASES = ["general", "teacher"] as const;
export type NotePhase = (typeof NOTE_PHASES)[number];

const invalid = (field: string, message: string) =>
	new ValidationError({ formErrors: [], fieldErrors: { [field]: [message] } });

export interface DailyMember {
	userId: string;
	name: string;
	callNames: string[];
	avatar: string | null;
}
export interface DailyEntry {
	yesterday: string;
	today: string;
	blockers: string;
	absent: boolean;
	rev: number;
	updatedAt: number;
}
export interface DailyTask {
	id: string;
	ref: string;
	title: string;
	status: string;
	statusCategory: string;
	parentTitle: string | null;
}
export interface DailyTrace {
	issueId: string;
	ref: string;
	title: string;
	change: string;
	at: number;
}
export interface DailyView {
	date: string;
	today: string;
	schoolDay: boolean;
	event: string | null;
	previousDate: string | null;
	project: { id: string; key: string; name: string } | null;
	sprint: {
		id: string;
		name: string;
		goal: string | null;
		day: number | null;
		total: number | null;
	} | null;
	members: DailyMember[];
	entries: Record<string, DailyEntry>;
	previous: Record<string, { today: string; blockers: string }>;
	notes: Record<NotePhase, { body: string; rev: number }>;
	tasks: Record<string, DailyTask[]>;
	trace: Record<string, DailyTrace[]>;
	canWrite: boolean;
}

function canWrite(ctx: ServiceCtx) {
	return ctx.role !== undefined && ctx.role !== "viewer";
}
function requireWriter(ctx: ServiceCtx) {
	if (!canWrite(ctx)) throw new ForbiddenError("Insufficient permissions");
}
function requireAdmin(ctx: ServiceCtx) {
	if (!isWorkspaceAdmin(ctx.role)) throw new ForbiddenError("Insufficient permissions");
}

/** Multi-line text: keep newlines and tabs, blank other control characters, trim. */
export function cleanText(value: unknown, max: number, field: string): string {
	if (typeof value !== "string") throw invalid(field, "must be a string");
	const text = value
		.replace(/\r\n?/g, "\n")
		// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
		.replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, " ")
		.replace(/[ \t]+$/gm, "")
		.trim();
	if ([...text].length > max) throw invalid(field, `at most ${max} characters`);
	return text;
}

export function cleanCallNames(value: unknown): string[] {
	if (!Array.isArray(value)) throw invalid("callNames", "must be an array of strings");
	const out: string[] = [];
	for (const v of value) {
		if (typeof v !== "string") throw invalid("callNames", "must be an array of strings");
		// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
		const name = v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
		if (!name) continue;
		if ([...name].length > CALL_NAME_MAX)
			throw invalid("callNames", `each at most ${CALL_NAME_MAX} characters`);
		if (!out.includes(name)) out.push(name);
	}
	if (out.length > CALL_NAMES_MAX) throw invalid("callNames", `at most ${CALL_NAMES_MAX} names`);
	return out;
}

async function knownDays(ctx: ServiceCtx, from: string, to: string): Promise<KnownDays> {
	const orm = drizzle(ctx.db);
	const rows = await orm
		.select()
		.from(schoolDays)
		.where(
			and(
				eq(schoolDays.workspaceId, ctx.workspaceId),
				gte(schoolDays.date, from),
				lt(schoolDays.date, addDays(to, 1))
			)
		)
		.all();
	return new Map(rows.map((r) => [r.date, { school: r.school === 1, event: r.event }]));
}

/**
 * A daily member who has no Laminar account (yet): "gh:<GitHub login>", the key the current board's
 * roster uses. The login stays in D1 only. Members with an account use their user id.
 */
export const LOGIN_MEMBER = /^gh:[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i;

/** The daily's members, in speaking order. Falls back to every workspace member by name. */
export async function dailyMembers(ctx: ServiceCtx): Promise<DailyMember[]> {
	const orm = drizzle(ctx.db, { schema });
	const joined = await orm
		.select({
			userId: schoolDailyMembers.userId,
			callNames: schoolDailyMembers.callNames,
			avatarHash: schoolDailyMembers.avatarHash,
			name: schema.users.name,
			member: schema.workspaceMembers.userId,
		})
		.from(schoolDailyMembers)
		.leftJoin(
			schema.workspaceMembers,
			and(
				eq(schema.workspaceMembers.userId, schoolDailyMembers.userId),
				eq(schema.workspaceMembers.workspaceId, schoolDailyMembers.workspaceId)
			)
		)
		.leftJoin(schema.users, eq(schema.users.id, schoolDailyMembers.userId))
		.where(
			and(eq(schoolDailyMembers.workspaceId, ctx.workspaceId), eq(schoolDailyMembers.active, 1))
		)
		.orderBy(asc(schoolDailyMembers.position), asc(schoolDailyMembers.userId))
		.all();
	// An account that left the workspace drops out; a login member stays.
	const rows = joined
		.filter((r) => r.member !== null || LOGIN_MEMBER.test(r.userId))
		.map((r) => ({ ...r, name: r.name ?? r.userId.slice(3) }));
	if (rows.length > 0)
		return rows.map((r) => ({
			userId: r.userId,
			name: r.callNames[0] ?? r.name,
			callNames: r.callNames,
			avatar: r.avatarHash ? avatarUrl(ctx, r.userId, r.avatarHash) : null,
		}));
	const all = await orm
		.select({ userId: schema.users.id, name: schema.users.name })
		.from(schema.workspaceMembers)
		.innerJoin(schema.users, eq(schema.users.id, schema.workspaceMembers.userId))
		.where(eq(schema.workspaceMembers.workspaceId, ctx.workspaceId))
		.orderBy(asc(schema.users.name))
		.limit(30)
		.all();
	return all.map((r) => ({ userId: r.userId, name: r.name, callNames: [], avatar: null }));
}

function avatarUrl(ctx: ServiceCtx, userId: string, hash: string) {
	const ws = encodeURIComponent(ctx.workspaceSlug ?? "");
	return `/api/school/daily/avatars/${encodeURIComponent(userId)}?workspace=${ws}&v=${encodeURIComponent(hash)}`;
}

/** The project the daily follows: the one asked for, or the visible project with the newest active sprint. */
async function dailyProject(ctx: ServiceCtx, projectId: string | undefined) {
	const orm = drizzle(ctx.db, { schema });
	const visible = await visibleProjectIds(ctx);
	if (projectId !== undefined) {
		if (!visible.includes(projectId)) throw new NotFoundError("Project not found");
	}
	const candidates = projectId !== undefined ? [projectId] : visible;
	if (candidates.length === 0) return { project: null, sprint: null };
	const sprints = await inChunks(candidates, (chunk) =>
		orm
			.select()
			.from(schema.sprints)
			.where(
				and(
					eq(schema.sprints.workspaceId, ctx.workspaceId),
					eq(schema.sprints.status, "active"),
					inArray(schema.sprints.projectId, chunk)
				)
			)
			.orderBy(desc(schema.sprints.startDate))
			.all()
	);
	sprints.sort((a, b) => (b.startDate ?? 0) - (a.startDate ?? 0));
	const sprint = sprints[0] ?? null;
	const pid = sprint?.projectId ?? projectId;
	if (!pid) return { project: null, sprint: null };
	const project = await orm
		.select({ id: schema.projects.id, key: schema.projects.key, name: schema.projects.name })
		.from(schema.projects)
		.where(and(eq(schema.projects.id, pid), eq(schema.projects.workspaceId, ctx.workspaceId)))
		.get();
	return { project: project ?? null, sprint };
}

async function sprintTasks(
	ctx: ServiceCtx,
	sprintId: string,
	projectKey: string,
	memberIds: string[]
): Promise<Record<string, DailyTask[]>> {
	const orm = drizzle(ctx.db, { schema });
	const out: Record<string, DailyTask[]> = {};
	if (memberIds.length === 0) return out;
	const rows = await inChunks(memberIds, (chunk) =>
		orm
			.select({
				userId: schema.issueAssignees.userId,
				id: schema.issues.id,
				number: schema.issues.number,
				title: schema.issues.title,
				status: schema.issues.status,
				statusCategory: schema.issues.statusCategory,
				parentId: schema.issues.parentId,
			})
			.from(schema.issueAssignees)
			.innerJoin(schema.issues, eq(schema.issues.id, schema.issueAssignees.issueId))
			.where(
				and(
					eq(schema.issueAssignees.workspaceId, ctx.workspaceId),
					eq(schema.issues.workspaceId, ctx.workspaceId),
					eq(schema.issues.sprintId, sprintId),
					ne(schema.issues.status, "cancelled"),
					inArray(schema.issueAssignees.userId, chunk)
				)
			)
			.orderBy(asc(schema.issues.number))
			.all()
	);
	const parentIds = [...new Set(rows.map((r) => r.parentId).filter((p): p is string => !!p))];
	const parents = new Map<string, string>();
	for (const p of await inChunks(parentIds, (chunk) =>
		orm
			.select({ id: schema.issues.id, title: schema.issues.title })
			.from(schema.issues)
			.where(and(eq(schema.issues.workspaceId, ctx.workspaceId), inArray(schema.issues.id, chunk)))
			.all()
	))
		parents.set(p.id, p.title);
	for (const r of rows) {
		const list = out[r.userId] ?? [];
		list.push({
			id: r.id,
			ref: `${projectKey}-${r.number}`,
			title: r.title,
			status: r.status,
			statusCategory: r.statusCategory,
			parentTitle: r.parentId ? (parents.get(r.parentId) ?? null) : null,
		});
		out[r.userId] = list;
	}
	return out;
}

/** What each member changed on the project's issues between the previous school day and `date` (JST). */
async function workTrace(
	ctx: ServiceCtx,
	projectId: string,
	projectKey: string,
	memberIds: string[],
	from: string,
	date: string
): Promise<Record<string, DailyTrace[]>> {
	const orm = drizzle(ctx.db, { schema });
	const out: Record<string, DailyTrace[]> = {};
	if (memberIds.length === 0) return out;
	const rows = await inChunks(memberIds, (chunk) =>
		orm
			.select({
				actorId: schema.activity.actorId,
				issueId: schema.issues.id,
				number: schema.issues.number,
				title: schema.issues.title,
				action: schema.activity.action,
				diff: schema.activity.diff,
				at: schema.activity.createdAt,
			})
			.from(schema.activity)
			.innerJoin(schema.issues, eq(schema.issues.id, schema.activity.entityId))
			.where(
				and(
					eq(schema.activity.workspaceId, ctx.workspaceId),
					eq(schema.activity.entityType, "issue"),
					eq(schema.issues.workspaceId, ctx.workspaceId),
					eq(schema.issues.projectId, projectId),
					gte(schema.activity.createdAt, jstStartUnix(from)),
					lt(schema.activity.createdAt, jstStartUnix(addDays(date, 1))),
					inArray(schema.activity.actorId, chunk)
				)
			)
			.orderBy(asc(schema.activity.createdAt))
			.limit(400)
			.all()
	);
	for (const r of rows) {
		if (!r.actorId) continue;
		const change =
			r.action === "created"
				? "created"
				: typeof r.diff?.status === "string"
					? `status:${r.diff.status}`
					: r.action;
		const list = out[r.actorId] ?? [];
		// One line per issue and change, newest wins.
		const same = list.findIndex((t) => t.issueId === r.issueId && t.change === change);
		if (same >= 0) list.splice(same, 1);
		list.push({
			issueId: r.issueId,
			ref: `${projectKey}-${r.number}`,
			title: r.title,
			change,
			at: r.at,
		});
		out[r.actorId] = list.slice(-12);
	}
	return out;
}

export async function getDaily(
	ctx: ServiceCtx,
	input: { date?: string; projectId?: string },
	now = Date.now()
): Promise<DailyView> {
	const today = jstDate(now);
	const date = input.date ?? today;
	if (!validDate(date)) throw invalid("date", "must be YYYY-MM-DD");
	const known = await knownDays(ctx, addDays(date, -200), addDays(date, 200));
	const previousDate = previousSchoolDay(known, date);
	const orm = drizzle(ctx.db);
	const [members, { project, sprint }] = await Promise.all([
		dailyMembers(ctx),
		dailyProject(ctx, input.projectId),
	]);
	const memberIds = members.map((m) => m.userId);
	const [entryRows, prevRows, noteRows] = await Promise.all([
		orm
			.select()
			.from(schoolDailyEntries)
			.where(
				and(eq(schoolDailyEntries.workspaceId, ctx.workspaceId), eq(schoolDailyEntries.date, date))
			)
			.all(),
		previousDate
			? orm
					.select()
					.from(schoolDailyEntries)
					.where(
						and(
							eq(schoolDailyEntries.workspaceId, ctx.workspaceId),
							eq(schoolDailyEntries.date, previousDate)
						)
					)
					.all()
			: Promise.resolve([]),
		orm
			.select()
			.from(schoolDailyNotes)
			.where(
				and(eq(schoolDailyNotes.workspaceId, ctx.workspaceId), eq(schoolDailyNotes.date, date))
			)
			.all(),
	]);
	const entries: Record<string, DailyEntry> = {};
	for (const r of entryRows)
		entries[r.userId] = {
			yesterday: r.yesterday,
			today: r.today,
			blockers: r.blockers,
			absent: r.absent === 1,
			rev: r.rev,
			updatedAt: r.updatedAt,
		};
	const previous: DailyView["previous"] = {};
	for (const r of prevRows) previous[r.userId] = { today: r.today, blockers: r.blockers };
	const notes: DailyView["notes"] = {
		general: { body: "", rev: 0 },
		teacher: { body: "", rev: 0 },
	};
	for (const r of noteRows) notes[r.phase] = { body: r.body, rev: r.rev };
	const tasks = sprint && project ? await sprintTasks(ctx, sprint.id, project.key, memberIds) : {};
	const trace =
		project && previousDate
			? await workTrace(ctx, project.id, project.key, memberIds, previousDate, date)
			: {};
	const pos = sprint ? sprintDay(known, sprint, date) : null;
	return {
		date,
		today,
		schoolDay: isSchoolDay(known, date),
		event: known.get(date)?.event ?? null,
		previousDate,
		project,
		sprint: sprint
			? {
					id: sprint.id,
					name: sprint.name,
					goal: sprint.goal,
					day: pos?.day ?? null,
					total: pos?.total ?? null,
				}
			: null,
		members,
		entries,
		previous,
		notes,
		tasks,
		trace,
		canWrite: canWrite(ctx),
	};
}

export async function putEntry(
	ctx: ServiceCtx,
	input: { date: unknown; userId: unknown; rev: unknown; fields: unknown }
): Promise<DailyEntry> {
	requireWriter(ctx);
	if (!validDate(input.date)) throw invalid("date", "must be YYYY-MM-DD");
	if (typeof input.userId !== "string" || !input.userId) throw invalid("userId", "required");
	if (!Number.isSafeInteger(input.rev) || (input.rev as number) < 0)
		throw invalid("rev", "must be the entry's rev");
	if (!input.fields || typeof input.fields !== "object") throw invalid("fields", "required");
	const fields = input.fields as Record<string, unknown>;
	const patch: Partial<Record<Field, string>> & { absent?: number } = {};
	for (const f of FIELDS)
		if (fields[f] !== undefined) patch[f] = cleanText(fields[f], FIELD_MAX, f);
	if (fields.absent !== undefined) {
		if (typeof fields.absent !== "boolean") throw invalid("absent", "must be a boolean");
		patch.absent = fields.absent ? 1 : 0;
	}
	const members = await dailyMembers(ctx);
	if (!members.some((m) => m.userId === input.userId))
		throw invalid("userId", "not a daily member");
	const orm = drizzle(ctx.db);
	const date = input.date;
	const userId = input.userId;
	const rev = input.rev as number;
	const now = Math.floor(Date.now() / 1000);
	const where = and(
		eq(schoolDailyEntries.workspaceId, ctx.workspaceId),
		eq(schoolDailyEntries.date, date),
		eq(schoolDailyEntries.userId, userId)
	);
	if (rev === 0) {
		const inserted = await orm
			.insert(schoolDailyEntries)
			.values({
				workspaceId: ctx.workspaceId,
				date,
				userId,
				...patch,
				rev: 1,
				updatedBy: ctx.userId,
				updatedAt: now,
			})
			.onConflictDoNothing()
			.returning()
			.all();
		if (inserted.length === 0) throw new ConflictError("Entry changed on another screen");
		return toEntry(inserted[0]);
	}
	const updated = await orm
		.update(schoolDailyEntries)
		.set({ ...patch, rev: rev + 1, updatedBy: ctx.userId, updatedAt: now })
		.where(and(where, eq(schoolDailyEntries.rev, rev)))
		.returning()
		.all();
	if (updated.length === 0) throw new ConflictError("Entry changed on another screen");
	return toEntry(updated[0]);
}

function toEntry(r: typeof schoolDailyEntries.$inferSelect): DailyEntry {
	return {
		yesterday: r.yesterday,
		today: r.today,
		blockers: r.blockers,
		absent: r.absent === 1,
		rev: r.rev,
		updatedAt: r.updatedAt,
	};
}

export async function putNote(
	ctx: ServiceCtx,
	input: { date: unknown; phase: unknown; rev: unknown; body: unknown }
): Promise<{ body: string; rev: number }> {
	requireWriter(ctx);
	if (!validDate(input.date)) throw invalid("date", "must be YYYY-MM-DD");
	if (!NOTE_PHASES.includes(input.phase as NotePhase)) throw invalid("phase", "general or teacher");
	if (!Number.isSafeInteger(input.rev) || (input.rev as number) < 0)
		throw invalid("rev", "must be the note's rev");
	const body = cleanText(input.body, NOTE_MAX, "body");
	const orm = drizzle(ctx.db);
	const rev = input.rev as number;
	const now = Math.floor(Date.now() / 1000);
	const key = { workspaceId: ctx.workspaceId, date: input.date, phase: input.phase as NotePhase };
	const rows =
		rev === 0
			? await orm
					.insert(schoolDailyNotes)
					.values({ ...key, body, rev: 1, updatedBy: ctx.userId, updatedAt: now })
					.onConflictDoNothing()
					.returning()
					.all()
			: await orm
					.update(schoolDailyNotes)
					.set({ body, rev: rev + 1, updatedBy: ctx.userId, updatedAt: now })
					.where(
						and(
							eq(schoolDailyNotes.workspaceId, key.workspaceId),
							eq(schoolDailyNotes.date, key.date),
							eq(schoolDailyNotes.phase, key.phase),
							eq(schoolDailyNotes.rev, rev)
						)
					)
					.returning()
					.all();
	if (rows.length === 0) throw new ConflictError("Note changed on another screen");
	return { body: rows[0].body, rev: rows[0].rev };
}

/** Admin (or an admin's agent token): set one member's place in the daily. */
export async function putMember(
	ctx: ServiceCtx,
	userId: string,
	input: { position?: unknown; callNames?: unknown; discordId?: unknown; active?: unknown }
) {
	requireAdmin(ctx);
	const orm = drizzle(ctx.db, { schema });
	if (!LOGIN_MEMBER.test(userId)) {
		const member = await orm
			.select({ userId: schema.workspaceMembers.userId })
			.from(schema.workspaceMembers)
			.where(
				and(
					eq(schema.workspaceMembers.workspaceId, ctx.workspaceId),
					eq(schema.workspaceMembers.userId, userId)
				)
			)
			.get();
		if (!member) throw new NotFoundError("Member not found");
	}
	const set: Partial<typeof schoolDailyMembers.$inferInsert> = {};
	if (input.position !== undefined) {
		if (!Number.isSafeInteger(input.position)) throw invalid("position", "must be an integer");
		set.position = input.position as number;
	}
	if (input.callNames !== undefined) set.callNames = cleanCallNames(input.callNames);
	if (input.discordId !== undefined) {
		if (
			input.discordId !== null &&
			(typeof input.discordId !== "string" || !/^\d{5,25}$/.test(input.discordId))
		)
			throw invalid("discordId", "a Discord user id (digits) or null");
		set.discordId = input.discordId as string | null;
	}
	if (input.active !== undefined) {
		if (typeof input.active !== "boolean") throw invalid("active", "must be a boolean");
		set.active = input.active ? 1 : 0;
	}
	const now = Math.floor(Date.now() / 1000);
	await orm
		.insert(schoolDailyMembers)
		.values({ workspaceId: ctx.workspaceId, userId, callNames: [], updatedAt: now, ...set })
		.onConflictDoUpdate({
			target: [schoolDailyMembers.workspaceId, schoolDailyMembers.userId],
			set: { ...set, updatedAt: now },
		})
		.run();
	return { ok: true as const };
}

/** Admin: write the school calendar, one row per date (school day or not, plus an event label). */
export async function putDays(ctx: ServiceCtx, input: unknown) {
	requireAdmin(ctx);
	if (!Array.isArray(input) || input.length === 0 || input.length > DAYS_PER_WRITE_MAX)
		throw invalid("days", `1 to ${DAYS_PER_WRITE_MAX} days`);
	const rows = input.map((d, i) => {
		const day = d as { date?: unknown; school?: unknown; event?: unknown };
		if (!validDate(day.date)) throw invalid(`days.${i}.date`, "must be YYYY-MM-DD");
		if (typeof day.school !== "boolean") throw invalid(`days.${i}.school`, "must be a boolean");
		const event =
			day.event === undefined || day.event === null
				? null
				: cleanText(day.event, 24, `days.${i}.event`) || null;
		return { workspaceId: ctx.workspaceId, date: day.date, school: day.school ? 1 : 0, event };
	});
	const orm = drizzle(ctx.db);
	const stmts = rows.map((r) =>
		orm
			.insert(schoolDays)
			.values(r)
			.onConflictDoUpdate({
				target: [schoolDays.workspaceId, schoolDays.date],
				set: { school: r.school, event: r.event },
			})
	);
	for (let i = 0; i < stmts.length; i += 50) {
		const batch = stmts.slice(i, i + 50);
		await orm.batch(batch as [(typeof batch)[0], ...typeof batch]);
	}
	return { ok: true as const, count: rows.length };
}

function avatarKey(ctx: ServiceCtx, userId: string) {
	return `school/daily/avatars/${ctx.workspaceId}/${userId}.webp`;
}

/** Admin: store a member's Discord avatar (WebP bytes, already resized by the sync). */
export async function putAvatar(ctx: ServiceCtx, userId: string, bytes: ArrayBuffer) {
	requireAdmin(ctx);
	if (bytes.byteLength === 0 || bytes.byteLength > AVATAR_MAX_BYTES)
		throw invalid("avatar", `1 to ${AVATAR_MAX_BYTES} bytes`);
	const head = new Uint8Array(bytes.slice(0, 12));
	const riff = String.fromCharCode(...head.slice(0, 4));
	const webp = String.fromCharCode(...head.slice(8, 12));
	if (riff !== "RIFF" || webp !== "WEBP") throw invalid("avatar", "must be WebP");
	const orm = drizzle(ctx.db);
	const row = await orm
		.select({ userId: schoolDailyMembers.userId })
		.from(schoolDailyMembers)
		.where(
			and(
				eq(schoolDailyMembers.workspaceId, ctx.workspaceId),
				eq(schoolDailyMembers.userId, userId)
			)
		)
		.get();
	if (!row) throw new NotFoundError("Member not found");
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	const hash = [...new Uint8Array(digest).slice(0, 8)]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
	await ctx.r2.put(avatarKey(ctx, userId), bytes, { httpMetadata: { contentType: "image/webp" } });
	await orm
		.update(schoolDailyMembers)
		.set({ avatarHash: hash, updatedAt: Math.floor(Date.now() / 1000) })
		.where(
			and(
				eq(schoolDailyMembers.workspaceId, ctx.workspaceId),
				eq(schoolDailyMembers.userId, userId)
			)
		)
		.run();
	return { ok: true as const, hash };
}

export async function getAvatar(ctx: ServiceCtx, userId: string) {
	const orm = drizzle(ctx.db);
	const row = await orm
		.select({ hash: schoolDailyMembers.avatarHash })
		.from(schoolDailyMembers)
		.where(
			and(
				eq(schoolDailyMembers.workspaceId, ctx.workspaceId),
				eq(schoolDailyMembers.userId, userId)
			)
		)
		.get();
	if (!row?.hash) throw new NotFoundError("Avatar not found");
	const obj = await ctx.r2.get(avatarKey(ctx, userId));
	if (!obj) throw new NotFoundError("Avatar not found");
	return { hash: row.hash, body: obj.body };
}
