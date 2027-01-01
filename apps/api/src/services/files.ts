import { wikiPagePath } from "../lib/urls";
import {
	CreateLinkAttachmentSchema,
	DeleteAttachmentSchema,
	GetAttachmentSchema,
	ListAttachmentsSchema,
	RecordFileUploadSchema,
} from "../schemas/files";
import {
	canWriteProject,
	effectiveProjectRole,
	isWorkspaceAdmin,
	visibleProjectSqlFragment,
} from "./access";
import {
	ForbiddenError,
	NotFoundError,
	PayloadTooLargeError,
	UnsupportedMediaTypeError,
	ValidationError,
} from "./errors";
import { ISSUE_REF_PATTERN, resolveVisibleIssueIdParam } from "./issue-ref";
import type { ServiceCtx } from "./types";
import * as wikiService from "./wiki";

// PROJ-425: attachment entityIds aren't required to reference an existing issue/wiki page
// row (they're free-floating metadata keyed by entity_type/entity_id). Where there is no
// row there is no project role to ask about, so the workspace role decides.
function requireAttachmentWrite(ctx: ServiceCtx): void {
	if (ctx.role === "viewer") throw new ForbiddenError("Insufficient permissions");
}

// PROJ-639: nothing resolved an attachment to the project it hangs off, so project
// visibility was never consulted on any attachment path. Workspace membership alone got
// you the filename, size and *bytes* of every attachment in the workspace, including
// those on issues and wiki pages in projects you hold no grant on.
//
// entity_id is deliberately not a foreign key (see requireAttachmentWrite), so it can
// reference a row that does not exist. The guard is therefore "no resolvable owning row
// is invisible" rather than "the owning row is visible": an unresolvable entity_id has no
// project and so nothing to authorise, and stays workspace-scoped exactly as before.
// Inverting that — requiring a visible owner — would make every free-floating attachment
// vanish from its own uploader's view. Wiki pages with a null project_id are
// workspace-level and visible to every member.
//
// Queries applying this must alias `attachments` as `a`. Returns null for workspace
// owner/admin, who see every project.
function ownerVisibleFilter(ctx: ServiceCtx): { sql: string; params: unknown[] } | null {
	const issue = visibleProjectSqlFragment(ctx, "i.project_id");
	const page = visibleProjectSqlFragment(ctx, "p.project_id");
	if (!issue || !page) return null;
	return {
		sql: `NOT EXISTS (SELECT 1 FROM issues i
		        WHERE a.entity_type = 'issue' AND i.id = a.entity_id AND NOT ${issue.sql})
		      AND NOT EXISTS (SELECT 1 FROM wiki_pages p
		        WHERE a.entity_type = 'wiki_page' AND p.id = a.entity_id AND NOT ${page.sql})`,
		params: [...issue.params, ...page.params],
	};
}

/**
 * PROJ-959: an attachment's owner is stored by UUID, but callers may name an issue by its
 * ref ("PROJ-42"). Resolve before anything reads or writes, so the stored entity_id is
 * always the canonical UUID and list/create agree on it. Wiki pages pass through as-is.
 *
 * `lenient` (the read path): an unknown ref falls through unchanged instead of throwing.
 * No stored entity_id can equal a ref, so the listing is simply empty — the same answer an
 * issue the caller can't see already gets (ownerVisibleFilter), so the response can't be
 * used to tell "doesn't exist" from "exists in a project you were never granted".
 */
async function resolveEntityId(
	ctx: ServiceCtx,
	entityType: "issue" | "wiki_page",
	entityId: string,
	lenient = false
): Promise<string> {
	if (entityType !== "issue" || !ISSUE_REF_PATTERN.test(entityId)) return entityId;
	try {
		return await resolveVisibleIssueIdParam(ctx, entityId);
	} catch (e) {
		if (lenient && e instanceof NotFoundError) return entityId;
		throw e;
	}
}

