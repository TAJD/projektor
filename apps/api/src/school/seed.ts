// Defaults the school scrum (IdeaBoost) needs on every workspace, on top of the upstream
// defaults (seedDefaultTaskStatuses / seedDefaultCustomFields). Kept in src/school/ so
// upstream merges rarely touch it. Idempotent: workspace creation and /bootstrap both call it.
import { drizzle, schema } from "@projektor/db";
import { and, eq, isNull } from "drizzle-orm";

/** A PBI or Task dropped from the sprint on purpose. Counts as neither done nor remaining. */
export const SCHOOL_DROPPED_STATUS = {
	key: "dropped",
	name: "見送り",
	category: "cancelled",
	position: 7,
} as const;

/**
 * 壁打ち中: a PBI being talked through, not yet ready to start. The team keeps it apart from
 * 着手可能 (todo), so it is a status of its own rather than a word stored beside todo.
 */
export const SCHOOL_DISCUSSING_STATUS = {
	key: "discussing",
	name: "壁打ち中",
	category: "todo",
	position: 2,
} as const;

/** Workspace-wide fields: Task estimate in hours (burndown) and PBI refinement size. */
export const SCHOOL_CUSTOM_FIELDS = [
	{ key: "estimate_hours", label: "見積もり時間", type: "number", options: null },
	{ key: "size", label: "サイズ", type: "select", options: ["S", "M", "L", "XL"] },
] as const;

export async function seedSchoolDefaults(db: D1Database, workspaceId: string): Promise<void> {
	const orm = drizzle(db, { schema });
	const now = Math.floor(Date.now() / 1000);

	// task_statuses has a unique (workspace_id, key) index, so this is a no-op once present.
	for (const status of [SCHOOL_DROPPED_STATUS, SCHOOL_DISCUSSING_STATUS]) {
		await orm
			.insert(schema.taskStatuses)
			.values({
				id: crypto.randomUUID(),
				workspaceId,
				key: status.key,
				name: status.name,
				category: status.category,
				color: null,
				position: status.position,
				isDefault: 0,
				isReviewStep: 0,
				isBacklog: 0,
			})
			.onConflictDoNothing();
	}

	// custom_field_definitions has no unique index on the key, so check first.
	for (const field of SCHOOL_CUSTOM_FIELDS) {
		const existing = await orm
			.select({ id: schema.customFieldDefinitions.id })
			.from(schema.customFieldDefinitions)
			.where(
				and(
					eq(schema.customFieldDefinitions.workspaceId, workspaceId),
					eq(schema.customFieldDefinitions.key, field.key),
					isNull(schema.customFieldDefinitions.projectId)
				)
			)
			.get();
		if (existing) continue;
		await orm.insert(schema.customFieldDefinitions).values({
			id: crypto.randomUUID(),
			workspaceId,
			projectId: null,
			key: field.key,
			label: field.label,
			type: field.type,
			options: field.options ? JSON.stringify(field.options) : null,
			createdAt: now,
		});
	}
}
