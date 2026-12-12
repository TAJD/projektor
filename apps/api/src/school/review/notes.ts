// The sprint review's notes (fork-only): 良かったこと (good), 次に変えること (change) and why a Task was
// left (reason:<task ref>), per sprint. The same fields and limits as the current board's review-notes.
// Written by the bot (copying the current board's notes) or once by a person at the review; a revision
// keeps two writers from overwriting each other. No writer name is kept.
import { ForbiddenError, ValidationError } from "../../services/errors";
import type { ServiceCtx } from "../../services/types";

export const REVIEW_REASON_MAX = 200;
export const REVIEW_REFLECTION_MAX = 1000;
export const REVIEW_FIELDS_MAX = 150;
export const REVIEW_OPS_MAX = 200;
/** good, change, or reason:<the Task's ref> (the same characters as the scrum's refs). */
export const REVIEW_FIELD = /^(?:good|change|reason:[A-Za-z0-9][A-Za-z0-9:_.\-/#]{0,79})$/;

const TABLE = `CREATE TABLE IF NOT EXISTS school_review_notes (workspace_id TEXT NOT NULL, sprint INTEGER NOT NULL, field TEXT NOT NULL, text TEXT NOT NULL, revision TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (workspace_id, sprint, field))`;
const ensure = (db: D1Database) => db.prepare(TABLE).run();

export interface ReviewNote {
	text: string;
	revision: string;
	updatedAt: number;
}
export interface NoteOp {
	op: "note";
	sprint: number;
	field: string;
	text: string;
	/** The revision the writer read ("0" = empty). Left out by the bot: its copy wins. */
	revision?: string;
}

const bad = (message: string) => new ValidationError({ formErrors: [message], fieldErrors: {} });
const limit = (field: string) =>
	field.startsWith("reason:") ? REVIEW_REASON_MAX : REVIEW_REFLECTION_MAX;
const sprintOf = (v: unknown) => {
	const n = typeof v === "string" ? Number(v) : v;
	if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > 999) throw bad("sprint: 1-999");
	return n as number;
};

export function parseNoteOps(raw: unknown): NoteOp[] {
	const ops = (raw as { ops?: unknown })?.ops;
	if (!Array.isArray(ops) || ops.length === 0 || ops.length > REVIEW_OPS_MAX)
		throw bad(`ops: 1-${REVIEW_OPS_MAX}`);
	return ops.map((o, i) => {
		const v = o as Record<string, unknown>;
		if (!v || typeof v !== "object" || Array.isArray(v)) throw bad(`ops[${i}]: object`);
		if (Object.keys(v).some((k) => !["op", "sprint", "field", "text", "revision"].includes(k)))
			throw bad(`ops[${i}]: unknown key`);
		if (v.op !== "note") throw bad(`ops[${i}].op: note`);
		if (typeof v.field !== "string" || !REVIEW_FIELD.test(v.field))
			throw bad(`ops[${i}].field: good, change or reason:<ref>`);
		if (typeof v.text !== "string" || [...v.text].length > limit(v.field))
			throw bad(`ops[${i}].text: up to ${limit(v.field)} characters`);
		if (
			v.revision !== undefined &&
			(typeof v.revision !== "string" || !/^(?:0|[a-f0-9-]{36})$/.test(v.revision))
		)
			throw bad(`ops[${i}].revision`);
		return {
			op: "note",
			sprint: sprintOf(v.sprint),
			field: v.field,
			text: v.text,
			...(v.revision !== undefined ? { revision: v.revision as string } : {}),
		};
	});
}

export async function readNotes(ctx: ServiceCtx, sprintRaw: unknown) {
	if (ctx.role === undefined) throw new ForbiddenError("Insufficient permissions");
	const sprint = sprintOf(sprintRaw);
	await ensure(ctx.db);
	const rows = await ctx.db
		.prepare(
			"SELECT field, text, revision, updated_at FROM school_review_notes WHERE workspace_id = ? AND sprint = ?"
		)
		.bind(ctx.workspaceId, sprint)
		.all<{ field: string; text: string; revision: string; updated_at: number }>();
	const notes: Record<string, ReviewNote> = {};
	for (const r of rows.results ?? [])
		notes[r.field] = { text: r.text, revision: r.revision, updatedAt: r.updated_at };
	return { sprint, notes, canWrite: ctx.role !== "viewer" };
}

export type NoteResult =
	| { field: string; sprint: number; ok: true; revision: string }
	| { field: string; sprint: number; ok: false; error: string; note?: ReviewNote };

/** Apply the ops in order. Empty text clears the field. A stale revision is a conflict (nothing written). */
export async function writeNotes(ctx: ServiceCtx, raw: unknown, now = Date.now()) {
	if (ctx.role === undefined || ctx.role === "viewer")
		throw new ForbiddenError("Insufficient permissions");
	const ops = parseNoteOps(raw);
	await ensure(ctx.db);
	const results: NoteResult[] = [];
	for (const op of ops) {
		const cur = await ctx.db
			.prepare(
				"SELECT text, revision, updated_at FROM school_review_notes WHERE workspace_id = ? AND sprint = ? AND field = ?"
			)
			.bind(ctx.workspaceId, op.sprint, op.field)
			.first<{ text: string; revision: string; updated_at: number }>();
		const base = { field: op.field, sprint: op.sprint };
		if (op.revision !== undefined && (cur?.revision ?? "0") !== op.revision) {
			results.push({
				...base,
				ok: false,
				error: "review_note_conflict",
				note: cur
					? { text: cur.text, revision: cur.revision, updatedAt: cur.updated_at }
					: { text: "", revision: "0", updatedAt: 0 },
			});
			continue;
		}
		if (op.text.trim() === "") {
			await ctx.db
				.prepare(
					"DELETE FROM school_review_notes WHERE workspace_id = ? AND sprint = ? AND field = ?"
				)
				.bind(ctx.workspaceId, op.sprint, op.field)
				.run();
			results.push({ ...base, ok: true, revision: "0" });
			continue;
		}
		if (!cur) {
			const n = await ctx.db
				.prepare(
					"SELECT COUNT(*) AS n FROM school_review_notes WHERE workspace_id = ? AND sprint = ?"
				)
				.bind(ctx.workspaceId, op.sprint)
				.first<{ n: number }>();
			if ((n?.n ?? 0) >= REVIEW_FIELDS_MAX) {
				results.push({ ...base, ok: false, error: "review_notes_full" });
				continue;
			}
		}
		if (cur?.text === op.text) {
			results.push({ ...base, ok: true, revision: cur.revision });
			continue;
		}
		const revision = crypto.randomUUID();
		await ctx.db
			.prepare(
				"INSERT INTO school_review_notes (workspace_id, sprint, field, text, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, sprint, field) DO UPDATE SET text = excluded.text, revision = excluded.revision, updated_at = excluded.updated_at"
			)
			.bind(ctx.workspaceId, op.sprint, op.field, op.text, revision, now)
			.run();
		results.push({ ...base, ok: true, revision });
	}
	return { ok: results.every((r) => r.ok), results };
}