/**
 * Read-side twin of `ownerVisibleFilter` for the write paths, which are keyed by
 * (entityType, entityId) rather than by attachment id. Resolves the owning row's project
 * and requires the caller both to see it and to hold write rights inside it — planting an
 * attachment on an issue in a project you were never granted is the write-side half of
 * the same hole. An entity_id that resolves to nothing falls to `requireAttachmentWrite`.
 *
 * PROJ-1233: an entity the caller can't see answers exactly like one that doesn't exist. A
 * "new" target is caller-supplied, so a viewer gets that answer for an unknown id too.
 */
async function assertEntityWritable(
	ctx: ServiceCtx,
	entityType: "issue" | "wiki_page",
	entityId: string,
	target: "new" | "existing"
): Promise<void> {
	const table = entityType === "issue" ? "issues" : "wiki_pages";
	const row = await ctx.db
		.prepare(`SELECT project_id FROM ${table} WHERE id = ? AND workspace_id = ?`)
		.bind(entityId, ctx.workspaceId)
		.first<{ project_id: string | null }>();

	if (!row) {
		if (target === "new" && ctx.role === "viewer") throw new NotFoundError("Not found");
		return requireAttachmentWrite(ctx);
	}
	if (row.project_id === null) {
		if (!isWorkspaceAdmin(ctx.role)) throw new NotFoundError("Not found");
		return;
	}
	const role = await effectiveProjectRole(ctx, row.project_id);
	if (role === null) throw new NotFoundError("Not found");
	if (!canWriteProject(role)) throw new ForbiddenError("Insufficient permissions");
}

export interface AttachmentDto {
	id: string;
	kind: "file" | "wiki_ref" | "url";
	filename: string;
	contentType: string;
	size: number;
	url: string | null;
	createdAt: number;
	wikiPage: { id: string; title: string | null; url: string } | null;
}

// Only these types may render inline in the browser; everything else forces download.
// SVG is intentionally excluded (script execution risk).
export const INLINE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export const MAX_UPLOAD_SIZE = 50 * 1024 * 1024; // 50 MB

// file.type is supplied by the client and can be spoofed; this allowlist prevents accidental
// or casual abuse but is not a hard security boundary on its own.
const ALLOWED_UPLOAD_TYPES = new Set([
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
	"image/svg+xml",
	"application/pdf",
	"text/plain",
	"text/markdown",
	"text/csv",
	"application/zip",
	"application/json",
]);

interface AttachmentRow {
	id: string;
	kind: "file" | "wiki_ref" | "url";
	filename: string;
	content_type: string;
	size: number;
	url: string | null;
	created_at: number;
	wiki_page_id: string | null;
	wiki_page_slug: string | null;
	wiki_page_title: string | null;
	wiki_page_project_id: string | null;
}

function toDto(r: AttachmentRow): AttachmentDto {
	return {
		id: r.id,
		kind: r.kind,
		filename: r.filename,
		contentType: r.content_type,
		size: r.size,
		url: r.url,
		createdAt: r.created_at,
		wikiPage:
			r.kind === "wiki_ref" && r.wiki_page_id
				? {
						id: r.wiki_page_id,
						title: r.wiki_page_title,
						url: wikiPagePath(r.wiki_page_slug ?? ""),
					}
				: null,
	};
}

export async function listAttachments(ctx: ServiceCtx, input: unknown): Promise<AttachmentDto[]> {
	const parsed = ListAttachmentsSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { entityType } = parsed.data;
	const entityId = await resolveEntityId(ctx, entityType, parsed.data.entityId, true);

	// PROJ-311/PROJ-407: a page outside the caller's visibility joins to nothing, so the
	// row lists as an unavailable wiki_ref rather than leaking the page's title.
	const visible = visibleProjectSqlFragment(ctx, "w.project_id");
	const joinCond = visible
		? `w.id = a.linked_wiki_page_id AND w.deleted_at IS NULL AND ${visible.sql}`
		: "w.id = a.linked_wiki_page_id AND w.deleted_at IS NULL";

	const owner = ownerVisibleFilter(ctx);

	const rows = await ctx.db
		.prepare(
			`SELECT a.id, a.kind, a.filename, a.content_type, a.size, a.url, a.created_at,
	            w.id AS wiki_page_id, w.slug AS wiki_page_slug, w.title AS wiki_page_title,
	            w.project_id AS wiki_page_project_id
	     FROM attachments a
	     LEFT JOIN wiki_pages w ON ${joinCond}
	     WHERE a.workspace_id = ? AND a.entity_type = ? AND a.entity_id = ?
	       ${owner ? `AND ${owner.sql}` : ""}
	     ORDER BY a.created_at ASC`
		)
		.bind(
			...(visible ? visible.params : []),
			ctx.workspaceId,
			entityType,
			entityId,
			...(owner ? owner.params : [])
		)
		.all<AttachmentRow>();

	return (rows.results ?? []).map(toDto);
}

export async function createLinkAttachment(
	ctx: ServiceCtx,
	input: unknown
): Promise<{ id: string; kind: "wiki_ref" | "url" }> {
	const parsed = CreateLinkAttachmentSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const data = parsed.data;

	const entityId = await resolveEntityId(ctx, data.entityType, data.entityId);
	await assertEntityWritable(ctx, data.entityType, entityId, "new");

	if (data.kind === "wiki_ref") {
		// PROJ-311: readWikiPage enforces project-grant visibility, not just existence —
		// a page in a project the caller can't see 404s the same as a nonexistent one.
		await wikiService.readWikiPage(ctx, data.wikiPageId);
	}

	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);

	await ctx.db
		.prepare(
			`INSERT INTO attachments
	       (id, workspace_id, kind, r2_key, filename, content_type, size, url, linked_wiki_page_id,
	        entity_type, entity_id, created_by_id, created_at)
	     VALUES (?, ?, ?, '', ?, '', 0, ?, ?, ?, ?, ?, ?)`
		)
		.bind(
			id,
			ctx.workspaceId,
			data.kind,
			data.kind === "url" ? (data.label ?? "") : "",
			data.kind === "url" ? data.url : null,
			data.kind === "wiki_ref" ? data.wikiPageId : null,
			data.entityType,
			entityId,
			ctx.userId,
			now
		)
		.run();

	return { id, kind: data.kind };
}

// Resolve the per-workspace storage quota from env (STORAGE_QUOTA_BYTES), falling
// back to the default for unset/invalid/non-positive values.
const DEFAULT_STORAGE_QUOTA_BYTES = 1024 * 1024 * 1024; // 1 GiB per workspace

export function storageQuotaBytes(env: Readonly<{ STORAGE_QUOTA_BYTES?: string }>): number {
	const n = Number(env.STORAGE_QUOTA_BYTES);
	return Number.isFinite(n) && n > 0 ? n : DEFAULT_STORAGE_QUOTA_BYTES;
}

async function workspaceStorageUsageBytes(ctx: ServiceCtx): Promise<number> {
	const row = await ctx.db
		.prepare("SELECT COALESCE(SUM(size), 0) AS total FROM attachments WHERE workspace_id = ?")
		.bind(ctx.workspaceId)
		.first<{ total: number }>();
	return row?.total ?? 0;
}

/** Checks target access, size, type and quota before any bytes are stored. */
export async function assertUploadAllowed(
	ctx: ServiceCtx,
	params: Readonly<{
		entityType: "issue" | "wiki_page";
		entityId: string;
		size: number;
		contentType: string;
		quotaBytes?: number;
	}>
): Promise<void> {
	const entityId = await resolveEntityId(ctx, params.entityType, params.entityId);
	await assertEntityWritable(ctx, params.entityType, entityId, "new");
	if (params.size > MAX_UPLOAD_SIZE) {
		throw new PayloadTooLargeError("File too large (max 50 MB)");
	}
	if (!params.contentType || !ALLOWED_UPLOAD_TYPES.has(params.contentType)) {
		throw new UnsupportedMediaTypeError("File type not allowed");
	}

	const quota = params.quotaBytes ?? DEFAULT_STORAGE_QUOTA_BYTES;
	const bytesUsed = await workspaceStorageUsageBytes(ctx);
	if (bytesUsed + params.size > quota) {
		const quotaMb = Math.round(quota / (1024 * 1024));
		throw new PayloadTooLargeError(`Workspace storage quota exceeded (${quotaMb} MB)`);
	}
}

/** Records metadata for a file already written to R2 by the caller (route owns R2 I/O). */
export async function recordUpload(ctx: ServiceCtx, input: unknown): Promise<{ id: string }> {
	const parsed = RecordFileUploadSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());
	const { entityType, filename, contentType, size, r2Key } = parsed.data;

	const entityId = await resolveEntityId(ctx, entityType, parsed.data.entityId);
	await assertEntityWritable(ctx, entityType, entityId, "new");

	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);

	await ctx.db
		.prepare(
			`INSERT INTO attachments
	       (id, workspace_id, r2_key, filename, content_type, size, entity_type, entity_id, created_by_id, created_at)
	     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.bind(
			id,
			ctx.workspaceId,
			r2Key,
			filename,
			contentType,
			size,
			entityType,
			entityId,
			ctx.userId,
			now
		)
		.run();

	return { id };
}

/** Metadata needed to stream an attachment's bytes back; the route owns the actual R2 read. */
export async function getAttachmentForDownload(
	ctx: ServiceCtx,
	id: string
): Promise<{ r2Key: string; filename: string; contentType: string }> {
	const owner = ownerVisibleFilter(ctx);

	const row = await ctx.db
		.prepare(
			`SELECT a.r2_key, a.filename, a.content_type FROM attachments a
	     WHERE a.id = ? AND a.workspace_id = ? ${owner ? `AND ${owner.sql}` : ""}`
		)
		.bind(id, ctx.workspaceId, ...(owner ? owner.params : []))
		.first<{ r2_key: string; filename: string; content_type: string }>();

	if (!row) throw new NotFoundError("Not found");
	return { r2Key: row.r2_key, filename: row.filename, contentType: row.content_type };
}

/** Attachment metadata in the same shape `listAttachments` returns, for the MCP get_attachment tool. */
export async function getAttachment(ctx: ServiceCtx, input: unknown): Promise<AttachmentDto> {
	const parsed = GetAttachmentSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());

	const visible = visibleProjectSqlFragment(ctx, "w.project_id");
	const joinCond = visible
		? `w.id = a.linked_wiki_page_id AND w.deleted_at IS NULL AND ${visible.sql}`
		: "w.id = a.linked_wiki_page_id AND w.deleted_at IS NULL";
	const owner = ownerVisibleFilter(ctx);

	const row = await ctx.db
		.prepare(
			`SELECT a.id, a.kind, a.filename, a.content_type, a.size, a.url, a.created_at,
	            w.id AS wiki_page_id, w.slug AS wiki_page_slug, w.title AS wiki_page_title,
	            w.project_id AS wiki_page_project_id
	     FROM attachments a
	     LEFT JOIN wiki_pages w ON ${joinCond}
	     WHERE a.workspace_id = ? AND a.id = ?
	       ${owner ? `AND ${owner.sql}` : ""}`
		)
		.bind(
			...(visible ? visible.params : []),
			ctx.workspaceId,
			parsed.data.id,
			...(owner ? owner.params : [])
		)
		.first<AttachmentRow>();

	if (!row) throw new NotFoundError("Not found");
	return toDto(row);
}

/** Deletes the attachment row; returns the R2 key (if any) so the route can clean up storage. */
export async function deleteAttachment(
	ctx: ServiceCtx,
	input: unknown
): Promise<{ r2Key: string }> {
	const parsed = DeleteAttachmentSchema.safeParse(input);
	if (!parsed.success) throw new ValidationError(parsed.error.flatten());

	const owner = ownerVisibleFilter(ctx);

	const row = await ctx.db
		.prepare(
			`SELECT a.r2_key, a.entity_type, a.entity_id FROM attachments a
	     WHERE a.id = ? AND a.workspace_id = ? ${owner ? `AND ${owner.sql}` : ""}`
		)
		.bind(parsed.data.id, ctx.workspaceId, ...(owner ? owner.params : []))
		.first<{ r2_key: string; entity_type: "issue" | "wiki_page"; entity_id: string }>();

	if (!row) throw new NotFoundError("Not found");
	await assertEntityWritable(ctx, row.entity_type, row.entity_id, "existing");

	await ctx.db.prepare("DELETE FROM attachments WHERE id = ?").bind(parsed.data.id).run();

	return { r2Key: row.r2_key };
}
